import { afterEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { markOrderPaidWithOnecEvent } from '@/services/onec-exchange.service'
import { claimBrowserPurchase, dispatchPurchases } from './purchase-server'

vi.mock('server-only', () => ({}))

const clientId = '1234567891112223334'
describe.runIf(process.env.ONEC_TEST_DATABASE_URL?.startsWith('postgresql://localhost/innerhealth_onec_test?host=/private/tmp/')
  && process.env.DATABASE_URL === process.env.ONEC_TEST_DATABASE_URL)('verified checkout payments on a private PostgreSQL socket', () => {
  const fixture = async (brand = 'inner', client: string | null = clientId) => {
    const id = 'purchase-test-' + crypto.randomUUID()
    const productId = id + '-sku'
    await prisma.product.create({ data: { id: productId, brand, tildaUid: productId, price: 125, title: 'Item' } })
    await prisma.order.create({ data: {
      id, status: 'pending', brand, yookassaPaymentId: id + '-provider', total: 250,
      items: { create: [{ productId, quantity: 2, price: 125 }, { productId, quantity: 1, price: 0, isGift: true }] },
      ...(client && { storePurchase: { create: { clientId: client } } }),
    } })
    return id
  }
  const read = (orderId: string) => prisma.storePurchase.findUniqueOrThrow({ where: { orderId } })
  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    const id = { startsWith: 'purchase-test-' }
    await prisma.onecOutboxEvent.deleteMany({ where: { sourceId: id } })
    await prisma.orderItem.deleteMany({ where: { orderId: id } })
    await prisma.order.deleteMany({ where: { id } })
    await prisma.product.deleteMany({ where: { id } })
  })

  it('records one payment for concurrent callbacks and grants the browser claim only once', async () => {
    vi.stubEnv('METRIKA_MP_ENABLED', '0')
    const mocked = vi.fn()
    vi.stubGlobal('fetch', mocked)
    const id = await fixture()
    expect(await claimBrowserPurchase(id)).toBe(false)
    const capturedAt = new Date(Date.now() - 2500)
    const results = await Promise.all(Array.from({ length: 5 }, () => markOrderPaidWithOnecEvent(id, undefined, capturedAt)))
    expect(results.filter(r => r.changed)).toHaveLength(1)
    expect(await read(id)).toMatchObject({ state: 'browser', total: 250, capturedAt })
    const claims = await Promise.all(Array.from({ length: 6 }, () => claimBrowserPurchase(id)))
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await read(id)).state).toBe('browser_claimed')
    await prisma.order.update({ where: { id }, data: { status: 'pending' } })
    await markOrderPaidWithOnecEvent(id)
    expect(await claimBrowserPurchase(id)).toBe(false)
    expect(await dispatchPurchases()).toEqual({ enabled: false, checked: 0 })
    expect(mocked).not.toHaveBeenCalled()
  })

  it('records the sale without a ClientID and excludes other brands', async () => {
    const id = await fixture('inner', null)
    const other = await fixture('sprint-power', null)
    for (const key of [id, other]) await markOrderPaidWithOnecEvent(key)
    expect(await read(id)).toMatchObject({ clientId: null, state: 'browser', total: 250 })
    expect(await claimBrowserPurchase(other)).toBe(false)
    expect(await prisma.storePurchase.count({ where: { orderId: other } })).toBe(0)
    await prisma.order.update({ where: { id }, data: { status: 'completed' } })
    expect(await claimBrowserPurchase(id)).toBe(true)
  })

  it.each(['accepted', 'uncertain'])('gives a verified event one exclusive delivery attempt, %s', async state => {
    vi.stubEnv('METRIKA_MP_ENABLED', '1')
    vi.stubEnv('METRIKA_MP_TOKEN', 'unit-test-only')
    const mocked = vi.fn().mockImplementation(async () => {
      if (state === 'uncertain') throw new Error('timeout')
      return new Response(null, { status: 200 })
    })
    vi.stubGlobal('fetch', mocked)
    const id = await fixture()
    const captured = new Date(Date.now() - 3000)
    await markOrderPaidWithOnecEvent(id, undefined, captured)
    expect(await claimBrowserPurchase(id)).toBe(false)
    await Promise.all([dispatchPurchases(), dispatchPurchases()])
    await dispatchPurchases()
    expect(mocked).toHaveBeenCalledTimes(1)
    const params = new URLSearchParams(mocked.mock.calls[0][1].body)
    expect(Object.fromEntries(params)).toEqual({
      dl: 'https://innerhealth.ru/cart', t: 'event', cid: clientId, pa: 'purchase', ti: id, tr: '250.00', cu: 'RUB',
      et: String(Math.floor(captured.getTime() / 1000)), pr1id: id + '-sku', pr1pr: '125.00', pr1qt: '2',
    })
    expect(await read(id)).toMatchObject({ state, clientId: null })
  })
})
