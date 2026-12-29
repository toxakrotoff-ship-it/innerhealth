/* @vitest-environment jsdom */
import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useCartStore } from '@/store/cart-store'
import { CartOwnerSync } from './cart-owner-sync'

afterEach(() => {
  vi.unstubAllGlobals()
  useCartStore.setState(useCartStore.getInitialState(), true)
})

it('ignores late session responses after a newer focus check', async () => {
  const requests: Array<(response: Response) => void> = []
  vi.stubGlobal('fetch', () => new Promise<Response>(resolve => requests.push(resolve)))
  render(<CartOwnerSync />)
  act(() => {
    useCartStore.getState().addItem({ productId: 'new', quantity: 1 })
    window.dispatchEvent(new Event('focus'))
  })
  expect(requests).toHaveLength(2)
  await act(async () => requests[1](Response.json({})))
  await act(async () => requests[0](Response.json({ user: { id: 'old' } })))
  expect(useCartStore.getState().ownerKey).toBe('guest')
  expect(useCartStore.getState().items).toMatchObject([{ productId: 'new', quantity: 1 }])
})
