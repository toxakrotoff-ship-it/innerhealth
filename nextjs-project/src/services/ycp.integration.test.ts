import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { handleYcpRequest } from '@/lib/ycp/handler'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/order-paid-notifications', () => ({ scheduleNotifyAllChannelsAfterOrderPaid: vi.fn() }))
vi.mock('@/lib/ycp/notifications', () => ({ scheduleNotifyYcpOnDeliveryOrder: vi.fn() }))

// Opt-in, disposable localhost database only. Never use the application's DATABASE_URL.
const testUrl = process.env.YCP_TEST_DATABASE_URL
describe.runIf(Boolean(testUrl))('YCP lifecycle with PostgreSQL', () => {
  let db: PrismaClient
  let handle: typeof handleYcpRequest
  const productId = 'ycp-it-product'
  const innerToken = 'inner-test-token-with-enough-length'
  const sprintToken = 'sprint-test-token-with-enough-length'

  beforeAll(async () => {
    const url = new URL(testUrl!)
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/innerhealth_ycp_test') {
      throw new Error('YCP_TEST_DATABASE_URL must point to localhost/innerhealth_ycp_test')
    }
    process.env.DATABASE_URL = testUrl
    for (const [brand, token] of [['INNER', innerToken], ['SPRINT_POWER', sprintToken]]) {
      vi.stubEnv(`YCP_${brand}_ENABLED`, 'true')
      vi.stubEnv(`YCP_${brand}_TOKEN`, token)
      vi.stubEnv(`YCP_${brand}_API_TOKEN`, `${brand}-api-test-token`)
      vi.stubEnv(`YCP_${brand}_VAT_PERCENT`, '0')
      vi.stubEnv(`YCP_${brand}_WAREHOUSE_JSON`, JSON.stringify({ id: 'warehouse-1', title: 'Склад', address: 'Москва, Тестовая улица, 1', phone: '+79991234567' }))
    }
    db = (await import('@/lib/prisma')).prisma
    handle = (await import('@/lib/ycp/handler')).handleYcpRequest
  })

  async function clean() {
    const checkouts = await db.ycpCheckout.findMany({ where: { sessionId: { startsWith: 'ycp-it-' } }, select: { orderId: true } })
    const orderIds = checkouts.map(checkout => checkout.orderId)
    await db.ycpCheckout.deleteMany({ where: { sessionId: { startsWith: 'ycp-it-' } } })
    await db.onecOutboxEvent.deleteMany({ where: { sourceId: { in: orderIds }, predecessorId: { not: null } } })
    await db.onecOutboxEvent.deleteMany({ where: { sourceId: { in: orderIds } } })
    await db.shippingInfo.deleteMany({ where: { orderId: { in: orderIds } } })
    await db.orderItem.deleteMany({ where: { orderId: { in: orderIds } } })
    await db.order.deleteMany({ where: { id: { in: orderIds } } })
    await db.product.deleteMany({ where: { id: { startsWith: 'ycp-it-' } } })
  }

  beforeEach(async () => {
    await clean()
    await db.product.create({ data: {
      id: productId, tildaUid: productId, slug: productId, brand: 'inner', title: 'Коллаген',
      description: 'Описание товара', price: 100.50, priceOld: 120.50, quantity: 10,
      photo: '/images/product.png', weight: 500, length: 100, width: 100, height: 100,
    } })
  })

  afterAll(async () => {
    if (db) { await clean(); await db.$disconnect() }
    vi.unstubAllEnvs()
  })

  function checkout(session = 'ycp-it-session', quantity = 2) {
    return {
      session_id: session, warehouse_id: 'warehouse-1',
      items: [{ id: productId, quantity, regular_price: 120, final_price: 100, decimal_regular_price: '120.50', decimal_final_price: '100.50' }],
      customer: { full_name: 'Иван Иванов', phone: '+79991234567' },
      delivery: {
        delivery_method: 'courier', service_type: 'yandex_delivery', price: 80,
        address: { locality: 'Москва', address: 'Тестовая улица, 1' },
        delivery_date_interval: { start_interval: { date: '2026-12-04' }, end_interval: { date: '2026-12-05' }, time_zone: 3 },
      },
    }
  }

  function placed(payment = 'online') {
    return {
      session_id: 'ycp-it-session', order_id: 'ycp-it-external-order', order_number: 1234,
      payment_method: payment,
      ...(payment === 'online' ? { acquiring_id: 'ycp-it-payment', online_payment_method: 'card' } : {}),
      order_items: [{ id: productId, order_item_id: 'ycp-it-order-item-1' }, { id: productId, order_item_id: 'ycp-it-order-item-2' }],
    }
  }

  async function call(path: string, body?: unknown, brand: 'inner' | 'sprint-power' = 'inner', method = 'POST') {
    const host = brand === 'inner' ? 'innerhealth.ru' : 'sprintpower.ru'
    const response = await handle(new Request(`https://${host}/api/ycp/v1/${path}`, {
      method,
      headers: { host, authorization: `Bearer ${brand === 'inner' ? innerToken : sprintToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), path.split('?')[0].split('/'))
    return { status: response.status, body: await response.json() }
  }

  async function stock() { return (await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity }
  async function session() {
    return db.ycpCheckout.findUniqueOrThrow({ where: { brand_sessionId: { brand: 'inner', sessionId: 'ycp-it-session' } }, include: { order: { include: { items: true } } } })
  }
  async function orderEvents() {
    return db.onecOutboxEvent.findMany({ where: { sourceId: (await session()).orderId }, orderBy: { createdAt: 'asc' } })
  }

  it('checks health with the same actual prices and without reserving stock', async () => {
    const input = { items: [{ id: productId, quantity: 2 }], offers_id_from_merchant_center: true, locality: 'Москва', is_health_check: false }
    const normal = await call('checkout/basket/check', input)
    const health = await call('checkout/basket/check', { ...input, is_health_check: true })
    expect(normal.status).toBe(200)
    expect(normal.body).toEqual(health.body)
    expect(normal.body.items[0]).toMatchObject({ id: productId, decimal_final_price: '100.50', warehouses: [{ id: 'warehouse-1', available_quantity: 10 }] })
    expect(await stock()).toBe(10)
    expect(await db.ycpCheckout.count()).toBe(0)
  })

  it('reserves once for concurrent retries of the same checkout', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => call('checkout', checkout())))
    expect(results.map(result => result.status)).toEqual([200, 200, 200, 200, 200, 200])
    expect(new Set(results.map(result => result.body.order_number)).size).toBe(1)
    expect(await stock()).toBe(8)
    expect(await db.ycpCheckout.count()).toBe(1)
    expect((await session()).order).toMatchObject({ total: 281, deliverySum: 80, yookassaPaymentId: null })
  })

  it('allows one winner when two sessions compete for the last stock', async () => {
    const results = await Promise.all([call('checkout', checkout('ycp-it-one', 7)), call('checkout', checkout('ycp-it-two', 7))])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    expect(await stock()).toBe(3)
    expect(await db.ycpCheckout.count()).toBe(1)
  })

  it('rejects stale prices and changed retries without reserving again', async () => {
    const input = checkout()
    input.items[0].decimal_final_price = '1.00'
    const stale = await call('checkout', input)
    expect(stale.status).toBe(409)
    expect(stale.body.actual_inventory.items[0].decimal_final_price).toBe('100.50')
    expect(await stock()).toBe(10)
    expect((await call('checkout', checkout())).status).toBe(200)
    expect((await call('checkout', checkout('ycp-it-session', 1))).status).toBe(409)
    expect(await stock()).toBe(8)
  })

  it('rolls back both order creation and reservation if checkout persistence fails', async () => {
    await db.$executeRawUnsafe(`CREATE FUNCTION ycp_it_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test persistence failure'; END $$`)
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER ycp_it_reject BEFORE INSERT ON "YcpCheckout" FOR EACH ROW EXECUTE FUNCTION ycp_it_reject()`)
      expect((await call('checkout', checkout())).status).toBe(500)
      expect(await stock()).toBe(10)
      expect(await db.order.count({ where: { items: { some: { productId } } } })).toBe(0)
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS ycp_it_reject ON "YcpCheckout"')
      await db.$executeRawUnsafe('DROP FUNCTION ycp_it_reject()')
    }
  })

  it('releases a cancelled reservation once and cannot be reopened by placement', async () => {
    await call('checkout', checkout())
    const results = await Promise.all(Array.from({ length: 6 }, () => call('checkout/cancel?session_id=ycp-it-session')))
    expect(results.every(result => result.status === 200)).toBe(true)
    expect(await stock()).toBe(10)
    expect((await session()).order.status).toBe('canceled')
    expect((await call('checkout/placed', placed())).status).toBe(409)
    expect(await stock()).toBe(10)
  })

  it('places an online payment once without creating a second payment or accepting changed callbacks', async () => {
    await call('checkout', checkout())
    const results = await Promise.all(Array.from({ length: 6 }, () => call('checkout/placed', placed())))
    expect(results.every(result => result.status === 200)).toBe(true)
    expect((await session()).order).toMatchObject({ status: 'paid', yookassaPaymentId: null })
    expect(await db.onecOutboxEvent.count({ where: { sourceId: (await session()).orderId } })).toBe(1)
    expect((await orderEvents())[0].payload).toMatchObject({ paymentProvider: 'ycp', paymentId: 'ycp-it-payment' })
    expect((await call('checkout/placed', { ...placed(), order_items: placed().order_items.reverse() })).status).toBe(200)
    expect((await call('checkout/placed', { ...placed(), order_id: 'ycp-it-other-order' })).status).toBe(409)
    expect((await call('checkout/cancel?session_id=ycp-it-session')).status).toBe(409)
    expect(await stock()).toBe(8)
  })

  it('requires one unique external item id per reserved unit', async () => {
    await call('checkout', checkout())
    const input = placed()
    expect((await call('checkout/placed', { ...input, order_items: input.order_items.slice(0, 1) })).status).toBe(400)
    expect((await call('checkout/placed', input)).status).toBe(200)
    expect((await session()).order.status).toBe('paid')
  })

  it('keeps an uncollected on-delivery payment outside paid reports', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed('on_delivery'))
    expect((await session()).order.status).not.toMatch(/^(paid|completed)$/)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: (await session()).orderId } })).toBe(0)
    await call('order/delivery/status?order_id=ycp-it-external-order', { status: 'DELIVERED' })
    expect((await session()).order.status).not.toMatch(/^(paid|completed)$/)
    expect(await stock()).toBe(8)
  })

  it('settles partial delivery and restores only refused quantities once under concurrent callbacks', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed('on_delivery'))
    const input = { purchased_items: [{ id: productId, quantity: 1 }] }
    const results = await Promise.all(Array.from({ length: 6 }, () => call('order/delivered?order_id=ycp-it-external-order', input)))
    expect(results.every(result => result.status === 200)).toBe(true)
    expect(await stock()).toBe(9)
    expect((await session()).order).toMatchObject({ status: 'completed', total: 180.5, items: [{ productId, quantity: 1 }] })
    const events = await orderEvents()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ eventType: 'ORDER_PAID', predecessorId: null, payload: {
      total: '180.50', items: [{ productId, quantity: 1, unitPrice: '100.50' }],
    } })
    const details = await call('order?order_id=ycp-it-external-order', undefined, 'inner', 'GET')
    expect(details.body.items).toEqual([{ id: productId, quantity: 2, refused_count: 1 }])
    expect(details.body.delivery_statuses[0].status).toBe('new')
    expect((await call('order/delivered?order_id=ycp-it-external-order', { purchased_items: [] })).status).toBe(409)
    expect(await stock()).toBe(9)
  })

  it('records full refusal without treating an on-delivery order as paid', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed('on_delivery'))
    expect((await call('order/delivered?order_id=ycp-it-external-order', { purchased_items: [] })).status).toBe(200)
    expect(await stock()).toBe(10)
    expect((await session()).order.status).toBe('canceled')
    expect(await orderEvents()).toHaveLength(0)
  })

  it('rejects an impossible delivery result without changing the reservation', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed())
    for (const purchased_items of [[{ id: productId, quantity: 3 }], [{ id: 'ycp-it-unknown', quantity: 1 }]]) {
      expect((await call('order/delivered?order_id=ycp-it-external-order', { purchased_items })).status).toBe(400)
      expect(await stock()).toBe(8)
      expect((await session()).state).toBe('placed')
    }
  })

  it('flags a prepaid partial refusal for refund without reopening stock on retry', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed())
    const paid = (await orderEvents())[0]
    const results = await Promise.all(Array.from({ length: 6 }, () => call('order/delivered?order_id=ycp-it-external-order', { purchased_items: [{ id: productId, quantity: 1 }] })))
    expect(results.every(result => result.status === 200)).toBe(true)
    expect(await stock()).toBe(9)
    expect(await session()).toMatchObject({ state: 'delivered', refundRequired: true, order: { status: 'completed', total: 180.5 } })
    const events = await orderEvents()
    expect(events).toHaveLength(2)
    expect(events.find(event => event.eventType === 'ORDER_PAID')).toEqual(paid)
    expect(events.find(event => event.eventType === 'ORDER_ADJUSTED')).toMatchObject({ predecessorId: paid.id, payload: {
      reason: 'YCP_PARTIAL_BUYOUT', snapshot: { total: '180.50', orderStatus: 'completed', items: [{ productId, quantity: 1, unitPrice: '100.50' }] },
    } })
    expect(paid.payload).toMatchObject({ total: '281.00', items: [{ productId, quantity: 2 }] })
    expect((await call('order/cancel?order_id=ycp-it-external-order')).status).toBe(409)
    expect(await stock()).toBe(9)
  })

  it('records one corrective cancellation after a prepaid complete refusal', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed())
    const paid = (await orderEvents())[0]
    const results = await Promise.all(Array.from({ length: 6 }, () => call('order/delivered?order_id=ycp-it-external-order', { purchased_items: [] })))
    expect(results.every(result => result.status === 200)).toBe(true)
    expect(await stock()).toBe(10)
    const events = await orderEvents()
    expect(events).toHaveLength(2)
    expect(events.find(event => event.eventType === 'ORDER_PAID')).toEqual(paid)
    expect(events.find(event => event.eventType === 'ORDER_CANCELLED')).toMatchObject({ predecessorId: paid.id, payload: {
      reason: 'YCP_ORDER_CANCELLED', snapshot: { total: '80.00', orderStatus: 'canceled', items: [] },
    } })
  })

  it('rolls back partial buyout, stock and correction together if outbox persistence fails', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed())
    await db.$executeRawUnsafe(`CREATE FUNCTION ycp_it_reject_correction() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."eventType" = 'ORDER_ADJUSTED' THEN RAISE EXCEPTION 'test correction failure'; END IF; RETURN NEW; END $$`)
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER ycp_it_reject_correction BEFORE INSERT ON "OnecOutboxEvent" FOR EACH ROW EXECUTE FUNCTION ycp_it_reject_correction()`)
      expect((await call('order/delivered?order_id=ycp-it-external-order', { purchased_items: [{ id: productId, quantity: 1 }] })).status).toBe(500)
      expect(await stock()).toBe(8)
      expect(await session()).toMatchObject({ state: 'placed', purchasedItems: null, order: { status: 'paid', total: 281, items: [{ productId, quantity: 2 }] } })
      expect(await orderEvents()).toHaveLength(1)
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS ycp_it_reject_correction ON "OnecOutboxEvent"')
      await db.$executeRawUnsafe('DROP FUNCTION ycp_it_reject_correction()')
    }
    expect((await call('order/delivered?order_id=ycp-it-external-order', { purchased_items: [{ id: productId, quantity: 1 }] })).status).toBe(200)
    expect(await orderEvents()).toHaveLength(2)
  })

  it('does not invent a paid or correction event for an unpaid on-delivery cancellation', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed('on_delivery'))
    expect((await call('order/cancel?order_id=ycp-it-external-order')).status).toBe(200)
    expect(await stock()).toBe(10)
    expect(await orderEvents()).toHaveLength(0)
  })

  it('does not allow the other storefront to cancel or read this session', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed())
    expect((await call('checkout/cancel?session_id=ycp-it-session', undefined, 'sprint-power')).status).toBe(404)
    expect((await call('order/cancel?order_id=ycp-it-external-order', undefined, 'sprint-power')).status).toBe(404)
    expect((await call('order?order_id=ycp-it-external-order', undefined, 'sprint-power', 'GET')).status).toBe(404)
    expect(await stock()).toBe(8)
  })

  it('cancels a paid order once and flags its external refund for reconciliation', async () => {
    await call('checkout', checkout())
    await call('checkout/placed', placed())
    const paid = (await orderEvents())[0]
    const results = await Promise.all(Array.from({ length: 6 }, () => call('order/cancel?order_id=ycp-it-external-order')))
    expect(results.every(result => result.status === 200)).toBe(true)
    expect(await stock()).toBe(10)
    expect(await session()).toMatchObject({ state: 'cancelled', refundRequired: true, order: { status: 'canceled', yookassaPaymentId: null } })
    expect((await call('checkout/placed', placed())).status).toBe(200)
    expect((await session()).order.status).toBe('canceled')
    expect(await stock()).toBe(10)
    const events = await orderEvents()
    expect(events).toHaveLength(2)
    expect(events.find(event => event.eventType === 'ORDER_PAID')).toEqual(paid)
    expect(events.find(event => event.eventType === 'ORDER_CANCELLED')).toMatchObject({ predecessorId: paid.id, payload: {
      reason: 'YCP_ORDER_CANCELLED', snapshot: { orderStatus: 'canceled', total: '281.00', items: [{ productId, quantity: 2 }] },
    } })
  })

  it('serializes a placement/cancellation race without creating paid orders with returned stock', async () => {
    await call('checkout', checkout())
    const results = await Promise.all([call('checkout/placed', placed()), call('checkout/cancel?session_id=ycp-it-session')])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    const current = await session()
    expect([['paid', 8], ['canceled', 10]]).toContainEqual([current.order.status, await stock()])
  })
})
