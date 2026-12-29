/* @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCartStore } from '@/store/cart-store'

describe('cart-store ownership sync', () => {
  beforeEach(() => {
    localStorage.clear()
    useCartStore.setState(useCartStore.getInitialState(), true)
  })

  it('keeps an item added before an anonymous session response and after reload', async () => {
    useCartStore.getState().addItem({ productId: 'fresh', quantity: 1 })
    useCartStore.getState().openDrawer()
    useCartStore.getState().syncOwner(null)
    expect(useCartStore.getState()).toMatchObject({
      isDrawerOpen: true, items: [{ productId: 'fresh', quantity: 1 }],
    })
    await useCartStore.persist.rehydrate()
    useCartStore.getState().syncOwner(null)
    expect(useCartStore.getState().items).toEqual([{ productId: 'fresh', quantity: 1 }])
  })

  it('discards unowned legacy lines at restore, before a fresh guest adds a product', async () => {
    localStorage.setItem('innerhealth-cart', JSON.stringify({ state: { items: [{ productId: 'legacy', quantity: 2 }] } }))
    await useCartStore.persist.rehydrate()
    expect(useCartStore.getState().items).toEqual([])
    useCartStore.getState().addItem({ productId: 'new', quantity: 1 })
    useCartStore.getState().syncOwner(null)
    expect(useCartStore.getState().items).toMatchObject([{ productId: 'new', quantity: 1 }])
  })

  it.each([false, true])('adopts fresh first-visit lines for an existing session (reload = %s)', async reload => {
    useCartStore.getState().addItem({ productId: 'fresh', quantity: 1 })
    useCartStore.getState().openDrawer()
    if (reload) await useCartStore.persist.rehydrate()
    useCartStore.getState().syncOwner('existing')
    expect(useCartStore.getState()).toMatchObject({
      isDrawerOpen: true, ownerKey: 'user:existing', items: [{ productId: 'fresh', quantity: 1 }],
    })
    useCartStore.getState().syncOwner('other')
    expect(useCartStore.getState().items).toEqual([])
  })

  it.each(['owner', 'other', null])('locks pre-session additions to a pending cart across reload (%s)', async owner => {
    const state = { ownerKey: 'user:owner', items: [{ productId: 'old', quantity: 2 }] }
    localStorage.setItem('innerhealth-cart', JSON.stringify({ state, version: 0 }))
    await useCartStore.persist.rehydrate()
    useCartStore.getState().addItem({ productId: 'old', quantity: 1 })
    useCartStore.getState().addItem({ productId: 'new', quantity: 4 })
    useCartStore.getState().applyGiftLines({ gifts: [{ giftProductId: 'gift', quantity: 1, giftPromotionId: 'promo' }] })
    await useCartStore.persist.rehydrate()
    expect(useCartStore.getState().items).toEqual([])
    useCartStore.getState().syncOwner(owner)
    useCartStore.getState().syncOwner(owner)
    expect(useCartStore.getState().items).toEqual(owner === 'owner'
      ? [{ productId: 'old', quantity: 3 }, { productId: 'new', quantity: 4 }]
      : [])
  })

  it.each([false, true])('cannot overwrite a newer tab on focus, drawer or derived updates (empty = %s)', async empty => {
    await useCartStore.persist.rehydrate()
    useCartStore.getState().syncOwner(null)
    if (!empty) useCartStore.getState().addItem({ productId: 'stale', quantity: 1 })
    const newer = JSON.stringify({ state: { ownerKey: 'guest', items: [{ productId: 'new', quantity: 2 }] }, version: 0 })
    localStorage.setItem('innerhealth-cart', newer)
    useCartStore.getState().syncOwner(null)
    useCartStore.getState().openDrawer()
    useCartStore.getState().mergeItemDetails('stale', { price: 100 })
    useCartStore.getState().applyGiftLines({ gifts: [{ giftProductId: 'gift', quantity: 1, giftPromotionId: 'promo' }] })
    useCartStore.getState().closeDrawer()
    expect(localStorage.getItem('innerhealth-cart')).toBe(newer)
  })

  it.each(['other-user', null, 'owner'])('keeps restored account lines private until session confirmation (%s)', async owner => {
    const state = { ownerKey: 'user:owner', items: [{ productId: 'saved', quantity: 3 }] }
    localStorage.setItem('innerhealth-cart', JSON.stringify({ state }))
    await useCartStore.persist.rehydrate()
    expect(useCartStore.getState().items).toEqual([])
    useCartStore.getState().addItem({ productId: 'saved', quantity: 1 })
    useCartStore.getState().syncOwner(owner)
    const expected = owner === 'other-user' ? [] : [{ productId: 'saved', quantity: owner === null ? 1 : 4 }]
    expect(useCartStore.getState().items).toMatchObject(expected)
    expect(useCartStore.getState().pendingAccountCart).toBeNull()
    await useCartStore.persist.rehydrate()
    useCartStore.getState().syncOwner(owner)
    expect(useCartStore.getState().items).toMatchObject(expected)
  })

  it('continues in memory when browser storage is denied or full', async () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('denied', 'SecurityError') })
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    try {
      await useCartStore.persist.rehydrate()
      useCartStore.getState().addItem({ productId: 'line', quantity: 1 })
      useCartStore.getState().openDrawer()
      useCartStore.getState().syncOwner(null)
      expect(useCartStore.getState()).toMatchObject({ isDrawerOpen: true, items: [{ productId: 'line', quantity: 1 }] })
      useCartStore.getState().syncOwner('another')
      expect(useCartStore.getState().items).toEqual([])
    } finally {
      read.mockRestore()
      write.mockRestore()
    }
  })

  it('clears a guest cart on sign-in', () => {
    useCartStore.getState().syncOwner(null)
    useCartStore.getState().addItem({ productId: 'p-1', quantity: 1 })
    expect(useCartStore.getState().items).toHaveLength(1)

    useCartStore.getState().syncOwner('user-a')

    expect(useCartStore.getState().items).toHaveLength(0)
  })

  it('clears cart when owner changes', () => {
    useCartStore.getState().syncOwner('user-a')
    useCartStore.getState().addItem({ productId: 'p-1', quantity: 1 })
    expect(useCartStore.getState().items).toHaveLength(1)

    useCartStore.getState().syncOwner('user-b')

    expect(useCartStore.getState().items).toHaveLength(0)
  })
})

describe('cart-store gifts reconciliation', () => {
  beforeEach(() => {
    localStorage.clear()
    useCartStore.setState({
      items: [],
      isDrawerOpen: false,
    })
  })

  it('adds a gift line when missing', () => {
    useCartStore.setState({
      items: [{ productId: 'A', quantity: 1, price: 100 }],
      isDrawerOpen: false,
    })

    useCartStore.getState().applyGiftLines({
      gifts: [{ giftProductId: 'G1', quantity: 1, giftPromotionId: 'P1' }],
    })

    const items = useCartStore.getState().items
    expect(items.some((i) => i.productId === 'G1' && i.isGift === true)).toBe(true)
  })

  it('updates gift quantity and promotion id', () => {
    useCartStore.setState({
      items: [{ productId: 'G1', quantity: 1, price: 0, isGift: true, giftPromotionId: 'P1' }],
      isDrawerOpen: false,
    })

    useCartStore.getState().applyGiftLines({
      gifts: [{ giftProductId: 'G1', quantity: 2, giftPromotionId: 'P2' }],
    })

    const gift = useCartStore.getState().items.find((i) => i.productId === 'G1')
    expect(gift?.quantity).toBe(2)
    expect(gift?.giftPromotionId).toBe('P2')
  })

  it('removes gift lines not present in result', () => {
    useCartStore.setState({
      items: [
        { productId: 'A', quantity: 1, price: 100 },
        { productId: 'G1', quantity: 1, price: 0, isGift: true, giftPromotionId: 'P1' },
      ],
      isDrawerOpen: false,
    })

    useCartStore.getState().applyGiftLines({ gifts: [] })

    expect(useCartStore.getState().items.some((i) => i.isGift === true)).toBe(false)
  })

  it('is idempotent for same gifts', () => {
    useCartStore.setState({
      items: [{ productId: 'A', quantity: 1, price: 100 }],
      isDrawerOpen: false,
    })

    useCartStore.getState().applyGiftLines({
      gifts: [{ giftProductId: 'G1', quantity: 1, giftPromotionId: 'P1' }],
    })
    const once = useCartStore.getState().items

    useCartStore.getState().applyGiftLines({
      gifts: [{ giftProductId: 'G1', quantity: 1, giftPromotionId: 'P1' }],
    })
    const twice = useCartStore.getState().items

    expect(twice).toEqual(once)
  })
})
