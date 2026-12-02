import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ admin: vi.fn(), find: vi.fn(), call: vi.fn(), config: vi.fn(), cancel: vi.fn() }))
vi.mock('@/lib/require-admin', () => ({ requireAdminSession: mocks.admin }))
vi.mock('@/lib/prisma', () => ({ prisma: { ycpCheckout: { findFirst: mocks.find } } }))
vi.mock('@/lib/ycp/client', () => ({ callYcpApi: mocks.call }))
vi.mock('@/lib/ycp/config', () => ({ getYcpConfig: mocks.config }))
vi.mock('@/services/ycp.service', () => ({ cancelOrder: mocks.cancel }))

import { GET, POST } from './route'
import { YcpError } from '@/lib/ycp/errors'

const config = { brandId: 'inner', token: 'test-token', vat: 0, warehouse: { id: 'warehouse-1' } }
const checkout = {
  orderId: 'local-order-1', brand: 'inner', externalOrderId: 'external-order-1',
  state: 'placed', paymentMethod: 'online', refundRequired: false,
  placedPayload: { order_items: [{ id: 'product-1', order_item_id: 'unit-1' }, { id: 'product-1', order_item_id: 'unit-2' }] },
  order: { items: [{ productId: 'product-1', product: { title: 'Коллаген' } }] },
}
const context = () => ({ params: Promise.resolve({ id: 'local-order-1' }) })
const request = (body?: unknown, brand = 'inner') => new Request(`https://innerhealth.ru/api/admin/ycp/orders/local-order-1?brand=${brand}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { host: 'innerhealth.ru', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body),
})

describe('admin YCP order actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.admin.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
    mocks.find.mockResolvedValue(checkout)
    mocks.call.mockResolvedValue(undefined)
    mocks.cancel.mockResolvedValue(undefined)
    mocks.config.mockReturnValue(config)
  })

  it('requires an admin session before reading the order or making external requests', async () => {
    mocks.admin.mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    expect((await POST(request({ action: 'cancel' }), context())).status).toBe(401)
    expect((await GET(request(), context())).status).toBe(401)
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.call).not.toHaveBeenCalled()
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  it('scopes both read and mutation to the selected admin storefront', async () => {
    mocks.find.mockResolvedValue(null)
    expect((await POST(request({ action: 'cancel' }, 'sprint-power'), context())).status).toBe(404)
    expect((await GET(request(undefined, 'sprint-power'), context())).status).toBe(404)
    expect(mocks.find.mock.calls.every(([args]) => args.where.brand === 'sprint-power' && args.where.orderId === 'local-order-1')).toBe(true)
    expect(mocks.call).not.toHaveBeenCalled()
  })

  it('returns separately identified units with product names for entering marking codes', async () => {
    const response = await GET(request(), context())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.units).toEqual([
      { productId: 'product-1', orderItemId: 'unit-1', title: 'Коллаген' },
      { productId: 'product-1', orderItemId: 'unit-2', title: 'Коллаген' },
    ])
    expect(body.placedPayload).toBeUndefined()
  })

  it('rejects foreign unit ids and duplicates without sending marking codes', async () => {
    for (const items of [
      [{ order_item_id: 'foreign-unit', marking_code: 'code' }],
      [{ order_item_id: 'unit-1', marking_code: 'a' }, { order_item_id: 'unit-1', marking_code: 'b' }],
    ]) {
      expect((await POST(request({ action: 'marking-codes', items }), context())).status).toBe(400)
    }
    expect(mocks.call).not.toHaveBeenCalled()
  })

  it('sends valid codes for the precise external unit ids', async () => {
    const items = [{ order_item_id: 'unit-1', marking_code: 'code-a' }, { order_item_id: 'unit-2', marking_code: null }]
    expect((await POST(request({ action: 'marking-codes', items }), context())).status).toBe(200)
    expect(mocks.call).toHaveBeenCalledWith('inner', 'external-order-1', 'marking-codes', { items })
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  it('does not release local stock when Yandex did not acknowledge cancellation', async () => {
    mocks.call.mockRejectedValue(new YcpError(502, 'Upstream failed'))
    expect((await POST(request({ action: 'cancel' }), context())).status).toBe(502)
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  it('cancels locally only after Yandex confirms the same external order', async () => {
    expect((await POST(request({ action: 'cancel' }), context())).status).toBe(200)
    expect(mocks.call).toHaveBeenCalledWith('inner', 'external-order-1', 'cancel')
    expect(mocks.cancel).toHaveBeenCalledWith(config, 'external-order-1')
    expect(mocks.call.mock.invocationCallOrder[0]).toBeLessThan(mocks.cancel.mock.invocationCallOrder[0])
  })

  it('acknowledges an already cancelled order without a second remote mutation', async () => {
    mocks.find.mockResolvedValue({ ...checkout, state: 'cancelled' })
    expect((await POST(request({ action: 'cancel' }), context())).status).toBe(200)
    expect(mocks.call).not.toHaveBeenCalled()
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  it('requires a return workflow for delivered orders and never sends marking codes for cancelled orders', async () => {
    mocks.find.mockResolvedValue({ ...checkout, state: 'delivered' })
    expect((await POST(request({ action: 'cancel' }), context())).status).toBe(409)
    mocks.find.mockResolvedValue({ ...checkout, state: 'cancelled' })
    expect((await POST(request({ action: 'marking-codes', items: [{ order_item_id: 'unit-1', marking_code: 'code' }] }), context())).status).toBe(409)
    expect(mocks.call).not.toHaveBeenCalled()
  })
})
