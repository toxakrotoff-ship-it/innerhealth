import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatchPurchases, purchaseBatch } from './purchase-server'
import { METRIKA_COUNTER_ID_BY_BRAND } from './metrika-config'

const { send, findMany, updateMany } = vi.hoisted(() => ({
  send: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('undici', () => ({ fetch: send }))
vi.mock('@/lib/prisma', () => ({ prisma: { storePurchase: { findMany, updateMany } } }))

function purchase() {
  return {
    orderId: 'sale-1', clientId: '1234567890123456789', capturedAt: new Date(Date.now() - 3000), total: 250.5,
    order: { items: [
      { productId: 'A&1', price: 25, quantity: 2 },
      { productId: 'Б\n2', price: 200.5, quantity: 1 },
    ] },
  }
}

describe('Metrika purchase batch', () => {
  afterEach(() => {
    vi.resetAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('encodes exactly one goal and one transaction, without extra lines or double revenue', () => {
    const row = purchase()
    const batch = purchaseBatch(row, Date.now())!
    const event = {
      cid: row.clientId, t: 'event', dl: 'https://innerhealth.ru/cart',
      et: String(Math.floor(row.capturedAt.getTime() / 1000)),
    }
    expect(batch.split('\n').map(line => Object.fromEntries(new URLSearchParams(line)))).toEqual([
      { ...event, ea: 'purchase', params: JSON.stringify({ orderId: row.orderId }) },
      {
        ...event, pa: 'purchase', ti: row.orderId, tr: '250.50', cu: 'RUB',
        pr1id: 'A&1', pr1pr: '25.00', pr1qt: '2', pr2id: 'Б\n2', pr2pr: '200.50', pr2qt: '1',
      },
    ])
  })

  it('omits both hits for invalid attribution, missing products or an out-of-window capture', () => {
    const now = Date.now()
    for (const invalid of [
      { clientId: 'v1-visit' }, { order: { items: [] } }, { total: 0 },
      { capturedAt: new Date(now - 12 * 3600000) }, { capturedAt: new Date(now + 1) },
    ]) expect(purchaseBatch({ ...purchase(), ...invalid }, now)).toBeNull()
  })

  it.each([
    [200, '<!-- OK -->', 'accepted'],
    [200, '<html>unexpected</html>', 'uncertain'],
    [400, '<!-- invalid token -->', 'rejected'],
    [503, 'unavailable', 'uncertain'],
    [0, 'timeout', 'uncertain'],
  ] as const)('keeps MP out of Next fetch and logs on %i %s', async (status, body, state) => {
    const token = 'mock-token'
    vi.stubEnv('METRIKA_MP_ENABLED', '1')
    vi.stubEnv('METRIKA_MP_TOKEN', token)
    vi.stubGlobal('fetch', vi.fn())
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const row = purchase()
    findMany.mockResolvedValue([row])
    updateMany.mockResolvedValue({ count: 1 })
    if (status) send.mockResolvedValue(new Response(body, { status }))
    else send.mockRejectedValue(new Error('timeout ms=' + token))
    expect(await dispatchPurchases()).toEqual({ enabled: true, checked: 1 })
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
    const [url, options] = send.mock.calls[0]
    const target = new URL(url)
    expect(target.origin + target.pathname).toBe('https://mc.yandex.ru/collect/')
    expect(Object.fromEntries(target.searchParams)).toEqual({ tid: String(METRIKA_COUNTER_ID_BY_BRAND.inner), ms: token })
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', body: purchaseBatch(row, Date.now()) })
    expect(updateMany).toHaveBeenLastCalledWith({
      where: { orderId: row.orderId, state: 'sending' }, data: { state, clientId: null },
    })
  })

  it('does not send either hit when a concurrent worker already won the claim', async () => {
    vi.stubEnv('METRIKA_MP_ENABLED', '1')
    vi.stubEnv('METRIKA_MP_TOKEN', 'mock-token')
    findMany.mockResolvedValue([purchase()])
    updateMany.mockResolvedValue({ count: 0 })
    await dispatchPurchases()
    expect(send).not.toHaveBeenCalled()
  })
})
