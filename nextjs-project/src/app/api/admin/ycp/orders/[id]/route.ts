import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { prisma } from '@/lib/prisma'
import { callYcpApi } from '@/lib/ycp/client'
import { getYcpConfig } from '@/lib/ycp/config'
import { YcpError } from '@/lib/ycp/errors'
import { cancelOrder } from '@/services/ycp.service'

const markingItem = z.object({ order_item_id: z.string().min(1).max(200), marking_code: z.string().min(1).max(2000).nullable() })
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel') }),
  z.object({ action: z.literal('marking-codes'), items: z.array(markingItem).min(1).max(100)
    .refine(items => new Set(items.map(item => item.order_item_id)).size === items.length) }),
])
type Context = { params: Promise<{ id: string }> }

export async function GET(request: Request, context: Context) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  const { id: orderId } = await context.params
  const brand = resolveAdminBrandFromRequest(request)
  const checkout = await prisma.ycpCheckout.findFirst({
    where: { orderId, brand },
    select: {
      externalOrderId: true, externalOrderNumber: true, state: true, paymentMethod: true,
      refundRequired: true, trackingUrl: true, barcodeUrl: true, delivery: true, placedPayload: true,
      order: { select: { items: { select: { productId: true, product: { select: { title: true } } } } } },
    },
  })
  if (!checkout) return NextResponse.json({ error: 'Заказ YCP не найден' }, { status: 404 })
  const { placedPayload, order, ...summary } = checkout
  const placed = placedPayload as { order_items?: { id: string; order_item_id: string }[] } | null
  return NextResponse.json({ ...summary, units: (placed?.order_items ?? []).map(unit => ({
    productId: unit.id, orderItemId: unit.order_item_id,
    title: order.items.find(item => item.productId === unit.id)?.product.title ?? unit.id,
  })) }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request, context: Context) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return NextResponse.json({ error: 'Ожидается JSON' }, { status: 400 })
  }
  try {
    const raw = await request.text()
    if (Buffer.byteLength(raw) > 256000) throw new YcpError(413, 'Слишком большой запрос')
    const input = actionSchema.parse(JSON.parse(raw))
    const brand = resolveAdminBrandFromRequest(request)
    const { id: orderId } = await context.params
    const checkout = await prisma.ycpCheckout.findFirst({ where: { orderId, brand } })
    if (!checkout?.externalOrderId) throw new YcpError(404, 'Оформленный заказ YCP не найден в этой витрине')
    if (input.action === 'marking-codes') {
      if (checkout.state !== 'placed') throw new YcpError(409, 'Маркировка доступна для активного заказа')
      const placed = checkout.placedPayload as { order_items?: { order_item_id: string }[] } | null
      const knownIds = new Set(placed?.order_items?.map(item => item.order_item_id) ?? [])
      if (input.items.some(item => !knownIds.has(item.order_item_id))) throw new YcpError(400, 'Позиция не принадлежит этому заказу')
      await callYcpApi(brand, checkout.externalOrderId, 'marking-codes', { items: input.items })
    } else {
      if (checkout.state === 'delivered') throw new YcpError(409, 'Доставленный заказ требует оформления возврата')
      if (checkout.state !== 'cancelled') {
        const config = getYcpConfig(brand)
        if (!config) throw new YcpError(503, 'Проверьте настройки YCP этой витрины')
        await callYcpApi(brand, checkout.externalOrderId, 'cancel')
        // Only restore local stock after Yandex acknowledges cancellation; its callback may race safely.
        await cancelOrder(config, checkout.externalOrderId)
      }
    }
    return NextResponse.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof SyntaxError) return NextResponse.json({ error: 'Некорректные данные' }, { status: 400 })
    if (error instanceof YcpError) return NextResponse.json({ error: error.message }, { status: error.status })
    console.error('[ycp] admin action failed')
    return NextResponse.json({ error: 'Действие не завершено. Проверьте состояние в кабинете YCP перед повтором' }, { status: 500 })
  }
}
