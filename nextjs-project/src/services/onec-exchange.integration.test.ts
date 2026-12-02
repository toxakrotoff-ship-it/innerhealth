import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type * as Exchange from './onec-exchange.service'
import type * as Worker from './onec-worker.service'
import type * as Orders from './order.service'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/require-admin', () => ({ requireAdminSession: vi.fn().mockResolvedValue({ user: { id: 'onec-it-admin' } }) }))
vi.mock('@/lib/brand/brand-request', () => ({ resolveAdminBrandFromRequest: () => 'inner' }))

// Opt-in only. Never use the application's DATABASE_URL for destructive integration tests.
const testUrl = process.env.ONEC_TEST_DATABASE_URL
describe.runIf(Boolean(testUrl))('1C exchange with PostgreSQL', () => {
  let db: PrismaClient
  let exchange: typeof Exchange
  let worker: typeof Worker
  let orders: typeof Orders
  let databaseNow: typeof import('@/lib/onec-db-clock').onecDatabaseNow
  const orderId = 'onec-it-order'
  const productId = 'onec-it-product'

  beforeAll(async () => {
    const url = new URL(testUrl!)
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/innerhealth_onec_test') {
      throw new Error('ONEC_TEST_DATABASE_URL must point to localhost/innerhealth_onec_test')
    }
    process.env.DATABASE_URL = testUrl
    db = (await import('@/lib/prisma')).prisma
    exchange = await import('./onec-exchange.service')
    worker = await import('./onec-worker.service')
    orders = await import('./order.service')
    databaseNow = (await import('@/lib/onec-db-clock')).onecDatabaseNow
  })

  async function clean() {
    await db.ycpCheckout.deleteMany({ where: { sessionId: { startsWith: 'onec-it-' } } })
    await db.onecOutboxEvent.deleteMany({ where: { sourceId: { startsWith: 'onec-it-' }, predecessorId: { not: null } } })
    await db.onecOutboxEvent.deleteMany({ where: { sourceId: { startsWith: 'onec-it-' } } })
    await db.orderItem.deleteMany({ where: { orderId: { startsWith: 'onec-it-' } } })
    await db.order.deleteMany({ where: { id: { startsWith: 'onec-it-' } } })
    await db.product.deleteMany({ where: { id: { startsWith: 'onec-it-' } } })
  }

  beforeEach(async () => {
    await clean()
    await db.product.create({ data: {
      id: productId, tildaUid: productId, brand: 'inner', title: 'Source title', sku: 'SKU-1', price: 100, quantity: 10,
    } })
    await db.order.create({ data: {
      id: orderId, brand: 'inner', total: 260, deliverySum: 80, promoDiscountAmount: 20,
      items: { create: { productId, quantity: 2, price: 100 } },
    } })
  })

  afterAll(async () => {
    if (db) { await clean(); await db.$disconnect() }
  })

  it('commits payment and a source snapshot and keeps the snapshot unchanged on repeated events', async () => {
    expect(await exchange.markOrderPaidWithOnecEvent(orderId)).toEqual({ changed: true, previousStatus: 'pending', status: 'paid' })
    const event = await db.onecOutboxEvent.findFirstOrThrow({ where: { sourceId: orderId } })
    expect(event).toMatchObject({ brand: 'inner', eventType: 'ORDER_PAID', status: 'PENDING' })
    expect(event.payload).toMatchObject({
      schemaVersion: 1, orderId, currency: 'RUB', total: '260.00', deliverySum: '80.00', promoDiscountAmount: '20.00',
      items: [{ productId, sku: 'SKU-1', title: 'Source title', quantity: 2, unitPrice: '100.00', isGift: false }],
    })
    await db.product.update({ where: { id: productId }, data: { title: 'Changed title', price: 900 } })
    expect((await exchange.markOrderPaidWithOnecEvent(orderId)).changed).toBe(false)
    // Even if a source status is reset, the existing immutable event must not be overwritten.
    await db.order.update({ where: { id: orderId }, data: { status: 'pending', total: 999 } })
    await exchange.markOrderPaidWithOnecEvent(orderId)
    expect(await db.onecOutboxEvent.findFirst({ where: { sourceId: orderId } })).toEqual(event)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(1)
  })

  it('allows one winner for concurrent payment callbacks', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => exchange.markOrderPaidWithOnecEvent(orderId)))
    expect(results.filter(result => result.changed)).toHaveLength(1)
    expect(results.every(result => result.status === 'paid')).toBe(true)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(1)
  })

  it('rolls back payment state if persisting the event fails', async () => {
    await db.$executeRawUnsafe(`CREATE FUNCTION onec_it_reject_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test outbox failure'; END $$`)
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER onec_it_reject_event BEFORE INSERT ON "OnecOutboxEvent" FOR EACH ROW EXECUTE FUNCTION onec_it_reject_event()`)
      await expect(exchange.markOrderPaidWithOnecEvent(orderId)).rejects.toThrow()
      expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('pending')
      expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(0)
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS onec_it_reject_event ON "OnecOutboxEvent"')
      await db.$executeRawUnsafe('DROP FUNCTION onec_it_reject_event()')
    }
    expect((await exchange.markOrderPaidWithOnecEvent(orderId)).changed).toBe(true)
  })

  it('does not infer an inner storefront for an unknown brand', async () => {
    await db.order.update({ where: { id: orderId }, data: { brand: 'unknown' } })
    await expect(exchange.markOrderPaidWithOnecEvent(orderId)).rejects.toMatchObject({ status: 409 })
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('pending')
  })

  it('keeps events after source orders are removed', async () => {
    await exchange.markOrderPaidWithOnecEvent(orderId)
    await db.orderItem.deleteMany({ where: { orderId } })
    await db.order.delete({ where: { id: orderId } })
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(1)
  })

  it('scopes the journal and product links to a storefront', async () => {
    await exchange.markOrderPaidWithOnecEvent(orderId)
    expect((await exchange.listOnecEvents('inner', 1, 30)).items).toHaveLength(1)
    expect((await exchange.listOnecEvents('sprint-power', 1, 30)).items).toHaveLength(0)
    const link = await exchange.createOnecProductLink('inner', productId, 'external-1')
    expect(await exchange.createOnecProductLink('inner', productId, 'external-1')).toEqual(link)
    await expect(exchange.createOnecProductLink('inner', productId, 'external-2')).rejects.toMatchObject({ status: 409 })
    await expect(exchange.createOnecProductLink('sprint-power', productId, 'external-1')).rejects.toMatchObject({ status: 404 })
    expect((await exchange.listOnecProductLinks('sprint-power', 1, 30)).items).toHaveLength(0)
  })

  it('rejects linking the same external object to two products in the same storefront', async () => {
    await db.product.create({ data: { id: 'onec-it-second', tildaUid: 'onec-it-second', title: 'Second', price: 100 } })
    await exchange.createOnecProductLink('inner', productId, 'external-1')
    await expect(exchange.createOnecProductLink('inner', 'onec-it-second', 'external-1')).rejects.toMatchObject({ code: 'P2002' })
  })

  it('preserves legacy already-paid orders without implicitly backfilling historical events', async () => {
    await db.order.update({ where: { id: orderId }, data: { status: 'paid' } })
    expect((await exchange.markOrderPaidWithOnecEvent(orderId)).changed).toBe(false)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(0)
    expect(await exchange.markOrderPaidWithOnecEvent('missing')).toMatchObject({ changed: false, status: 'unknown' })
  })

  it('does not reopen a completed order or create another paid snapshot', async () => {
    await exchange.markOrderPaidWithOnecEvent(orderId)
    const paid = await db.onecOutboxEvent.findFirstOrThrow({ where: { sourceId: orderId } })
    await db.order.update({ where: { id: orderId }, data: { status: 'completed' } })
    expect(await exchange.markOrderPaidWithOnecEvent(orderId)).toMatchObject({ changed: false, status: 'completed' })
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('completed')
    expect(await db.onecOutboxEvent.findMany({ where: { sourceId: orderId } })).toEqual([paid])
  })

  it('re-reserves cancelled stock once when concurrent late payments arrive', async () => {
    await db.product.update({ where: { id: productId }, data: { quantity: 8 } })
    expect((await orders.cancelPendingOrderAndRestoreStock(orderId)).changed).toBe(true)
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity).toBe(10)
    const results = await Promise.all(Array.from({ length: 6 }, () => exchange.markOrderPaidWithOnecEvent(orderId)))
    expect(results.filter(result => result.changed)).toHaveLength(1)
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity).toBe(8)
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('paid')
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId, eventType: 'ORDER_PAID' } })).toBe(1)
  })

  it('durably records a late confirmed payment for review once if released stock was consumed', async () => {
    await db.product.update({ where: { id: productId }, data: { quantity: 8 } })
    await db.order.update({ where: { id: orderId }, data: { yookassaPaymentId: 'onec-it-verified-payment', deletedAt: new Date(0) } })
    await orders.cancelPendingOrderAndRestoreStock(orderId)
    await db.product.update({ where: { id: productId }, data: { quantity: 1 } })
    const results = await Promise.all(Array.from({ length: 6 }, () => exchange.markOrderPaidWithOnecEvent(orderId)))
    expect(results.filter(result => result.changed)).toEqual([expect.objectContaining({
      status: 'payment_review', previousStatus: 'canceled', reviewDetails: { total: 260, paymentId: 'onec-it-verified-payment' },
    })])
    expect(results.every(result => result.status === 'payment_review')).toBe(true)
    expect(await db.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'payment_review', deletedAt: null, yookassaPaymentId: 'onec-it-verified-payment', total: 260 })
    // Replenishing later must not silently approve fulfillment of a review order.
    await db.product.update({ where: { id: productId }, data: { quantity: 10 } })
    expect(await exchange.markOrderPaidWithOnecEvent(orderId)).toMatchObject({ changed: false, status: 'payment_review' })
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity).toBe(10)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(0)
  })

  it('keeps unresolved paid review records out of trash and preserves legacy trashed review records during cleanup', async () => {
    await db.order.update({ where: { id: orderId }, data: { status: 'payment_review' } })
    const trash = await import('@/app/api/admin/orders/[id]/trash/route')
    const response = await trash.POST(new Request('http://localhost/api/admin/orders/onec-it-order/trash'), { params: Promise.resolve({ id: orderId }) })
    expect(response.status).toBe(409)
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).deletedAt).toBe(null)
    await db.order.update({ where: { id: orderId }, data: { deletedAt: new Date(0) } })
    await db.order.create({ data: { id: 'onec-it-expired-trash', total: 100, status: 'canceled', deletedAt: new Date(0) } })
    const cleanup = await import('@/app/api/admin/orders/trash/cleanup/route')
    expect((await cleanup.POST()).status).toBe(200)
    expect(await db.order.findUnique({ where: { id: 'onec-it-expired-trash' } })).toBe(null)
    expect(await db.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'payment_review' })
  })

  it('does not partially reserve available products when a later basket item is short', async () => {
    const shortageId = 'onec-it-zz-shortage'
    await db.product.create({ data: { id: shortageId, tildaUid: shortageId, title: 'Unavailable second product', price: 100, quantity: 0 } })
    await db.orderItem.create({ data: { orderId, productId: shortageId, quantity: 2, price: 100 } })
    await db.product.update({ where: { id: productId }, data: { quantity: 8 } })
    await orders.cancelPendingOrderAndRestoreStock(orderId)
    await db.product.update({ where: { id: shortageId }, data: { quantity: 1 } })
    expect(await exchange.markOrderPaidWithOnecEvent(orderId)).toMatchObject({ changed: true, status: 'payment_review' })
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('payment_review')
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity).toBe(10)
    expect((await db.product.findUniqueOrThrow({ where: { id: shortageId } })).quantity).toBe(1)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(0)
  })

  it('keeps late payment reservation and paid event atomic if outbox persistence fails', async () => {
    await db.product.update({ where: { id: productId }, data: { quantity: 8 } })
    await orders.cancelPendingOrderAndRestoreStock(orderId)
    await db.$executeRawUnsafe(`CREATE FUNCTION onec_it_reject_late_paid() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test late payment event failure'; END $$`)
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER onec_it_reject_late_paid BEFORE INSERT ON "OnecOutboxEvent" FOR EACH ROW EXECUTE FUNCTION onec_it_reject_late_paid()`)
      await expect(exchange.markOrderPaidWithOnecEvent(orderId)).rejects.toThrow()
      expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('canceled')
      expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity).toBe(10)
      expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(0)
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS onec_it_reject_late_paid ON "OnecOutboxEvent"')
      await db.$executeRawUnsafe('DROP FUNCTION onec_it_reject_late_paid()')
    }
  })

  it('keeps one reservation when an ordinary cancellation races payment confirmation', async () => {
    await db.product.update({ where: { id: productId }, data: { quantity: 8 } })
    await Promise.all([orders.cancelPendingOrderAndRestoreStock(orderId), exchange.markOrderPaidWithOnecEvent(orderId)])
    expect((await db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('paid')
    expect((await db.product.findUniqueOrThrow({ where: { id: productId } })).quantity).toBe(8)
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId, eventType: 'ORDER_PAID' } })).toBe(1)
  })

  function adapter() {
    return {
      send: vi.fn().mockResolvedValue({ outcome: 'confirmed', documentId: 'document-1' }),
      reconcile: vi.fn().mockResolvedValue({ outcome: 'confirmed', documentId: 'document-1' }),
    }
  }

  async function prepare() {
    await exchange.markOrderPaidWithOnecEvent(orderId)
    return db.onecOutboxEvent.findFirstOrThrow({ where: { sourceId: orderId } })
  }

  async function prepareCorrection() {
    await attachYcpSource()
    const paid = await prepare()
    await db.$transaction(async tx => {
      await tx.order.update({ where: { id: orderId }, data: { total: 180, status: 'completed' } })
      await tx.orderItem.updateMany({ where: { orderId }, data: { quantity: 1 } })
      await exchange.recordYcpOrderChangeWithOnecEvent(orderId, 'ORDER_ADJUSTED', tx)
    })
    const correction = await db.onecOutboxEvent.findFirstOrThrow({ where: { sourceId: orderId, eventType: 'ORDER_ADJUSTED' } })
    // A due child must stay blocked by its predecessor even when it sorts first.
    await db.onecOutboxEvent.update({ where: { id: correction.id }, data: { nextAttemptAt: new Date(0) } })
    return { paid, correction }
  }

  async function attachYcpSource() {
    await db.ycpCheckout.create({ data: {
      brand: 'inner', sessionId: 'onec-it-ycp-session', requestHash: 'onec-it-request', orderId,
      state: 'placed', paymentMethod: 'online', acquiringId: 'onec-it-ycp-payment',
      reservedItems: [], delivery: {}, deliveryStatuses: [],
    } })
  }

  async function makeDue(id: string) {
    await db.onecOutboxEvent.update({ where: { id }, data: { nextAttemptAt: new Date(0) } })
  }

  it('keeps corrective snapshots immutable and dependent on the original paid event', async () => {
    const { paid, correction } = await prepareCorrection()
    expect(correction).toMatchObject({ predecessorId: paid.id, payload: {
      reason: 'YCP_PARTIAL_BUYOUT', snapshot: { total: '180.00', orderStatus: 'completed', items: [{ productId, quantity: 1 }] },
    } })
    await db.order.update({ where: { id: orderId }, data: { total: 999 } })
    await db.$transaction(tx => exchange.recordYcpOrderChangeWithOnecEvent(orderId, 'ORDER_ADJUSTED', tx))
    const events = await db.onecOutboxEvent.findMany({ where: { sourceId: orderId } })
    expect(events).toHaveLength(2)
    expect(events.find(event => event.eventType === 'ORDER_PAID')).toEqual(paid)
    expect(events.find(event => event.eventType === 'ORDER_ADJUSTED')?.payload).toEqual(correction.payload)
  })

  it('does not emit a corrective event for an order with no original paid event', async () => {
    await attachYcpSource()
    await db.order.update({ where: { id: orderId }, data: { status: 'canceled' } })
    await db.$transaction(tx => exchange.recordYcpOrderChangeWithOnecEvent(orderId, 'ORDER_CANCELLED', tx))
    expect(await db.onecOutboxEvent.count({ where: { sourceId: orderId } })).toBe(0)
  })

  it('dispatches paid before its correction even when the correction has the earlier due time', async () => {
    const { paid, correction } = await prepareCorrection()
    const transport = adapter()
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport, limit: 1 })).succeeded).toBe(1)
    expect(transport.send.mock.calls[0][0].id).toBe(paid.id)
    expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: correction.id } })).attemptCount).toBe(0)
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport, limit: 1 })).succeeded).toBe(1)
    expect(transport.send.mock.calls[1][0].id).toBe(correction.id)
  })

  it('does not dispatch a correction while the original payment is being sent', async () => {
    const { paid, correction } = await prepareCorrection()
    const first = adapter()
    let release!: (result: unknown) => void
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    first.send.mockImplementationOnce(() => {
      started()
      return new Promise(resolve => { release = resolve })
    })
    const running = worker.processOnecBatch({ brand: 'inner', adapter: first, limit: 1 })
    await ready
    try {
      expect(first.send.mock.calls[0][0].id).toBe(paid.id)
      const second = adapter()
      expect((await worker.processOnecBatch({ brand: 'inner', adapter: second, limit: 1 })).claimed).toBe(0)
      expect(second.send).not.toHaveBeenCalled()
      expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: correction.id } })).attemptCount).toBe(0)
    } finally {
      release({ outcome: 'confirmed', documentId: 'paid-document' })
      await running
    }
    const next = adapter()
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: next, limit: 1 })).succeeded).toBe(1)
    expect(next.send.mock.calls[0][0].id).toBe(correction.id)
  })

  it('blocks corrections behind a failed predecessor until its explicit retry succeeds', async () => {
    const { paid, correction } = await prepareCorrection()
    const rejected = adapter()
    rejected.send.mockResolvedValue({ outcome: 'rejected', code: 'MISSING_MAPPING' })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: rejected, limit: 1 })).failed).toBe(1)
    const blocked = adapter()
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: blocked })).claimed).toBe(0)
    expect(blocked.send).not.toHaveBeenCalled()
    expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: correction.id } })).attemptCount).toBe(0)
    await exchange.retryOnecEvent('inner', paid.id, 'admin-1', 1)
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: blocked })).succeeded).toBe(2)
    expect(blocked.send.mock.calls.map(call => call[0].id)).toEqual([paid.id, correction.id])
  })

  it('records a successful send and never processes the completed event again', async () => {
    const event = await prepare()
    expect(Math.abs(event.nextAttemptAt.getTime() - Date.now())).toBeLessThan(2000)
    const transport = adapter()
    expect(await worker.processOnecBatch({ brand: 'inner', adapter: transport })).toMatchObject({ claimed: 1, succeeded: 1 })
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({
      status: 'SUCCEEDED', attemptCount: 1, externalDocumentId: 'document-1', needsReconciliation: false,
      leaseToken: null, leaseExpiresAt: null, lastErrorCode: null, completedAt: expect.any(Date),
    })
    expect(await db.onecExchangeAttempt.findMany({ where: { eventId: event.id } })).toMatchObject([
      { number: 1, kind: 'SEND', status: 'SUCCEEDED', finishedAt: expect.any(Date) },
    ])
    const finished = await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })
    expect(Math.abs(finished.completedAt!.getTime() - Date.now())).toBeLessThan(2000)
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).claimed).toBe(0)
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).not.toHaveBeenCalled()
  })

  it('lets only one concurrent worker send the same event', async () => {
    const event = await prepare()
    const transport = adapter()
    const results = await Promise.all(Array.from({ length: 6 }, () => worker.processOnecBatch({ brand: 'inner', adapter: transport })))
    expect(results.reduce((sum, result) => sum + result.claimed, 0)).toBe(1)
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(await db.onecExchangeAttempt.count({ where: { eventId: event.id } })).toBe(1)
  })

  it('lets another worker process a different event while an adapter call is in flight', async () => {
    await prepare()
    const first = adapter()
    let release!: (result: unknown) => void
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    first.send.mockImplementationOnce(() => {
      started()
      return new Promise(resolve => { release = resolve })
    })
    const running = worker.processOnecBatch({ brand: 'inner', adapter: first, limit: 1 })
    await ready
    try {
      await db.order.create({ data: { id: 'onec-it-second-order', brand: 'inner', total: 100,
        items: { create: { productId, quantity: 1, price: 100 } },
      } })
      await exchange.markOrderPaidWithOnecEvent('onec-it-second-order')
      const second = adapter()
      expect((await worker.processOnecBatch({ brand: 'inner', adapter: second, limit: 1 })).succeeded).toBe(1)
      expect(second.send.mock.calls[0][0].sourceId).toBe('onec-it-second-order')
      expect(first.send.mock.calls[0][0].sourceId).toBe(orderId)
    } finally { release({ outcome: 'confirmed', documentId: 'document-1' }); await running }
  })

  it('reschedules a definitely unaccepted request and reuses its key and payload after the delay', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'retryable', code: 'RATE_LIMITED' })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).rescheduled).toBe(1)
    const pending = await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })
    expect(pending).toMatchObject({ status: 'PENDING', needsReconciliation: false, lastErrorCode: 'RATE_LIMITED' })
    expect(pending.nextAttemptAt.getTime()).toBeGreaterThan(Date.now())
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).claimed).toBe(0)
    await makeDue(event.id)
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(transport.send).toHaveBeenCalledTimes(2)
    expect(transport.send.mock.calls[1][0]).toEqual(transport.send.mock.calls[0][0])
    expect(transport.reconcile).not.toHaveBeenCalled()
  })

  it('checks an ambiguous send result before performing another send', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'unknown', code: 'CONNECTION_LOST' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })).needsReconciliation).toBe(true)
    await makeDue(event.id)
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).succeeded).toBe(1)
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).toHaveBeenCalledTimes(1)
    expect(transport.reconcile.mock.calls[0][0]).toEqual(transport.send.mock.calls[0][0])
    expect((await worker.listOnecAttempts('inner', event.id, 1, 10)).items.map(item => [item.kind, item.status])).toEqual([
      ['RECONCILE', 'SUCCEEDED'], ['SEND', 'UNKNOWN'],
    ])
  })

  it('keeps polling without sending while the remote outcome is pending', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'unknown', code: 'TIMEOUT' })
    transport.reconcile.mockResolvedValue({ outcome: 'pending' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    for (let index = 0; index < 2; index++) {
      await makeDue(event.id)
      expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).rescheduled).toBe(1)
    }
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).toHaveBeenCalledTimes(2)
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({
      status: 'PENDING', needsReconciliation: true, lastErrorCode: 'RESULT_PENDING',
    })
  })

  it('keeps an unknown send outcome when reconciliation is rejected', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'unknown', code: 'TIMEOUT' })
    transport.reconcile.mockResolvedValueOnce({ outcome: 'rejected', code: 'AUTHORIZATION_FAILED' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    await makeDue(event.id)
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).failed).toBe(1)
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({
      status: 'FAILED', needsReconciliation: true, lastErrorCode: 'AUTHORIZATION_FAILED',
    })
    expect(transport.send).toHaveBeenCalledTimes(1)
  })

  it('allows a send only on a later attempt after authoritative absence was confirmed', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'unknown', code: 'TIMEOUT' })
    transport.reconcile.mockResolvedValueOnce({ outcome: 'absent' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    await makeDue(event.id)
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'PENDING', needsReconciliation: false })
    await makeDue(event.id)
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(transport.send).toHaveBeenCalledTimes(2)
    expect(transport.send.mock.calls[1][0].idempotencyKey).toBe(event.idempotencyKey)
    expect((await worker.listOnecAttempts('inner', event.id, 1, 10)).items.map(item => item.status)).toEqual(['SUCCEEDED', 'ABSENT', 'UNKNOWN'])
  })

  it.each(['INVALID_DATA', 'MISSING_MAPPING', 'AUTHORIZATION_FAILED'])('stops automatic processing after a definitive rejection: %s', async code => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValue({ outcome: 'rejected', code })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).failed).toBe(1)
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'FAILED', lastErrorCode: code, needsReconciliation: false })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).claimed).toBe(0)
    expect(transport.send).toHaveBeenCalledTimes(1)
  })

  it('stops after five attempts without discarding an uncertain outcome', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValue({ outcome: 'unknown', code: 'TIMEOUT' })
    transport.reconcile.mockResolvedValue({ outcome: 'pending' })
    for (let index = 0; index < 5; index++) {
      await makeDue(event.id)
      await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    }
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'FAILED', attemptCount: 5, needsReconciliation: true })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).claimed).toBe(0)
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).toHaveBeenCalledTimes(4)
  })

  it('fences an expired worker and reconciles after another worker takes over', async () => {
    const event = await prepare()
    const first = adapter()
    let release!: (result: unknown) => void
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    first.send.mockImplementationOnce(() => {
      started()
      return new Promise(resolve => { release = resolve })
    })
    const running = worker.processOnecBatch({ brand: 'inner', adapter: first, limit: 1 })
    await ready
    try {
      await db.onecOutboxEvent.update({ where: { id: event.id }, data: { leaseExpiresAt: new Date(0) } })
      const replacement = adapter()
      replacement.reconcile.mockResolvedValue({ outcome: 'confirmed', documentId: 'reconciled-document' })
      expect((await worker.processOnecBatch({ brand: 'inner', adapter: replacement })).succeeded).toBe(1)
      expect(replacement.send).not.toHaveBeenCalled()
      release({ outcome: 'confirmed', documentId: 'late-document' })
      expect((await running).leaseLost).toBe(1)
      expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({
        status: 'SUCCEEDED', externalDocumentId: 'reconciled-document', attemptCount: 2,
      })
      expect((await worker.listOnecAttempts('inner', event.id, 1, 10)).items.map(item => item.status)).toEqual(['SUCCEEDED', 'EXPIRED'])
    } finally { release({ outcome: 'unknown', code: 'TIMEOUT' }); await running }
  })

  it('does not accept a result after lease expiry even before another worker takes over', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockImplementationOnce(async () => {
      await db.onecOutboxEvent.update({ where: { id: event.id }, data: { leaseExpiresAt: new Date(0) } })
      return { outcome: 'confirmed', documentId: 'late-document' }
    })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport, limit: 1 })).leaseLost).toBe(1)
    expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe('PROCESSING')
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).toHaveBeenCalledTimes(1)
  })

  it('recovers an expired final attempt as failed without another external request', async () => {
    const event = await prepare()
    const attempt = await db.onecExchangeAttempt.create({ data: { eventId: event.id, number: 5, kind: 'SEND' } })
    await db.onecOutboxEvent.update({ where: { id: event.id }, data: {
      status: 'PROCESSING', attemptCount: 5, attemptsInCycle: 5, leaseToken: attempt.id, leaseExpiresAt: new Date(0),
    } })
    const transport = adapter()
    expect(await worker.processOnecBatch({ brand: 'inner', adapter: transport })).toMatchObject({ claimed: 0, failed: 1 })
    expect(transport.send).not.toHaveBeenCalled()
    expect(transport.reconcile).not.toHaveBeenCalled()
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'FAILED', needsReconciliation: true, lastErrorCode: 'ATTEMPT_LIMIT' })
    expect((await db.onecExchangeAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).status).toBe('EXPIRED')
  })

  it('bounds a hanging adapter, aborts it and checks the outcome instead of resending', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockImplementationOnce(() => new Promise(() => {}))
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport, timeoutMs: 10 })).rescheduled).toBe(1)
    expect(transport.send.mock.calls[0][1].aborted).toBe(true)
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ lastErrorCode: 'TIMEOUT', needsReconciliation: true })
    await makeDue(event.id)
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).toHaveBeenCalledTimes(1)
  })

  it('persists only controlled error codes when an adapter throws sensitive details', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockRejectedValue(new Error('private-token private-customer-data'))
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    const saved = await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })
    const history = await worker.listOnecAttempts('inner', event.id, 1, 10)
    expect(saved.lastErrorCode).toBe('TRANSPORT_ERROR')
    expect(JSON.stringify({ saved, history })).not.toContain('private-')
  })

  it('treats malformed adapter responses as uncertain, never as a successful operation', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'confirmed', documentId: '' })
    transport.reconcile.mockResolvedValueOnce({ outcome: 'private-invalid-response' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    await makeDue(event.id)
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'PENDING', needsReconciliation: true, lastErrorCode: 'INVALID_RESPONSE' })
    expect(transport.send).toHaveBeenCalledTimes(1)
  })

  it('recovers through lookup if saving a confirmed send result fails', async () => {
    const event = await prepare()
    const transport = adapter()
    await db.$executeRawUnsafe(`CREATE FUNCTION onec_it_reject_result() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status = 'SUCCEEDED' THEN RAISE EXCEPTION 'test result persistence failure'; END IF; RETURN NEW; END $$`)
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER onec_it_reject_result BEFORE UPDATE ON "OnecOutboxEvent" FOR EACH ROW EXECUTE FUNCTION onec_it_reject_result()`)
      await expect(worker.processOnecBatch({ brand: 'inner', adapter: transport })).rejects.toThrow()
      expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'PROCESSING', needsReconciliation: true })
      expect((await worker.listOnecAttempts('inner', event.id, 1, 10)).items[0].status).toBe('STARTED')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS onec_it_reject_result ON "OnecOutboxEvent"')
      await db.$executeRawUnsafe('DROP FUNCTION onec_it_reject_result()')
    }
    await db.onecOutboxEvent.update({ where: { id: event.id }, data: { leaseExpiresAt: new Date(0) } })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(transport.reconcile).toHaveBeenCalledTimes(1)
    expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe('SUCCEEDED')
  })

  it('does not claim events or reveal history from another storefront', async () => {
    const event = await prepare()
    const transport = adapter()
    expect((await worker.processOnecBatch({ brand: 'sprint-power', adapter: transport })).claimed).toBe(0)
    expect(transport.send).not.toHaveBeenCalled()
    await expect(worker.listOnecAttempts('sprint-power', event.id, 1, 10)).rejects.toMatchObject({ status: 404 })
  })

  it('leaves the queue untouched when no complete adapter is configured', async () => {
    const event = await prepare()
    await expect(worker.processOnecBatch({ brand: 'inner', adapter: undefined })).rejects.toMatchObject({ status: 503 })
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'PENDING', attemptCount: 0 })
  })

  it('requeues failed events without changing identity, snapshot or lifetime attempt numbering', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'rejected', code: 'MISSING_MAPPING' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    const retried = await exchange.retryOnecEvent('inner', event.id, 'admin-1', 1)
    expect(retried).toMatchObject({ status: 'PENDING', attemptCount: 1, attemptsInCycle: 0, idempotencyKey: event.idempotencyKey, payload: event.payload })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ status: 'SUCCEEDED', attemptCount: 2, attemptsInCycle: 1 })
    expect((await worker.listOnecAttempts('inner', event.id, 1, 30)).items.map(item => item.number)).toEqual([2, 1])
    expect((await exchange.getOnecEvent('inner', event.id)).manualRetries).toMatchObject([
      { actorId: 'admin-1', previousAttemptCount: 1, previousErrorCode: 'MISSING_MAPPING', needsReconciliation: false },
    ])
  })

  it('starts a fresh retry budget but retains reconciliation after an unknown final outcome', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValueOnce({ outcome: 'unknown', code: 'TIMEOUT' })
    transport.reconcile.mockResolvedValue({ outcome: 'pending' })
    for (let index = 0; index < 5; index++) {
      await makeDue(event.id); await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    }
    await exchange.retryOnecEvent('inner', event.id, 'admin-1', 5)
    transport.reconcile.mockResolvedValueOnce({ outcome: 'confirmed', documentId: 'document-after-retry' })
    expect((await worker.processOnecBatch({ brand: 'inner', adapter: transport })).succeeded).toBe(1)
    expect(transport.send).toHaveBeenCalledTimes(1)
    expect(await db.onecOutboxEvent.findUnique({ where: { id: event.id } })).toMatchObject({ attemptCount: 6, attemptsInCycle: 1, externalDocumentId: 'document-after-retry' })
    expect((await exchange.getOnecEvent('inner', event.id)).manualRetries[0].needsReconciliation).toBe(true)
  })

  it('allows only one concurrent manual retry and rejects a stale retry after another cycle fails', async () => {
    const event = await prepare()
    const transport = adapter()
    transport.send.mockResolvedValue({ outcome: 'rejected', code: 'INVALID_DATA' })
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    const results = await Promise.allSettled([
      exchange.retryOnecEvent('inner', event.id, 'admin-1', 1), exchange.retryOnecEvent('inner', event.id, 'admin-2', 1),
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await db.onecManualRetry.count({ where: { eventId: event.id } })).toBe(1)
    await worker.processOnecBatch({ brand: 'inner', adapter: transport })
    await expect(exchange.retryOnecEvent('inner', event.id, 'admin-1', 1)).rejects.toMatchObject({ status: 409 })
    expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe('FAILED')
  })

  it.each(['PENDING', 'PROCESSING', 'SUCCEEDED'] as const)('does not manually retry an event in %s', async status => {
    const event = await prepare()
    await db.onecOutboxEvent.update({ where: { id: event.id }, data: { status } })
    await expect(exchange.retryOnecEvent('inner', event.id, 'admin-1', 0)).rejects.toMatchObject({ status: 409 })
    expect(await db.onecManualRetry.count({ where: { eventId: event.id } })).toBe(0)
  })

  it('does not expose or requeue an event from another storefront', async () => {
    const event = await prepare()
    await db.onecOutboxEvent.update({ where: { id: event.id }, data: { status: 'FAILED' } })
    await expect(exchange.getOnecEvent('sprint-power', event.id)).rejects.toMatchObject({ status: 404 })
    await expect(exchange.retryOnecEvent('sprint-power', event.id, 'admin-1', 0)).rejects.toMatchObject({ status: 404 })
    expect(await db.onecManualRetry.count({ where: { eventId: event.id } })).toBe(0)
  })

  it('rolls back requeuing if writing the manual retry audit fails', async () => {
    const event = await prepare()
    await db.onecOutboxEvent.update({ where: { id: event.id }, data: { status: 'FAILED' } })
    await db.$executeRawUnsafe(`CREATE FUNCTION onec_it_reject_retry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit failure'; END $$`)
    try {
      await db.$executeRawUnsafe(`CREATE TRIGGER onec_it_reject_retry BEFORE INSERT ON "OnecManualRetry" FOR EACH ROW EXECUTE FUNCTION onec_it_reject_retry()`)
      await expect(exchange.retryOnecEvent('inner', event.id, 'admin-1', 0)).rejects.toThrow()
      expect((await db.onecOutboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status).toBe('FAILED')
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS onec_it_reject_retry ON "OnecManualRetry"')
      await db.$executeRawUnsafe('DROP FUNCTION onec_it_reject_retry()')
    }
  })

  it('filters events by stored order number and status even after deleting the source order', async () => {
    const event = await prepare()
    const orderNumber = (event.payload as { orderNumber: number }).orderNumber
    await db.onecOutboxEvent.create({ data: {
      brand: 'inner', eventType: 'ORDER_PAID', sourceId: 'onec-it-filter', idempotencyKey: 'onec-it-filter', payload: { orderNumber: 2147483647 }, status: 'FAILED',
    } })
    expect((await exchange.listOnecEvents('inner', 1, 30, { status: 'FAILED' })).items.map(item => item.sourceId)).toEqual(['onec-it-filter'])
    await db.orderItem.deleteMany({ where: { orderId } }); await db.order.delete({ where: { id: orderId } })
    expect((await exchange.listOnecEvents('inner', 1, 30, { orderNumber })).items.map(item => item.id)).toEqual([event.id])
  })

  it('suggests only products of the selected storefront', async () => {
    await db.product.create({ data: { id: 'onec-it-sprint', tildaUid: 'onec-it-sprint', title: 'Source Sprint', sku: 'SKU-2', brand: 'sprint-power', price: 100 } })
    expect((await exchange.suggestOnecProducts('inner', 'Source')).map(item => item.id)).toEqual([productId])
    expect((await exchange.suggestOnecProducts('sprint-power', 'SKU-')).map(item => item.id)).toEqual(['onec-it-sprint'])
  })

  it.each(['UTC', 'Europe/Moscow'])('uses the real UTC instant with database session zone %s', async zone => {
    const instant = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('TimeZone', ${zone}, true)`
      return databaseNow(tx)
    })
    expect(Math.abs(instant.getTime() - Date.now())).toBeLessThan(2000)
  })

  it('sets manual retry availability to the real current instant', async () => {
    const event = await prepare()
    await db.onecOutboxEvent.update({ where: { id: event.id }, data: { status: 'FAILED' } })
    const retried = await exchange.retryOnecEvent('inner', event.id, 'admin-1', 0)
    expect(Math.abs(retried.nextAttemptAt.getTime() - Date.now())).toBeLessThan(2000)
  })
})
