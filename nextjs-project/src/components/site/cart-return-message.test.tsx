/** @vitest-environment jsdom */
import { StrictMode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CartReturnMessage } from './cart-return-message'
import { readPendingPaymentRedirect, savePendingPaymentRedirect } from '@/lib/payment-redirect-recovery'

const { ecommerce, goal } = vi.hoisted(() => ({ ecommerce: vi.fn(), goal: vi.fn() }))
vi.mock('@/lib/analytics/metrika-ecommerce', () => ({ pushMetrikaEcommerceEvent: ecommerce }))
vi.mock('@/lib/analytics/metrika', () => ({ reachMetrikaGoal: goal }))

const receipt = '90548988-57b3-45df-97b7-a49675694cab'
const key = 'ih_pending_yookassa_payment'
const snapshot = { orderId: 'o', paymentId: 'private' }
const paid = { ok: true, orderId: 'o', status: 'paid', eligible: true, order: { id: 'o', value: 100, currency: 'RUB', items: [] } }
const pending = { ok: true, orderId: 'o', status: 'pending' }
const signed = <CartReturnMessage brandId="inner" payment="return" receipt={receipt} />
const result = (value: unknown, status = 200) => ({ ok: status === 200, status, json: async () => value })
const fetchMock = vi.fn()
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

describe('cart receipt', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', fetchMock)
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('does not use success or cancellation parameters as a status', async () => {
    const view = render(<CartReturnMessage brandId="inner" payment="success" />)
    await advance(100)
    expect(view.container).toBeEmptyDOMElement()
    view.rerender(<CartReturnMessage brandId="inner" payment="cancel" />)
    await advance(100)
    expect(view.container).toBeEmptyDOMElement()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('retries until the notification arrives without localStorage, with a single browser event', async () => {
    fetchMock.mockResolvedValueOnce(result(pending)).mockResolvedValueOnce(result(paid))
    const view = render(<StrictMode>{signed}</StrictMode>)
    await advance(10)
    expect(view.container).toBeEmptyDOMElement()
    expect(ecommerce).not.toHaveBeenCalled()
    await advance(1000)
    expect(view.getByText('Оплата прошла успешно')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenCalledWith(`/api/orders/${receipt}/metrika-purchase`, expect.objectContaining({
      method: 'POST', headers: { 'x-payment-return': 'receipt' },
    }))
    expect(goal).toHaveBeenCalledTimes(1)
    expect(ecommerce).toHaveBeenCalledTimes(1)
    expect(ecommerce).toHaveBeenCalledWith(expect.objectContaining({
      ecommerce: expect.objectContaining({ transaction_id: 'o' }),
    }))
  })

  it('keeps the existing payment link during pending and drops it on cancellation', async () => {
    savePendingPaymentRedirect('o', 'inner', 'https://example.org/pay')
    fetchMock.mockResolvedValueOnce(result(pending)).mockResolvedValueOnce(result(pending))
      .mockResolvedValueOnce(result(pending)).mockResolvedValueOnce(result({ ...pending, status: 'canceled' }))
    const view = render(signed)
    await advance(3001)
    expect(view.container.querySelector('a')?.href).toBe('https://example.org/pay')
    await advance(4000)
    expect(view.getByText('Оплата отменена')).toBeTruthy()
    expect(view.container.querySelector('a')).toBeNull()
    expect(readPendingPaymentRedirect()).toBeNull()
    expect(goal).not.toHaveBeenCalled()
  })

  it('only posts legacy credentials in headers and verifies the stored pair', async () => {
    localStorage.setItem(key, JSON.stringify({ ...snapshot, createdAt: new Date().toISOString() }))
    fetchMock.mockResolvedValue(result(paid))
    const view = render(<CartReturnMessage brandId="inner" payment="success" />)
    await advance(1)
    expect(view.getByText('Оплата прошла успешно')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledWith('/api/orders/o/metrika-purchase', expect.objectContaining({
      method: 'POST', headers: { 'x-payment-id': 'private' },
    }))
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('can verify an exact snapshot when a browser does not send cookies', async () => {
    localStorage.setItem(key, JSON.stringify({ ...snapshot, receipt, createdAt: new Date().toISOString() }))
    fetchMock.mockResolvedValueOnce(result(null, 404)).mockResolvedValueOnce(result(paid))
    const view = render(signed)
    await advance(1)
    expect(view.getByText('Оплата прошла успешно')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenLastCalledWith('/api/orders/o/metrika-purchase', expect.anything())
  })

  it('clears a matching redirect after losing only the browser cookie', async () => {
    localStorage.setItem(key, JSON.stringify({ ...snapshot, receipt, createdAt: new Date().toISOString() }))
    savePendingPaymentRedirect('o', 'inner', 'https://example.org/pay')
    fetchMock.mockResolvedValueOnce(result({ ok: true, status: 'paid' })).mockResolvedValueOnce(result(paid))
    const view = render(signed)
    await advance(1)
    expect(view.getByText('Оплата прошла успешно')).toBeTruthy()
    expect(readPendingPaymentRedirect()).toBeNull()
    expect(ecommerce).toHaveBeenCalledTimes(1)
  })

  it('preserves signed status if the fallback times out', async () => {
    localStorage.setItem(key, JSON.stringify({ ...snapshot, receipt, createdAt: new Date().toISOString() }))
    fetchMock.mockResolvedValueOnce(result({ ok: true, status: 'paid' })).mockRejectedValueOnce(new Error('timeout'))
    const view = render(signed)
    await advance(1)
    expect(view.getByText('Оплата прошла успешно')).toBeTruthy()
    expect(ecommerce).not.toHaveBeenCalled()
  })

  it('never falls back to the snapshot or link of another order', async () => {
    savePendingPaymentRedirect('other', 'inner', 'https://example.org/other')
    localStorage.setItem(key, JSON.stringify({ ...snapshot, orderId: 'other', createdAt: new Date().toISOString() }))
    fetchMock.mockResolvedValue(result(null, 404))
    const view = render(signed)
    await advance(5000)
    expect(view.container).toBeEmptyDOMElement()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(readPendingPaymentRedirect()?.orderId).toBe('other')
    expect(localStorage.getItem(key)).toContain('other')
  })

  it('displays verified status when another browser already claimed purchase', async () => {
    fetchMock.mockResolvedValue(result({ status: 'paid', ok: true }))
    const view = render(signed)
    await advance(1)
    expect(view.getByText('Оплата прошла успешно')).toBeTruthy()
    expect(ecommerce).not.toHaveBeenCalled()
    expect(goal).not.toHaveBeenCalled()
  })

  it('does not retry indefinitely or offer another order while pending', async () => {
    savePendingPaymentRedirect('other', 'inner', 'https://example.org/other')
    fetchMock.mockRejectedValueOnce(new Error('network')).mockResolvedValue(result(pending))
    const view = render(signed)
    await advance(180000)
    expect(fetchMock).toHaveBeenCalledTimes(8)
    expect(view.container).toBeEmptyDOMElement()
    expect(goal).not.toHaveBeenCalled()
  })
})
