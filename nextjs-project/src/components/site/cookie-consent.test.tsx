/* @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CookieConsent } from './cookie-consent'
import { purchaseHeaders, watchPurchaseAttribution } from '@/lib/analytics/purchase-client'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  delete window.ym
})

it('obtains the ClientID when consent is given with checkout already open', () => {
  let id: string | undefined
  window.ym = vi.fn((_counter, _method, callback) => {
    ;(callback as (value: string) => void)('9123456789123456789')
  })
  const stop = watchPurchaseAttribution(value => { id = value })
  try {
    render(<CookieConsent brandId="inner" />)
    expect(window.ym).not.toHaveBeenCalled()
    expect(purchaseHeaders(id)).toEqual({})
    fireEvent.click(screen.getByText('Да, я согласен(-на)'))
    expect(window.ym).toHaveBeenCalledExactlyOnceWith(92621260, 'getClientID', expect.any(Function))
    expect(purchaseHeaders(id)).toEqual({ 'x-metrika-client': '9123456789123456789' })
  } finally {
    stop()
  }
})

it('does not assume consent when storage is blocked, and can still dismiss the notice', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
  const first = render(<CookieConsent brandId="inner" />)
  const button = 'Да, я согласен(-на)'
  fireEvent.click(screen.getByText(button))
  expect(screen.queryByText(button)).toBeNull()
  first.unmount()
  render(<CookieConsent brandId="inner" />)
  expect(screen.getByText(button)).toBeInTheDocument()
})

it('retains the consent after an explicit choice with working storage', () => {
  const first = render(<CookieConsent brandId="inner" />)
  fireEvent.click(screen.getByText('Да, я согласен(-на)'))
  expect(localStorage.getItem('cookie-consent-accepted')).toBe('true')
  first.unmount()
  render(<CookieConsent brandId="inner" />)
  expect(screen.queryByText('Да, я согласен(-на)')).toBeNull()
})
