'use client'

import { useEffect, useRef } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { useCartStore } from '@/store/cart-store'
import { logAnalyticsEvent } from '@/lib/analytics/analytics-client'
import { resolveClientSiteBrandFromWindow } from '@/lib/brand/client-site-brand'
import { cn } from '@/lib/utils'

function recordDrawerAction(cartAction: 'CART_DRAWER_OPEN' | 'CART_DRAWER_CLOSE' | 'CART_DRAWER_CHECKOUT') {
  logAnalyticsEvent({
    type: 'CLICK', path: window.location.pathname,
    meta: { kind: 'cart_drawer', cartAction },
  })
}

export function CartDrawer() {
  const { items, isDrawerOpen, closeDrawer, removeItem, mergeItemDetails } = useCartStore()
  const asideRef = useRef<HTMLElement>(null)
  const openTracked = useRef(false)

  useEffect(() => {
    if (openTracked.current === isDrawerOpen) return
    openTracked.current = isDrawerOpen
    recordDrawerAction(isDrawerOpen ? 'CART_DRAWER_OPEN' : 'CART_DRAWER_CLOSE')
  }, [isDrawerOpen])

  function goToCheckout() {
    // Each opening has exactly one outcome, including navigation before the next render.
    if (openTracked.current) {
      openTracked.current = false
      recordDrawerAction('CART_DRAWER_CHECKOUT')
    }
    closeDrawer()
  }

  useEffect(() => {
    const panel = asideRef.current
    if (!isDrawerOpen || !panel) return
    const opener = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panel.querySelector('button')?.focus({ preventScroll: true })

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeDrawer()
        return
      }
      if (event.key !== 'Tab') return
      const controls = panel.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')
      const first = controls[0]
      const last = controls[controls.length - 1]
      const active = document.activeElement
      if (!panel.contains(active) || active === (event.shiftKey ? first : last)) {
        event.preventDefault()
        const next = event.shiftKey ? last : first
        next?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.body.style.overflow = previousOverflow
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
  }, [isDrawerOpen, closeDrawer])

  /** Enrich slim items (rehydrated from localStorage) with product details. */
  useEffect(() => {
    const giftIds = new Set(items.filter((i) => i.isGift === true).map((i) => i.productId))
    const slimIds = items.filter((i) => i.title == null).map((i) => i.productId)
    if (slimIds.length === 0) return
    const controller = new AbortController()
    const brandId = resolveClientSiteBrandFromWindow()
    const brandQuery = `&brand=${encodeURIComponent(brandId)}`
    fetch(`/api/products/cart-items?ids=${slimIds.join(',')}${brandQuery}`, { signal: controller.signal })
      .then((res) => res.json())
      .then((products: Array<{ id: string; title: string; price: number; priceOld: number | null; photo: string | null; slug: string | null; isPromoEligible: boolean | null; discountPrice: number | null }>) => {
        products.forEach((p) => {
          const isGift = giftIds.has(p.id)
          if (isGift) {
            mergeItemDetails(p.id, {
              title: p.title,
              photo: p.photo ?? null,
              slug: p.slug ?? null,
            })
            return
          }
          const hasPromoPrice = p.priceOld != null && p.priceOld > p.price
          mergeItemDetails(p.id, {
            title: p.title,
            price: p.price,
            photo: p.photo ?? null,
            slug: p.slug ?? null,
            hasPromoPrice,
            isPromoEligible: p.isPromoEligible ?? true,
            discountPrice: p.discountPrice ?? null,
          })
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [items, mergeItemDetails])

  const total = items.reduce((sum, i) => sum + (i.price ?? 0) * i.quantity, 0)

  return (
    <>
      {/* И подложка, и панель выше cookies (50) и уведомления VPN (60). */}
      <div
        role="presentation"
        aria-hidden={!isDrawerOpen}
        className={cn(
          'fixed inset-0 z-[70] bg-black/30 transition-opacity duration-300 ease-out',
          isDrawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        )}
        onClick={closeDrawer}
      />
      {/* Panel: при закрытии aria-hidden и inert — не получает фокус с клавиатуры */}
      <aside
        ref={asideRef}
        role="dialog"
        inert={!isDrawerOpen}
        aria-modal={isDrawerOpen}
        aria-hidden={!isDrawerOpen}
        aria-label="Корзина"
        className={cn(
          // На мобильных (< 640px): полноэкранная панель
          'fixed inset-y-0 right-0 z-[71] h-dvh max-h-dvh pt-[env(safe-area-inset-top)] w-full max-w-none bg-white shadow-xl flex flex-col overflow-x-hidden',
          // На десктопе 640px+: 35% ширины экрана (диапазон 30–40%)
          'sm:w-[35vw] sm:max-w-[40vw]',
          'transition-transform duration-300 ease-out',
          isDrawerOpen ? 'translate-x-0' : 'translate-x-full pointer-events-none'
        )}
      >
        <div className="flex items-center justify-between px-3 py-2 sm:px-4 sm:py-3 border-b border-gray-200">
          <h2 className="text-lg font-semibold text-text">Корзина</h2>
          <button
            type="button"
            onClick={closeDrawer}
            data-analytics-click="manual"
            className="p-2 rounded-full hover:bg-gray-100 text-gray-600 min-h-[44px] min-w-[44px] flex items-center justify-center"
            aria-label="Закрыть"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-3 sm:p-4 max-w-full">
          {items.length === 0 ? (
            <p className="text-gray-500 text-center py-8">Корзина пуста</p>
          ) : (
            <ul className="space-y-4 max-w-full">
              {items.map((line) => (
                <li key={line.productId} className="flex gap-3 border-b border-gray-100 pb-4 w-full overflow-hidden">
                  <div className="relative w-16 aspect-[3/4] rounded-lg shrink-0 overflow-hidden border border-gray-100 bg-transparent">
                    {line.photo ? (
                      <Image
                        src={line.photo.startsWith('/') ? line.photo : `/${line.photo.replace(/^\//, '')}`}
                        alt={line.title ?? ''}
                        fill
                        className="object-cover object-center"
                      />
                    ) : (
                      <span className="text-action-blue/40 text-2xl m-auto">?</span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <Link
                      href={line.slug ? `/product/${line.slug}` : `/product/id/${line.productId}`}
                      onClick={closeDrawer}
                      className="font-medium text-text hover:text-action-blue line-clamp-2"
                    >
                      {line.title ?? 'Загрузка...'}
                    </Link>
                    {line.isGift === true ? (
                      <span className="mt-1 inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                        Подарок
                      </span>
                    ) : null}
                    <div className="mt-1 flex items-center justify-between">
                      <span className="text-sm text-gray-600">
                        {line.price != null
                          ? `${line.price.toLocaleString('ru-RU')} ₽ × ${line.quantity}`
                          : `— × ${line.quantity}`}
                      </span>
                      {line.isGift === true ? null : (
                        <button
                          type="button"
                          onClick={() => removeItem(line.productId)}
                          className="text-gray-400 hover:text-destructive text-sm"
                        >
                          Удалить
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        {items.length > 0 && (
          <div className="px-3 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4 sm:pt-4 border-t border-gray-200 space-y-3">
            <div className="flex justify-between text-lg font-semibold text-text">
              <span>Итого:</span>
              <span>{total.toLocaleString('ru-RU')} ₽</span>
            </div>
            <Link
              href="/cart"
              onClick={goToCheckout}
              data-analytics-click="manual"
              className="flex w-full py-3 px-4 rounded-full bg-action-blue text-gray-800 text-center font-medium hover:bg-action-blue/90 transition-colors min-h-[40px] sm:min-h-[44px] items-center justify-center"
            >
              Оформить заказ
            </Link>
          </div>
        )}
      </aside>
    </>
  )
}
