import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type * as OrderService from './order.service'

vi.mock('server-only', () => ({}))

// Opt-in disposable localhost database only. Never use the application's DATABASE_URL.
const testUrl = process.env.ORDERS_TEST_DATABASE_URL
describe.runIf(Boolean(testUrl))('ordinary order cancellation with PostgreSQL', () => {
  let db: PrismaClient
  let service: typeof OrderService
  const productId = 'orders-cancel-it-product'
  const orderId = 'orders-cancel-it-order'

  beforeAll(async () => {
    const url = new URL(testUrl!)
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/innerhealth_orders_test') {
      throw new Error('ORDERS_TEST_DATABASE_URL must point to localhost/innerhealth_orders_test')
    }
    process.env.DATABASE_URL = testUrl
    db = (await import('@/lib/prisma')).prisma
    service = await import('./order.service')
  })

  async function clean() {
    await db.orderItem.deleteMany({ where: { orderId } })
    await db.order.deleteMany({ where: { id: orderId } })
    await db.product.deleteMany({ where: { id: productId } })
  }

  beforeEach(async () => {
    await clean()
    await db.product.create({ data: { id: productId, tildaUid: productId, brand: 'inner', title: 'Коллаген', price: 100, quantity: 8 } })
    await db.order.create({ data: { id: orderId, brand: 'inner', status: 'pending', total: 200, items: { create: { productId, quantity: 2, price: 100 } } } })
  })

  afterAll(async () => {
    if (db) { await clean(); await db.$disconnect() }
  })

  async function state() {
    const [product, order] = await Promise.all([
      db.product.findUniqueOrThrow({ where: { id: productId } }),
      db.order.findUniqueOrThrow({ where: { id: orderId } }),
    ])
    return { quantity: product.quantity, status: order.status }
  }

  it('returns the reserved stock exactly once across six simultaneous cancellations', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => service.cancelPendingOrderAndRestoreStock(orderId)))
    expect(results.filter(result => result.changed)).toHaveLength(1)
    expect(results.every(result => result.found && result.status === 'canceled')).toBe(true)
    expect(await state()).toEqual({ quantity: 10, status: 'canceled' })
    expect(await service.cancelPendingOrderAndRestoreStock(orderId)).toMatchObject({ changed: false, status: 'canceled' })
    expect(await state()).toEqual({ quantity: 10, status: 'canceled' })
  })

  it('keeps a paid order and its stock reservation intact', async () => {
    await db.order.update({ where: { id: orderId }, data: { status: 'paid' } })
    expect(await service.cancelPendingOrderAndRestoreStock(orderId)).toEqual({ found: true, changed: false, previousStatus: 'paid', status: 'paid' })
    expect(await state()).toEqual({ quantity: 8, status: 'paid' })
  })

  it('rolls back the cancellation claim when restoring stock fails', async () => {
    await db.$executeRawUnsafe(`CREATE FUNCTION orders_cancel_it_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."id" = '${productId}' THEN RAISE EXCEPTION 'test stock restore failure'; END IF; RETURN NEW; END $$`)
    try {
      await db.$executeRawUnsafe('CREATE TRIGGER orders_cancel_it_reject BEFORE UPDATE ON "Product" FOR EACH ROW EXECUTE FUNCTION orders_cancel_it_reject()')
      await expect(service.cancelPendingOrderAndRestoreStock(orderId)).rejects.toThrow()
      expect(await state()).toEqual({ quantity: 8, status: 'pending' })
    } finally {
      await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS orders_cancel_it_reject ON "Product"')
      await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS orders_cancel_it_reject()')
    }
    expect((await service.cancelPendingOrderAndRestoreStock(orderId)).changed).toBe(true)
    expect(await state()).toEqual({ quantity: 10, status: 'canceled' })
  })

  it('does not create stock for unlimited or preorder products', async () => {
    await db.product.update({ where: { id: productId }, data: { quantity: null } })
    expect((await service.cancelPendingOrderAndRestoreStock(orderId)).changed).toBe(true)
    expect(await state()).toEqual({ quantity: null, status: 'canceled' })
  })
})
