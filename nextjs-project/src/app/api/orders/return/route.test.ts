import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_COOKIE, createPaymentReturn, STATUS_COOKIE } from '@/lib/payment-return'
import { GET as exchange } from './route'
import { GET as oldRead, POST as check } from '../[id]/metrika-purchase/route'

const { findFirst, claim } = vi.hoisted(() => ({ findFirst: vi.fn(), claim: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: { order: { findFirst } } }))
vi.mock('@/lib/analytics/purchase-server', () => ({ claimBrowserPurchase: claim }))

const order = {
  id: 'cmqrstuvw00000h452233abcd',
  status: 'paid',
  total: 1050,
  items: [{ productId: 'p', product: { title: 'Бульон' }, price: 1050, quantity: 1 }],
}
const inner = 'innerhealth.ru'
const sprint = 'sprintpower.ru'

function checkArgs(id: string, cookie = '', host = inner, extra: Record<string, string> = {}) {
  return [
    new NextRequest(`https://${host}/api/orders/${id}/metrika-purchase`, {
      method: 'POST',
      headers: { host, cookie, 'x-payment-return': 'receipt', ...extra },
    }),
    { params: Promise.resolve({ id }) },
  ] as const
}

async function issue(brand: 'inner' | 'sprint-power' = 'inner') {
  const { returnUrl, proof, receipt } = await createPaymentReturn(order.id, brand)
  const host = brand === 'inner' ? inner : sprint
  const res = await exchange(new Request(returnUrl, { headers: { host } }))
  const status = res.cookies.get(STATUS_COOKIE)!
  const cookie = `${STATUS_COOKIE}=${status.value}`
  const original = cookie + `; ${BROWSER_COOKIE}=${proof}`
  return { returnUrl, receipt: receipt!, status, cookie, original, res, host }
}

