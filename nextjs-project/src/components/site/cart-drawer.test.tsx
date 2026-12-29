/* @vitest-environment jsdom */
import { StrictMode, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { logAnalyticsEvent } from '@/lib/analytics/analytics-client'
import { useCartStore } from '@/store/cart-store'
import { CartDrawer } from './cart-drawer'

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
