/* @vitest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CookieConsent } from './cookie-consent'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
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