describe('YooKassa return', () => {
  beforeEach(() => {
    vi.stubEnv('NEXTAUTH_SECRET', 'a-dedicated-test-secret-of-over-32-bytes')
    vi.stubEnv('APP_URL', '')
    vi.stubEnv('NEXTAUTH_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SPRINT_POWER_SITE_URL', 'https://sprintpower.ru')
    vi.stubEnv('NEXT_PUBLIC_INNER_SITE_URL', 'https://innerhealth.ru')
    findFirst.mockResolvedValue(order)
    claim.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.resetAllMocks()
  })

  it.each(['inner', 'sprint-power'] as const)('exchanges an opaque %s ticket before rendering any page', async brand => {
    const { returnUrl, receipt, status, res, host } = await issue(brand)
    expect(returnUrl.length).toBeLessThan(512)
    expect(returnUrl).toMatch(`https://${host}/api/orders/return?ticket=`)
    expect(returnUrl).not.toContain(order.id)
    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(`/cart?payment=return&receipt=${receipt}`)
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(status.httpOnly).toBe(true)
    expect(status.path).toBe(`/api/orders/${receipt}/metrika-purchase`)
    expect(findFirst).not.toHaveBeenCalled()
    expect(claim).not.toHaveBeenCalled()
  })

  it('does not expose order, claim or items when opening the signed link in a new browser', async () => {
    const { receipt, cookie } = await issue()
    const result = await check(...checkArgs(receipt, cookie))
    expect(await result.json()).toEqual({ ok: true, status: 'paid' })
    expect(claim).not.toHaveBeenCalled()
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: order.id, brand: 'inner', deletedAt: null, yookassaPaymentId: { not: null }, ycpCheckout: null },
    }))
  })

  it('rejects a tampered, wrong-brand or expired ticket and never redirects to a user-supplied host', async () => {
    vi.useFakeTimers()
    const { returnUrl, cookie, receipt } = await issue()
    for (const [url, host] of [[returnUrl + 'xx', inner], [returnUrl, sprint], ['https://example.org/', 'example.org']]) {
      const res = await exchange(new Request(url, { headers: { host } }))
      expect(res.headers.get('location')).toBe('/cart')
      expect(res.cookies.get(STATUS_COOKIE)).toBeUndefined()
    }
    expect((await check(...checkArgs(receipt, cookie, sprint))).status).toBe(404)
    expect((await check(...checkArgs('different-receipt', cookie))).status).toBe(404)
    vi.setSystemTime(Date.now() + 3 * 60 * 60 * 1000)
    expect((await check(...checkArgs(receipt, cookie))).status).toBe(404)
    expect(findFirst).not.toHaveBeenCalled()
    expect(claim).not.toHaveBeenCalled()
  })

  it('requires the checkout proof for the same receipt and only returns purchase data to one claimant', async () => {
    const { receipt, cookie, original } = await issue()
    const wrong = await check(...checkArgs(receipt, cookie + `; ${BROWSER_COOKIE}=other`))
    expect(await wrong.json()).toEqual({ ok: true, status: 'paid' })
    expect(claim).not.toHaveBeenCalled()
    claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const first = await check(...checkArgs(receipt, original))
    expect(await first.json()).toMatchObject({
      status: 'paid', eligible: true, order: { id: order.id, value: 1050, items: [{ item_id: 'p' }] },
    })
    const second = await check(...checkArgs(receipt, original))
    expect(await second.json()).toEqual({ ok: true, status: 'paid', orderId: order.id, eligible: false })
    expect(claim).toHaveBeenCalledWith(order.id)
  })

  it.each([['pending', 'pending'], ['canceled', 'canceled'], ['payment_review', 'unknown']])(
    'does not claim an order in %s', async (status, expected) => {
      findFirst.mockResolvedValue({ ...order, status })
      const { receipt, original } = await issue()
      const result = await check(...checkArgs(receipt, original))
      expect(await result.json()).toEqual({ ok: true, orderId: order.id, status: expected, eligible: false })
      expect(claim).not.toHaveBeenCalled()
    })

  it('skips ecommerce for Sprint even if the browser is the original one', async () => {
    const { receipt, original } = await issue('sprint-power')
    const result = await check(...checkArgs(receipt, original, sprint))
    expect(await result.json()).toMatchObject({ status: 'paid', eligible: false })
    expect(claim).not.toHaveBeenCalled()
  })

  it('preserves a settled status when analytics cannot make a claim', async () => {
    const { receipt, original } = await issue()
    findFirst.mockResolvedValue({ ...order, status: 'completed' })
    claim.mockRejectedValueOnce(new Error('tracking failure'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const result = await check(...checkArgs(receipt, original))
      expect(await result.json()).toEqual({ ok: true, orderId: order.id, status: 'paid', eligible: false })
      expect(log).toHaveBeenCalledWith('[payment-return] browser purchase claim failed')
    } finally {
      log.mockRestore()
    }
  })

  it('never trusts a receipt alone or a cross-site POST', async () => {
    const { receipt, original } = await issue()
    expect((await check(...checkArgs(receipt))).status).toBe(404)
    expect((await check(...checkArgs(receipt, original, inner, { 'sec-fetch-site': 'cross-site' }))).status).toBe(404)
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('retains verified legacy returns and never consumes an ecommerce claim on GET', async () => {
    const [req, context] = checkArgs(order.id, '', inner, { 'x-payment-return': 'legacy', 'x-payment-id': 'private' })
    const old = await oldRead(new NextRequest(req.url + '?paymentId=private', { headers: { host: inner } }), context)
    expect(await old.json()).toEqual({ ok: true, status: 'paid' })
    expect(claim).not.toHaveBeenCalled()
    const res = await check(req, context)
    expect(await res.json()).toMatchObject({ status: 'paid', eligible: true })
    expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { id: order.id, brand: 'inner', deletedAt: null, yookassaPaymentId: 'private', ycpCheckout: null },
    }))
  })

  it('fails closed without a production secret and offers the snapshot flow in local development', async () => {
    vi.stubEnv('NEXTAUTH_SECRET', '')
    vi.stubEnv('APP_URL', 'http://localhost:3000')
    expect(await createPaymentReturn(order.id, 'inner')).toEqual({ returnUrl: 'http://localhost:3000/cart?payment=return' })
    vi.stubEnv('NODE_ENV', 'production')
    await expect(createPaymentReturn(order.id, 'inner')).rejects.toThrow(/secret/)
  })
})
