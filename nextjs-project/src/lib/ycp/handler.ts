import 'server-only'
import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { getYcpConfig } from '@/lib/ycp/config'
import { YcpError } from '@/lib/ycp/errors'
import { basketSchema, checkoutSchema, placedSchema, deliveredSchema, deliveryStatusSchema, trackingSchema } from '@/lib/ycp/validation'
import * as service from '@/services/ycp.service'
import { scheduleNotifyYcpOnDeliveryOrder } from '@/lib/ycp/notifications'
import { scheduleNotifyAllChannelsAfterOrderPaid } from '@/lib/order-paid-notifications'

const endpoints = [
  'GET /api/v1/endpoints', 'GET /api/v1/warehouses', 'POST /api/v1/checkout/basket/check',
  'POST /api/v1/checkout', 'POST /api/v1/checkout/placed', 'POST /api/v1/checkout/cancel',
  'POST /api/v1/order/delivered', 'POST /api/v1/order/cancel',
  'POST /api/v1/order/delivery/status', 'POST /api/v1/order/delivery/tracking', 'GET /api/v1/order',
]
const headers = { 'Cache-Control': 'no-store' }
function json(value: unknown, status = 200) { return Response.json(value, { status, headers }) }
async function body(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.includes('application/json')) throw new YcpError(400, 'Expected application/json')
  if (Number(request.headers.get('content-length') ?? 0) > 131072) throw new YcpError(413, 'Request too large')
  const reader = request.body?.getReader()
  if (!reader) throw new YcpError(400, 'Missing request body')
  const chunks: Uint8Array[] = []
  let length = 0
  while (true) {
    const next = await reader.read()
    if (next.done) break
    length += next.value.length
    if (length > 131072) { await reader.cancel(); throw new YcpError(413, 'Request too large') }
    chunks.push(next.value)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new YcpError(400, 'Invalid JSON') }
}
function queryId(url: URL, key: string): string {
  const value = url.searchParams.get(key)?.trim()
  if (!value || value.length > 200) throw new YcpError(400, `Missing or invalid ${key}`)
  return value
}

export async function handleYcpRequest(request: Request, path: readonly string[] = []): Promise<Response> {
  const brandId = resolveBrandOrDefaultFromRequest(request)
  const config = getYcpConfig(brandId)
  if (!config) return json({ error: 'YCP is not configured' }, 503)
  const expected = Buffer.from(`Bearer ${config.token}`)
  const actual = Buffer.from(request.headers.get('authorization') ?? '')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return json({ error: 'Unauthorized' }, 401)
  const route = `/${path.join('/')}`
  const url = new URL(request.url)
  try {
    if (request.method === 'GET') {
      if (route === '/endpoints') return json(endpoints)
      if (route === '/warehouses') {
        const pagination = z.object({
          limit: z.coerce.number().int().min(1).max(1000), offset: z.coerce.number().int().min(0),
        }).parse({ limit: url.searchParams.get('limit') ?? undefined, offset: url.searchParams.get('offset') ?? undefined })
        return json({ warehouses: pagination.offset === 0 ? [{ ...config.warehouse, self_pickup_options: { enabled: false }, ycp_delivery_options: { enabled: true } }] : [], total_count: 1 })
      }
      if (route === '/order') return json(await service.getOrder(config, queryId(url, 'order_id')))
    }
    if (request.method === 'POST') {
      if (route === '/checkout/basket/check') return json(await service.checkBasket(config, basketSchema.parse(await body(request))))
      if (route === '/checkout') return json(await service.createCheckout(config, checkoutSchema.parse(await body(request))))
      if (route === '/checkout/placed') {
        const input = placedSchema.parse(await body(request))
        const result = await service.placeCheckout(config, input)
        if (result.changed && input.payment_method === 'online') scheduleNotifyAllChannelsAfterOrderPaid(result.orderId)
        if (result.changed && input.payment_method === 'on_delivery') scheduleNotifyYcpOnDeliveryOrder(result.orderId, config.brandId)
        return json({})
      }
      if (route === '/checkout/cancel') { await service.cancelCheckout(config, queryId(url, 'session_id')); return json({}) }
      if (route === '/order/cancel') { await service.cancelOrder(config, queryId(url, 'order_id')); return json({}) }
      if (route === '/order/delivered') {
        const result = await service.completeDelivery(config, queryId(url, 'order_id'), deliveredSchema.parse(await body(request)))
        if (result.changed && result.wasOnDelivery) scheduleNotifyAllChannelsAfterOrderPaid(result.orderId)
        return json({})
      }
      if (route === '/order/delivery/status') { await service.updateDeliveryStatus(config, queryId(url, 'order_id'), deliveryStatusSchema.parse(await body(request)).status); return json({}) }
      if (route === '/order/delivery/tracking') {
        const data = trackingSchema.parse(await body(request))
        await service.updateTracking(config, queryId(url, 'order_id'), { tracking_url: data.tracking_url ?? '', barcode_url: data.barcode_url ?? '' })
        return json({})
      }
    }
    const known = endpoints.some(endpoint => endpoint.endsWith(` /api/v1${route}`))
    return json({ error: known ? 'Method not allowed' : 'Endpoint not found' }, known ? 405 : 404)
  } catch (error) {
    if (error instanceof z.ZodError) return json({ error: 'Invalid request data' }, 400)
    if (error instanceof YcpError) return json({ error: error.message, ...error.details }, error.status)
    // Do not log request payloads, credentials, addresses or database error details.
    console.error('[ycp] request failed', { route, brandId })
    return json({ error: 'Failed to process request' }, 500)
  }
}
