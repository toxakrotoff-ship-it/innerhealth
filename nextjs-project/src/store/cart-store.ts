import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

export interface CartLine {
  productId: string
  quantity: number
  /** Omitted when rehydrated from localStorage (only productId+quantity persisted). */
  price?: number
  title?: string
  photo?: string | null
  slug?: string | null
  /** Товар уже по акционной цене (есть priceOld) — скидка по промокоду на него не применяется */
  hasPromoPrice?: boolean
  /** Участвует в скидке по промокоду (Rule: скидка только к eligible и не к «уже по акции») */
  isPromoEligible?: boolean
  /** Цена за единицу при применении промокода (если задана — подставляется вместо расчёта %/фикс) */
  discountPrice?: number | null
  /** Gift line inserted by gift promotion sync. */
  isGift?: boolean
  giftPromotionId?: string | null
}

export type CartLineDetails = Partial<
  Pick<
    CartLine,
    'title' | 'price' | 'photo' | 'slug' | 'hasPromoPrice' | 'isPromoEligible' | 'discountPrice'
  >
>

export interface GiftLineInput {
  readonly giftProductId: string
  readonly quantity: number
  readonly giftPromotionId: string
}

interface SavedCart {
  ownerKey: string
  items: Pick<CartLine, 'productId' | 'quantity'>[]
  awaitingSession?: true
}

interface CartState {
  items: CartLine[]
  isDrawerOpen: boolean
  ownerKey: string
  ownerConfirmed: boolean
  pendingAccountCart: SavedCart | null
  addItem: (line: CartLine) => void
  removeItem: (productId: string) => void
  updateQuantity: (productId: string, quantity: number) => void
  mergeItemDetails: (productId: string, details: CartLineDetails) => void
  applyGiftLines: (params: { readonly gifts: readonly GiftLineInput[] }) => void
  syncOwner: (ownerId: string | null) => void
  openDrawer: () => void
  closeDrawer: () => void
  toggleDrawer: () => void
  clearCart: () => void
}

function toOwnerKey(ownerId: string | null): string {
  if (ownerId != null && ownerId.trim().length > 0) return `user:${ownerId.trim()}`
  return 'guest'
}

// Zustand writes on every set, including drawer, gift and detail updates. Don't let
// those overwrite a newer cart in another tab. Compare to this tab's last snapshot.
const emptyCart = JSON.stringify({ state: { ownerKey: 'guest', items: [] }, version: 0 })
let lastCart = emptyCart
const cartStorage = createJSONStorage<SavedCart>(() => ({
  getItem(name) {
    try {
      const saved = window.localStorage.getItem(name)
      lastCart = saved ?? emptyCart
      return saved
    } catch { return null }
  },
  setItem(name, value) {
    if (value === lastCart) return
    lastCart = value
    try { window.localStorage.setItem(name, value) } catch { /* memory only */ }
  },
  removeItem(name) {
    lastCart = emptyCart
    try { window.localStorage.removeItem(name) } catch { /* memory only */ }
  },
}))

function mergeCart(saved: SavedCart, additions: CartLine[]): CartLine[] {
  const items = new Map<string, CartLine>(saved.items.map(item => [item.productId, item]))
  for (const line of additions) {
    if (line.isGift) continue
    const quantity = (items.get(line.productId)?.quantity ?? 0) + line.quantity
    items.set(line.productId, { ...line, quantity })
  }
  return [...items.values()]
}

