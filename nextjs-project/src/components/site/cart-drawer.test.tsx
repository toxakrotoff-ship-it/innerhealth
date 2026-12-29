/* @vitest-environment jsdom */
import { StrictMode, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { logAnalyticsEvent } from '@/lib/analytics/analytics-client'
import { useCartStore } from '@/store/cart-store'
import { CartDrawer } from './cart-drawer'
import { CookieConsent } from './cookie-consent'
import { VpnNoticeBanner } from './vpn-notice-banner'

vi.mock('@/lib/analytics/analytics-client', () => ({ logAnalyticsEvent: vi.fn() }))
vi.mock('next/link', () => ({
  default: (props: ComponentProps<'a'>) => <a {...props} onClick={event => {
    event.preventDefault()
    props.onClick?.(event)
  }} />,
}))

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.clearAllMocks()
  useCartStore.setState(useCartStore.getInitialState(), true)
  localStorage.clear()
})

it.each(['inner', 'sprint-power'] as const)('keeps the %s drawer and its backdrop above both unanswered notices', (brandId) => {
  useCartStore.getState().addItem({ productId: 'new', title: 'Product', quantity: 1 })
  useCartStore.getState().openDrawer()
  const { container } = render(<>
    <VpnNoticeBanner brandId={brandId} />
    <CartDrawer />
    <CookieConsent brandId={brandId} />
  </>)

  // jsdom has no hit testing, so compare the actual Tailwind layers in the storefront.
  const layer = (el: HTMLElement) => Number(el.className.match(/\bz-\[?(\d+)/)?.[1])
  const cookies = screen.getByLabelText(/cookies/)
  const vpn = container.querySelector<HTMLElement>('[role="status"]')!
  const cart = screen.getByLabelText('Корзина')
  const backdrop = container.querySelector<HTMLElement>('[role="presentation"]')!
  expect(layer(cart)).toBeGreaterThan(layer(backdrop))
  expect(layer(backdrop)).toBeGreaterThan(Math.max(layer(cookies), layer(vpn)))
  expect(cart).toContainElement(screen.getByText('Оформить заказ'))
  expect(cart).toContainElement(screen.getByLabelText('Закрыть'))

  fireEvent.click(backdrop)
  expect(cart).toHaveAttribute('inert')
  expect(cookies).toBeVisible()
  expect(vpn).toBeVisible()
  expect(localStorage.getItem('cookie-consent-accepted')).toBeNull()
  expect(localStorage.getItem('vpn-notice-dismissed')).toBeNull()
})

it('keeps keyboard focus inside the cart until Escape restores the opening control', () => {
  useCartStore.getState().addItem({ productId: 'new', title: 'Product', quantity: 1 })
  render(<><button>Open cart</button><CartDrawer /></>)
  const opener = screen.getByText('Open cart')
  opener.focus()
  act(() => useCartStore.getState().openDrawer())

  const close = screen.getByLabelText('Закрыть')
  const checkout = screen.getByText('Оформить заказ')
  expect(close).toHaveFocus()
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(checkout).toHaveFocus()
  fireEvent.keyDown(checkout, { key: 'Tab' })
  expect(close).toHaveFocus()
  fireEvent.keyDown(close, { key: 'Escape' })
  expect(opener).toHaveFocus()
  expect(useCartStore.getState().isDrawerOpen).toBe(false)
})

it('tracks one opening and one outcome per drawer, excluding page parameters', () => {
  window.history.replaceState(null, '', '/catalog?token=private')
  useCartStore.getState().addItem({ productId: 'new', title: 'Product', quantity: 1 })
  useCartStore.getState().openDrawer()
  render(<StrictMode><CartDrawer /></StrictMode>)
  fireEvent.click(screen.getByLabelText('Закрыть'))
  act(() => useCartStore.getState().openDrawer())
  fireEvent.click(screen.getByText('Оформить заказ'))
  const calls = vi.mocked(logAnalyticsEvent).mock.calls.map(([event]) => event)
  expect(calls.map(event => event.meta?.cartAction)).toEqual([
    'CART_DRAWER_OPEN', 'CART_DRAWER_CLOSE', 'CART_DRAWER_OPEN', 'CART_DRAWER_CHECKOUT',
  ])
  expect(calls.every(event => event.path === '/catalog')).toBe(true)
  expect(useCartStore.getState().isDrawerOpen).toBe(false)
})