function restoreCart(snapshot: unknown, current: CartState): CartState {
  const saved = snapshot as Partial<SavedCart> | null
  // Only persisted lines without an owner are ambiguous, never newly added lines.
  if (!saved?.ownerKey || typeof saved.ownerKey !== 'string' || !Array.isArray(saved.items)) return current
  const items = saved.items
    .filter(line => typeof line?.productId === 'string' && Number.isSafeInteger(line.quantity) && line.quantity > 0)
    .map(({ productId, quantity }) => ({ productId, quantity }))
  if (saved.ownerKey === current.ownerKey || saved.ownerKey === 'guest') {
    // A saved guest cart belongs to the guest unless created during the first session check.
    const ownerConfirmed = saved.ownerKey !== 'guest' || (items.length > 0 && saved.awaitingSession !== true)
    return { ...current, ownerKey: saved.ownerKey, ownerConfirmed, items, pendingAccountCart: null }
  }
  if (!saved.ownerKey.startsWith('user:')) return current
  // No account contents are exposed on a shared device until the session is confirmed.
  return { ...current, ownerKey: 'guest', ownerConfirmed: false, items: [], pendingAccountCart: { ownerKey: saved.ownerKey, items } }
}

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      items: [],
      isDrawerOpen: false,
      ownerKey: 'guest',
      ownerConfirmed: false,
      pendingAccountCart: null,

      addItem(line) {
        set((state) => {
          const existing = state.items.find((i) => i.productId === line.productId)
          const items = existing
            ? state.items.map((i) =>
                i.productId === line.productId
                  ? {
                      ...i,
                      quantity: i.quantity + line.quantity,
                      hasPromoPrice: line.hasPromoPrice ?? i.hasPromoPrice,
                      isPromoEligible: line.isPromoEligible ?? i.isPromoEligible,
                      discountPrice: line.discountPrice ?? i.discountPrice,
                    }
                  : i
              )
            : [...state.items, { ...line, hasPromoPrice: line.hasPromoPrice ?? false, isPromoEligible: line.isPromoEligible ?? true, discountPrice: line.discountPrice ?? null }]
          return { items }
        })
      },

      removeItem(productId) {
        set((state) => ({
          items: state.items.filter((i) => i.productId !== productId),
        }))
      },

      updateQuantity(productId, quantity) {
        if (quantity <= 0) {
          get().removeItem(productId)
          return
        }
        set((state) => ({
          items: state.items.map((i) =>
            i.productId === productId ? { ...i, quantity } : i
          ),
        }))
      },

      mergeItemDetails(productId, details) {
        set((state) => ({
          items: state.items.map((i) =>
            i.productId === productId ? { ...i, ...details } : i
          ),
        }))
      },

      applyGiftLines(params) {
        set((state) => {
          const nonGift = state.items.filter((i) => i.isGift !== true)
          const nextGifts: CartLine[] = params.gifts.map((g) => ({
            productId: g.giftProductId,
            quantity: Math.max(1, Math.floor(g.quantity)),
            price: 0,
            isGift: true,
            giftPromotionId: g.giftPromotionId,
            hasPromoPrice: true,
            isPromoEligible: false,
            discountPrice: null,
            title: undefined,
            photo: null,
            slug: null,
          }))

          const items = [...nonGift, ...nextGifts]

          if (items.length === state.items.length) {
            const same = items.every((it, idx) => {
              const prev = state.items[idx]
              return (
                prev?.productId === it.productId &&
                prev?.quantity === it.quantity &&
                (prev?.isGift ?? false) === (it.isGift ?? false) &&
                (prev?.giftPromotionId ?? null) === (it.giftPromotionId ?? null)
              )
            })
            if (same) return state
          }

          return { items }
        })
      },

      syncOwner(ownerId) {
        const nextOwnerKey = toOwnerKey(ownerId)
        const state = get()
        if (state.ownerConfirmed && state.ownerKey === nextOwnerKey) return
        const owner = { ownerKey: nextOwnerKey, ownerConfirmed: true, pendingAccountCart: null }
        if (state.pendingAccountCart?.ownerKey === nextOwnerKey) {
          set({ ...owner, items: mergeCart(state.pendingAccountCart, state.items) })
        } else if (state.ownerKey === nextOwnerKey || (!state.ownerConfirmed && !state.pendingAccountCart)) {
          set(owner)
        } else {
          set({ ...owner, items: [], isDrawerOpen: false })
        }
      },

      openDrawer: () => set({ isDrawerOpen: true }),
      closeDrawer: () => set({ isDrawerOpen: false }),
      toggleDrawer: () => set((s) => ({ isDrawerOpen: !s.isDrawerOpen })),
      clearCart: () => set({ items: [], pendingAccountCart: null }),
    }),
    {
      name: 'innerhealth-cart',
      storage: cartStorage,
      merge: restoreCart,
      /** Persist only productId and quantity to reduce localStorage size. */
      partialize: (state) => {
        // On reload, keep new additions under the same account lock as the restored lines.
        const lines = state.pendingAccountCart ? mergeCart(state.pendingAccountCart, state.items) : state.items
        const items = lines.filter(i => !i.isGift).map(({ productId, quantity }) => ({ productId, quantity }))
        const result: SavedCart = { ownerKey: state.pendingAccountCart?.ownerKey ?? state.ownerKey, items }
        if (!state.ownerConfirmed && !state.pendingAccountCart && items.length) result.awaitingSession = true
        return result
      },
    }
  )
)

// Selector for item count (for components that need to re-render on change)
export function useCartItemCount(): number {
  return useCartStore((state) =>
    state.items.reduce((sum, i) => sum + i.quantity, 0)
  )
}
