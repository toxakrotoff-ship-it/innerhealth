'use client'

import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { useCartStore, type CartLine } from '@/store/cart-store'
import { useMounted } from '@/hooks/use-mounted'
import {
  type CdekCityOption,
  type CdekTariffSummary,
  type CdekPvzOption,
  type DeliveryMethod,
} from '@/components/site/delivery-section'
import { OzonDelivery, type OzonDeliverySelection } from '@/components/site/ozon-delivery'
import { CdekWidget } from '@/components/site/cdek-widget'
import { CdekManualDelivery } from '@/components/site/cdek-manual-delivery'
import { savePendingPaymentRedirect } from '@/lib/payment-redirect-recovery'
import { warmupCdekWidget } from '@/lib/cdek-widget-preload'
import { buildCdekWidgetItemsSignature } from '@/lib/cdek-widget-items'
import { SavedAddressSelector } from '@/components/site/saved-address-selector'
import { Heading2 } from '@/components/ui/responsive-text'
import { ScalableSpacing } from '@/components/ui/scalable-spacing'
import {
  mapUserAddressToShipping,
  type UserAddressForCheckout,
} from '@/lib/mappers/user-address-to-shipping'
import { applyPhoneMask, validatePhoneRu } from '@/lib/phone-mask'
import { validateEmail } from '@/lib/validations/contact'
import { watchPurchaseAttribution, purchaseHeaders } from '@/lib/analytics/purchase-client'
import { currentVisit } from '@/lib/analytics/visit'
import { logAnalyticsEvent } from '@/lib/analytics/analytics-client'
import { logCartDebug } from '@/lib/cart-debug-log'
import { bindCartActivitySession, flushCartActivity } from '@/lib/cart-activity-client'
import { cn } from '@/lib/utils'
import type { BrandId } from '@/lib/brand/brand'
import { usePromoStore } from '@/store/promo-store'
import { pushMetrikaEcommerceEvent } from '@/lib/analytics/metrika-ecommerce'
import { reachMetrikaGoal } from '@/lib/analytics/metrika'
import {
  startCheckoutSession,
  patchCheckoutContact,
  patchCheckoutCart,
  patchCheckoutDelivery,
  patchCheckoutPromo,
} from '@/lib/checkout-tracking-client'

type CheckoutDeliveryMethod = DeliveryMethod | 'ozon_pvz'

const CHECKOUT_CONTACT_SYNC_DEBOUNCE_MS = 800
const CHECKOUT_CART_SYNC_DEBOUNCE_MS = 800

interface PromoResult {
  valid: boolean
  id?: string
  code?: string
  discountType?: string
  discountValue?: number
  error?: string
}

/**
 * Скидка по промокоду применяется только к сумме eligible-товаров без акционной цены.
 * Товары с hasPromoPrice и с isPromoEligible=false в скидку не входят.
 * У eligible-товаров с discountPrice при скидке подставляется discountPrice за единицу.
 */
function applyPromoToSubtotal(subtotal: number, promo: PromoResult | null): number {
  if (!promo?.valid || !promo.discountValue) return subtotal
  if (promo.discountType === 'percentage') {
    return Math.max(0, subtotal * (1 - promo.discountValue / 100))
  }
  return Math.max(0, subtotal - promo.discountValue)
}

interface CartPageContentProps {
  isSprintTheme?: boolean
  brandId?: BrandId
  pickupAddress?: string
  canUseSavedAddresses?: boolean
}

function resolvePickupCity(pickupAddress?: string): string {
  const trimmed = pickupAddress?.trim()
  if (!trimmed) return 'Москва'
  const match = trimmed.match(/^(?:г\.\s*)?([^,]+)/i)
  const city = match?.[1]?.trim()
  return city && city.length > 0 ? city : 'Москва'
}

function buildDoorAddressString(address: {
  street: string
  house: string
  apartment: string
  entrance: string
  floor: string
  intercom: string
}): string {
  return [
    address.street.trim(),
    address.house.trim(),
    address.apartment.trim(),
    address.entrance.trim(),
    address.floor.trim(),
    address.intercom.trim(),
  ]
    .filter(Boolean)
    .join(', ')
}

function parseDoorAddressFromWidget(formattedAddress: string): {
  street: string
  house: string
  apartment: string
} {
  const normalized = formattedAddress
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)

  let street = ''
  let house = ''
  let apartment = ''

  for (let index = normalized.length - 1; index >= 0; index -= 1) {
    const part = normalized[index]
    const houseMatch = part.match(/^(?:д\.?|дом)?\s*([0-9]+[0-9A-Za-zА-Яа-я/-]*)$/i)
    if (!houseMatch?.[1]) continue

    house = houseMatch[1].trim()
    street = normalized[index - 1]?.trim() ?? ''
    const apartmentMatch = normalized.slice(index + 1).join(', ').match(/(?:кв\.?|квартира|офис|оф\.)\s*([A-Za-zА-Яа-я0-9-/]+)/i)
    apartment = apartmentMatch?.[1]?.trim() ?? ''
    break
  }

  if (!street) {
    const streetCandidates = normalized.filter((part) => !/(?:^|\s)(?:д\.?|дом)?\s*[0-9]+[0-9A-Za-zА-Яа-я/-]*$/i.test(part))
    street = streetCandidates[streetCandidates.length - 1] ?? normalized.join(', ')
  }

  return { street, house, apartment }
}

const CDEK_INPUT_MODE_STORAGE_KEY = 'ih_cdek_input_mode'
/** Через сколько мс без готовности карты предложить ручной ввод. */
const CDEK_MAP_SLOW_MS = 12_000

export function CartPageContent({
  isSprintTheme = false,
  brandId,
  pickupAddress,
  canUseSavedAddresses = false,
}: CartPageContentProps) {
  const mounted = useMounted()
  const items = useCartStore((s) => s.items)
  const itemsSignature = useMemo(() => buildCdekWidgetItemsSignature(items), [items])
  const removeItem = useCartStore((s) => s.removeItem)
  const updateQuantity = useCartStore((s) => s.updateQuantity)
  const mergeItemDetails = useCartStore((s) => s.mergeItemDetails)
  const setHasPromoCode = usePromoStore((s) => s.setHasPromoCode)

  // Служебный id checkout-tracking сессии для текущей вкладки — не бизнес-данные,
  // поэтому не в zustand-сторе. Ref, т.к. используется только внутри fire-and-forget
  // обработчиков и не должен вызывать перерендер.
  const checkoutSessionIdRef = useRef<string | null>(null)
  const [trackingReady, setTrackingReady] = useState(false)
  const checkoutSessionStartedRef = useRef(false)
  const pageMountedTrackedRef = useRef(false)
  const metrikaClientId = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (brandId !== 'sprint-power') return watchPurchaseAttribution(id => { metrikaClientId.current = id })
  }, [brandId])
  const checkoutContactSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const checkoutCartSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    warmupCdekWidget({ brandId, items })
    if (pageMountedTrackedRef.current) return
    pageMountedTrackedRef.current = true
    bindCartActivitySession(null, brandId)
    logCartDebug({
      scope: 'cart',
      event: 'page_mounted',
      data: {
        brandId: brandId ?? null,
        itemsCount: items.length,
        canUseSavedAddresses,
        deliveryMethod: 'pickup',
        viewportWidth: window.innerWidth,
        isMobile: window.innerWidth < 768,
        online: navigator.onLine,
      },
    })
  }, [brandId, canUseSavedAddresses, itemsSignature, items.length])

  // Открываем checkout-tracking сессию при первом непустом состоянии корзины —
  // трекинг не должен блокировать/задерживать основной UX оформления.
  useEffect(() => {
    if (checkoutSessionStartedRef.current) return
    const lines = items.filter(i => !i.isGift)
    if (!lines.length) return
    checkoutSessionStartedRef.current = true
    void startCheckoutSession(brandId).then((sessionId) => {
      checkoutSessionIdRef.current = sessionId
      bindCartActivitySession(sessionId, brandId)
      setTrackingReady(Boolean(sessionId))
    })
    logAnalyticsEvent({
      type: 'CHECKOUT_START', path: '/cart',
      meta: { productIds: lines.map(i => i.productId) },
    })
    if (brandId !== 'sprint-power') {
      reachMetrikaGoal('begin_checkout', { itemCount: lines.length })
      pushMetrikaEcommerceEvent({
        event: 'begin_checkout',
        ecommerce: {
          currency: 'RUB',
          value: lines.every(i => i.price != null)
            ? lines.reduce((sum, line) => sum + (line.price ?? 0) * line.quantity, 0) : undefined,
          items: lines.map(i => ({ item_id: i.productId, item_name: i.title, price: i.price, quantity: i.quantity })),
        },
      })
    }
  }, [brandId, items])

  function handleCdekWarmup() {
    warmupCdekWidget({ brandId, items })
  }

  /** Enrich slim items (rehydrated from localStorage) with product details. */
  useEffect(() => {
    const giftIds = new Set(items.filter((i) => i.isGift === true).map((i) => i.productId))
    const slimIds = items.filter((i) => i.title == null).map((i) => i.productId)
    if (slimIds.length === 0) return
    const controller = new AbortController()
    const brandQuery = brandId ? `&brand=${encodeURIComponent(brandId)}` : ''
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
  }, [items, mergeItemDetails, brandId])

  const [promoCode, setPromoCode] = useState('')
  const [promoResult, setPromoResult] = useState<PromoResult | null>(null)
  const [promoLoading, setPromoLoading] = useState(false)
  const [formData, setFormData] = useState({
    fullName: '',
    phone: '',
    email: '',
    address: '',
    city: '',
    zipCode: '',
    country: 'Россия',
  })
  const [submitting, setSubmitting] = useState(false)
  const [orderSuccess, setOrderSuccess] = useState(false)
  const [selectedCity, setSelectedCity] = useState<CdekCityOption | null>(null)
  const [pvzTariff, setPvzTariff] = useState<CdekTariffSummary | null>(null)
  const [doorTariff, setDoorTariff] = useState<CdekTariffSummary | null>(null)
  const [deliveryMethod, setDeliveryMethod] = useState<CheckoutDeliveryMethod>('pickup')
  const [ozonEnabled, setOzonEnabled] = useState(false)
  const [ozonQuote, setOzonQuote] = useState<{ context: string; selection: OzonDeliverySelection } | null>(null)
  const ozonQuoteContext = JSON.stringify([brandId, formData.phone, itemsSignature, promoResult?.valid ? promoResult.id : null])
  const ozonSelection = ozonQuote?.context === ozonQuoteContext && Date.parse(ozonQuote.selection.expiresAt) > Date.now()
    ? ozonQuote.selection
    : null
  const handleOzonChange = useCallback((selection: OzonDeliverySelection | null) => {
    setOzonQuote(selection ? { context: ozonQuoteContext, selection } : null)
    setDeliveryError(null)
  }, [ozonQuoteContext])
  const [hasWidgetTariffSelection, setHasWidgetTariffSelection] = useState(false)
  const [cdekInputMode, setCdekInputModeState] = useState<'map' | 'manual'>('map')
  const [cdekMapAutoFallback, setCdekMapAutoFallback] = useState(false)
  const [cdekWidgetStatus, setCdekWidgetStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [cdekWidgetSlow, setCdekWidgetSlow] = useState(false)
  const [selectedPvz, setSelectedPvz] = useState<CdekPvzOption | null>(null)
  const [doorAddress, setDoorAddress] = useState({
    street: '',
    house: '',
    apartment: '',
    entrance: '',
    floor: '',
    intercom: '',
  })
  const [comment] = useState('')
  const [deliveryError, setDeliveryError] = useState<string | null>(null)
  const [phoneError, setPhoneError] = useState<string | null>(null)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [isPrivacyAccepted, setIsPrivacyAccepted] = useState(false)
  const [savedAddresses, setSavedAddresses] = useState<UserAddressForCheckout[]>([])
  const [selectedSavedAddressId, setSelectedSavedAddressId] = useState<string | null>(null)
  const [usingSavedAddress, setUsingSavedAddress] = useState(false)
  const selectedSavedAddressIdRef = useRef<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setOzonEnabled(false)
    const brandQuery = brandId ? `?brand=${encodeURIComponent(brandId)}` : ''
    fetch(`/api/ozon-delivery/status${brandQuery}`, { cache: 'no-store', signal: controller.signal })
      .then(async (response) => response.ok ? response.json() : null)
      .then((payload) => { if (!controller.signal.aborted) setOzonEnabled(payload?.enabled === true) })
      .catch(() => {})
    return () => controller.abort()
  }, [brandId])

  const selectedSavedAddress = selectedSavedAddressId
    ? savedAddresses.find((address) => address.id === selectedSavedAddressId) ?? null
    : null
  const isCdekDeliverySelected = deliveryMethod === 'cdek_pvz' || deliveryMethod === 'cdek_door'

  useEffect(() => {
    if (usingSavedAddress) return
    setPvzTariff(null)
    setDoorTariff(null)
  }, [selectedSavedAddressId, usingSavedAddress])

  useEffect(() => {
    selectedSavedAddressIdRef.current = selectedSavedAddressId
  }, [selectedSavedAddressId])

  const loadSavedAddresses = useCallback(async () => {
    if (!canUseSavedAddresses) {
      setSavedAddresses([])
      setSelectedSavedAddressId(null)
      setUsingSavedAddress(false)
      return
    }
    try {
      const response = await fetch('/api/account/addresses', {
        credentials: 'include',
        cache: 'no-store',
      })
      if (!response.ok) {
        setSavedAddresses([])
        setSelectedSavedAddressId(null)
        setUsingSavedAddress(false)
        return
      }

      const payload = (await response.json()) as
        | UserAddressForCheckout[]
        | { addresses?: UserAddressForCheckout[] }
      const addresses = Array.isArray(payload) ? payload : payload.addresses ?? []
      setSavedAddresses(addresses)

      if (addresses.length === 0) {
        setSelectedSavedAddressId(null)
        setUsingSavedAddress(false)
        return
      }

      const previousSelectedAddressId = selectedSavedAddressIdRef.current
      const hasPreviousSelection = previousSelectedAddressId
        ? addresses.some((address) => address.id === previousSelectedAddressId)
        : false

      setSelectedSavedAddressId(hasPreviousSelection ? previousSelectedAddressId : addresses[0].id)
    } catch {
      setSavedAddresses([])
      setSelectedSavedAddressId(null)
      setUsingSavedAddress(false)
    }
  }, [canUseSavedAddresses])

  useEffect(() => {
    void loadSavedAddresses()
  }, [loadSavedAddresses])

  useEffect(() => {
    const handleWindowFocus = () => {
      void loadSavedAddresses()
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      void loadSavedAddresses()
    }

    window.addEventListener('focus', handleWindowFocus)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('focus', handleWindowFocus)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadSavedAddresses])

  const price = (i: { price?: number }) => i.price ?? 0
  const subtotalPromoPrice = items
    .filter((i) => i.hasPromoPrice)
    .reduce((sum, i) => sum + price(i) * i.quantity, 0)
  const eligibleWithFixedPrice = items.filter(
    (i) => !i.hasPromoPrice && i.isPromoEligible !== false && i.discountPrice != null
  )
  const eligibleForPercent = items.filter(
    (i) => !i.hasPromoPrice && i.isPromoEligible !== false && (i.discountPrice == null || i.discountPrice === undefined)
  )
  const ineligible = items.filter((i) => !i.hasPromoPrice && i.isPromoEligible === false)
  const subtotalEligibleFixed = eligibleWithFixedPrice.reduce(
    (sum, i) => sum + (i.discountPrice ?? price(i)) * i.quantity,
    0
  )
  const subtotalEligiblePercent = eligibleForPercent.reduce(
    (sum, i) => sum + price(i) * i.quantity,
    0
  )
  const subtotalIneligible = ineligible.reduce((sum, i) => sum + price(i) * i.quantity, 0)
  // Промокод применяется только к сумме товаров. Доставка не дисконтируется.
  const totalAfterPromo = applyPromoToSubtotal(subtotalEligiblePercent, promoResult)
  const subtotal = subtotalPromoPrice + subtotalEligibleFixed + subtotalEligiblePercent + subtotalIneligible
  const total = subtotalPromoPrice + subtotalEligibleFixed + totalAfterPromo + subtotalIneligible
  const discount = subtotal - total
  const deliverySum =
    deliveryMethod === 'cdek_pvz'
      ? pvzTariff?.deliverySum ?? 0
      : deliveryMethod === 'cdek_door'
        ? doorTariff?.deliverySum ?? 0
        : deliveryMethod === 'ozon_pvz'
          ? ozonSelection?.deliverySum ?? 0
          : 0
  // Итого к оплате = (сумма товаров со скидкой) + доставка; доставка всегда без скидки
  const totalWithDelivery = total + deliverySum
  // Zero is a valid quote. Only an unresolved rate is null in the checkout snapshot.
  const trackedRate = deliveryMethod === 'pickup' ? 0 : deliveryMethod === 'ozon_pvz'
    ? ozonSelection?.deliverySum : deliveryMethod === 'cdek_pvz' ? pvzTariff?.deliverySum : doorTariff?.deliverySum

  const missingOzonQuote = deliveryMethod === 'ozon_pvz' && (!ozonEnabled || !ozonSelection)
  const submitDisabled = submitting || !isPrivacyAccepted || missingOzonQuote

  function recordBlockedSubmit() {
    if (submitting || !submitDisabled) return
    const blocked = (reason: string) => logCartDebug({
      scope: 'cart', event: 'checkout_submit_blocked', data: { deliveryMethod, reason },
    })
    if (!isPrivacyAccepted) blocked('privacy_not_accepted')
    if (missingOzonQuote) blocked('missing_ozon_quote')
  }

  const contactReady = Boolean(formData.fullName.trim()) && validatePhoneRu(formData.phone).valid && validateEmail(formData.email).valid
  const deliveryReady = deliveryMethod === 'pickup' || (deliveryMethod === 'ozon_pvz'
    ? !missingOzonQuote
    : deliveryMethod === 'cdek_pvz'
      ? Boolean(selectedPvz?.code && pvzTariff?.tariffCode)
      : Boolean(doorTariff?.tariffCode && doorAddress.street.trim() && doorAddress.house.trim()))

  useEffect(() => {
    if (!items.length || submitting || orderSuccess) return
    // Backgrounding is a snapshot, not abandonment. A session can resume and pay.
    const snapshot = () => {
      logCartDebug({
        scope: 'cart', event: 'checkout_form_hidden',
        data: { deliveryMethod, accepted: isPrivacyAccepted, contactReady, deliveryReady },
      })
      void flushCartActivity()
    }
    const onVisibility = () => { if (document.visibilityState === 'hidden') snapshot() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', snapshot)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', snapshot)
    }
  }, [items.length, submitting, orderSuccess, deliveryMethod, isPrivacyAccepted, contactReady, deliveryReady])

  // Синхронизация снимка корзины (debounce) — только последнее состояние, не история.
  useEffect(() => {
    if (!trackingReady || !items.length) return
    if (checkoutCartSyncTimerRef.current) clearTimeout(checkoutCartSyncTimerRef.current)
    checkoutCartSyncTimerRef.current = setTimeout(() => {
      const sessionId = checkoutSessionIdRef.current
      if (!sessionId) return
      patchCheckoutCart(sessionId, brandId, {
        items: items
          .filter((i) => i.isGift !== true)
          .map((i) => ({
            productId: i.productId,
            title: i.title,
            quantity: i.quantity,
            price: i.price ?? 0,
          })),
        cartTotal: totalWithDelivery,
        deliveryMethod,
        deliverySum: trackedRate ?? null,
        promoCode: promoResult?.valid ? promoResult.code : undefined,
      })
    }, CHECKOUT_CART_SYNC_DEBOUNCE_MS)
    return () => {
      if (checkoutCartSyncTimerRef.current) clearTimeout(checkoutCartSyncTimerRef.current)
    }
  }, [trackingReady, brandId, items, itemsSignature, deliveryMethod, trackedRate, totalWithDelivery, promoResult])
  const selectedDeliveryTariff = deliveryMethod === 'cdek_pvz' ? pvzTariff : doorTariff
  const rawCityCode = selectedCity?.code ?? (selectedCity as { city_code?: number } | null)?.city_code
  const cityCode =
    typeof rawCityCode === 'number' && Number.isFinite(rawCityCode) && rawCityCode > 0
      ? rawCityCode
      : null

  const applySavedAddress = useCallback(
    (addressId: string) => {
      const selectedAddress = savedAddresses.find((address) => address.id === addressId)
      if (!selectedAddress) return

      const mapped = mapUserAddressToShipping(selectedAddress)
      setSelectedCity(mapped.selectedCity)
      setDeliveryMethod(mapped.deliveryMethod)
      setSelectedPvz(mapped.selectedPvz)
      setDoorAddress(mapped.doorAddress)
      setFormData((prev) => ({
        ...prev,
        address: mapped.formPatch.address,
        city: mapped.formPatch.city,
        zipCode: mapped.formPatch.zipCode,
      }))
    },
    [savedAddresses]
  )

  function handlePickupModeSelect() {
    logCartDebug({
      scope: 'cart',
      event: 'delivery_mode_changed',
      data: { deliveryMethod: 'pickup' },
    })
    setDeliveryMethod('pickup')
    setHasWidgetTariffSelection(false)
    if (checkoutSessionIdRef.current) {
      patchCheckoutDelivery(checkoutSessionIdRef.current, brandId, { deliveryMethod: 'pickup' })
    }
  }

  useEffect(() => {
    try {
      if (window.localStorage.getItem(CDEK_INPUT_MODE_STORAGE_KEY) === 'manual') {
        setCdekInputModeState('manual')
      }
    } catch {
      /* localStorage недоступен — остаёмся на карте */
    }
  }, [])

  function setCdekInputMode(mode: 'map' | 'manual') {
    setCdekInputModeState(mode)
    setCdekMapAutoFallback(false)
    setCdekWidgetSlow(false)
    if (mode === 'map') setCdekWidgetStatus('loading')
    try {
      window.localStorage.setItem(CDEK_INPUT_MODE_STORAGE_KEY, mode)
    } catch {
      /* ignore */
    }
    logCartDebug({ scope: 'cart', event: 'cdek_input_mode_changed', data: { mode } })
  }

  function handleCdekWidgetStatus(status: 'loading' | 'ready' | 'error') {
    logCartDebug({ scope: 'cart', event: 'cdek_widget_status', data: { widgetStatus: status } })
    setCdekWidgetStatus(status)
    if (status === 'error') {
      setCdekInputModeState('manual')
      setCdekMapAutoFallback(true)
      logCartDebug({ scope: 'cart', event: 'manual_mode_auto_fallback', level: 'warn' })
    }
  }

  useEffect(() => {
    if (cdekInputMode !== 'map' || cdekWidgetStatus !== 'loading' || !isCdekDeliverySelected) {
      setCdekWidgetSlow(false)
      return
    }
    const timer = setTimeout(() => {
      logCartDebug({ scope: 'cart', event: 'cdek_map_slow' })
      setCdekWidgetSlow(true)
    }, CDEK_MAP_SLOW_MS)
    return () => clearTimeout(timer)
  }, [cdekInputMode, cdekWidgetStatus, isCdekDeliverySelected])

  function handleCdekModeSelect() {
    setDeliveryMethod((prev) => {
      const next = prev === 'pickup' || prev === 'ozon_pvz' ? 'cdek_pvz' : prev
      logCartDebug({
        scope: 'cart',
        event: 'delivery_mode_changed',
        data: { deliveryMethod: next, previous: prev },
      })
      if (next !== prev && checkoutSessionIdRef.current) {
        patchCheckoutDelivery(checkoutSessionIdRef.current, brandId, { deliveryMethod: next })
      }
      return next
    })
  }

  const resolveCdekCityCodeByName = useCallback(
    async (cityName: string): Promise<number | null> => {
      const query = cityName.trim()
      if (!query) return null
      const brandQuery = brandId ? `&brand=${encodeURIComponent(brandId)}` : ''
      try {
        const response = await fetch(`/api/cdek/cities?q=${encodeURIComponent(query)}&size=1${brandQuery}`)
        if (!response.ok) {
          logCartDebug({
            scope: 'cart',
            event: 'resolve_city_failed',
            level: 'warn',
            data: { cityName: query, status: response.status },
          })
          return null
        }
        const data = (await response.json().catch(() => null)) as
          | { cities?: Array<{ code?: number; city?: string; region?: string; country?: string }> }
          | null
        const code = data?.cities?.[0]?.code
        if (typeof code !== 'number' || !Number.isFinite(code) || code <= 0) {
          logCartDebug({
            scope: 'cart',
            event: 'resolve_city_empty',
            level: 'warn',
            data: { cityName: query },
          })
          return null
        }
        logCartDebug({
          scope: 'cart',
          event: 'resolve_city_success',
          data: { cityName: query, cityCode: code },
        })
        setSelectedCity((prev) => ({
          code,
          city: data?.cities?.[0]?.city ?? prev?.city ?? query,
          region: data?.cities?.[0]?.region ?? prev?.region,
          country: data?.cities?.[0]?.country ?? prev?.country,
        }))
        return code
      } catch (error) {
        logCartDebug({
          scope: 'cart',
          event: 'resolve_city_error',
          level: 'error',
          error,
          data: { cityName: query },
        })
        return null
      }
    },
    [brandId]
  )

  useEffect(() => {
    if (!usingSavedAddress || !selectedSavedAddressId) return
    applySavedAddress(selectedSavedAddressId)
  }, [usingSavedAddress, selectedSavedAddressId, applySavedAddress])

  // Для сохранённого адреса (ПВЗ или «до двери») тариф считаем напрямую через калькулятор,
  // без повторного запуска виджета СДЭК (виджет для usingSavedAddress не рендерится).
  useEffect(() => {
    if (!usingSavedAddress) return
    if (!selectedSavedAddress) return
    const deliveryMethodForSavedAddress = selectedSavedAddress.deliveryMethod
    if (deliveryMethodForSavedAddress !== 'cdek_door' && deliveryMethodForSavedAddress !== 'cdek_pvz') return
    if (!selectedSavedAddress.cdekCityCode) return

    const controller = new AbortController()

    async function run() {
      setDeliveryError(null)
      try {
        const brandQuery = brandId ? `?brand=${encodeURIComponent(brandId)}` : ''
        const response = await fetch(`/api/cdek/calculator${brandQuery}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            deliveryKind: deliveryMethodForSavedAddress === 'cdek_pvz' ? 'pvz' : 'address',
            items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
            toLocation: { cityCode: selectedSavedAddress!.cdekCityCode },
          }),
          signal: controller.signal,
        })
        const json = (await response.json().catch(() => null)) as
          | { tariffs?: CdekTariffSummary[]; error?: string }
          | null
        const errorMessage =
          deliveryMethodForSavedAddress === 'cdek_pvz'
            ? 'Ошибка расчёта СДЭК ПВЗ'
            : 'Ошибка расчёта СДЭК до двери'
        if (!response.ok) throw new Error(json?.error ?? errorMessage)

        // Виджет СДЭК в корзине жёстко ограничен одним тарифом на метод доставки
        // (/api/cdek-widget/config: office=[136], door=[137]) — покупатель никогда не видит
        // и не может выбрать никакой другой тариф там. Для сохранённого адреса калькулятор
        // возвращает полный список доступных тарифов (включая экспресс/супер-экспресс), и
        // fallback на "первый из списка" мог подставить совсем другой, более дорогой тариф,
        // если 136/137 отсутствовал в конкретном ответе — расхождение с ценой в виджете.
        // Разрешаем только тот же самый тариф, что и виджет, без подмены на другой.
        const tariffs = Array.isArray(json?.tariffs) ? json.tariffs : []
        const requiredTariffCode = deliveryMethodForSavedAddress === 'cdek_pvz' ? 136 : 137
        const matchedTariff = tariffs.find((t) => t.tariffCode === requiredTariffCode) ?? null
        if (!matchedTariff) {
          throw new Error(
            deliveryMethodForSavedAddress === 'cdek_pvz'
              ? 'Тариф СДЭК ПВЗ недоступен для этого адреса'
              : 'Тариф СДЭК до двери недоступен для этого адреса'
          )
        }
        if (deliveryMethodForSavedAddress === 'cdek_pvz') {
          setPvzTariff(matchedTariff)
        } else {
          setDoorTariff(matchedTariff)
        }
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return
        const fallbackMessage =
          deliveryMethodForSavedAddress === 'cdek_pvz'
            ? 'Ошибка расчёта СДЭК ПВЗ'
            : 'Ошибка расчёта СДЭК до двери'
        logCartDebug({ scope: 'cart', event: 'saved_tariff_failed' })
        setDeliveryError(e instanceof Error ? e.message : fallbackMessage)
        if (deliveryMethodForSavedAddress === 'cdek_pvz') {
          setPvzTariff(null)
        } else {
          setDoorTariff(null)
        }
      }
    }

    void run()
    return () => controller.abort()
  }, [usingSavedAddress, selectedSavedAddress, items, brandId])

  useEffect(() => {
    const keepPvzSelection = cityCode != null && deliveryMethod === 'cdek_pvz'
    if (!keepPvzSelection) {
      setSelectedPvz(null)
    }
  }, [cityCode, deliveryMethod])

  const handleApplyPromo = async () => {
    const code = promoCode.trim()
    if (!code) return
    logCartDebug({ scope: 'cart', event: 'promo_apply_started' })
    setPromoLoading(true)
    setPromoResult(null)
    try {
      const res = await fetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      const data = await res.json()
      setPromoResult(data)
      logCartDebug({ scope: 'cart', event: 'promo_apply_result', data: { success: Boolean(data?.valid) } })
      setHasPromoCode(Boolean(data?.valid))
      if (data?.valid && checkoutSessionIdRef.current) {
        patchCheckoutPromo(checkoutSessionIdRef.current, brandId, code)
      }
    } catch {
      logCartDebug({ scope: 'cart', event: 'promo_apply_result', data: { success: false } })
      setPromoResult({ valid: false, error: 'Ошибка запроса' })
      setHasPromoCode(false)
    } finally {
      setPromoLoading(false)
    }
  }

  /** Debounce ~800мс: поле подтверждено (blur), но не шлём PATCH на каждое нажатие клавиши. */
  function scheduleContactSync() {
    if (checkoutContactSyncTimerRef.current) clearTimeout(checkoutContactSyncTimerRef.current)
    checkoutContactSyncTimerRef.current = setTimeout(() => {
      if (!checkoutSessionIdRef.current) return
      const fullName = formData.fullName.trim()
      const phone = formData.phone.trim()
      const email = formData.email.trim()
      const contact: { fullName?: string; phone?: string; email?: string } = {}
      if (fullName) contact.fullName = fullName
      if (phone && validatePhoneRu(phone).valid) contact.phone = phone
      if (email && validateEmail(email).valid) contact.email = email
      if (Object.keys(contact).length === 0) return
      patchCheckoutContact(checkoutSessionIdRef.current, brandId, contact)
    }, CHECKOUT_CONTACT_SYNC_DEBOUNCE_MS)
  }

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    if (!isPrivacyAccepted) {
      logCartDebug({ scope: 'cart', event: 'checkout_validation_failed', data: { reason: 'privacy_not_accepted' } })
      return
    }
    const fullName = formData.fullName.trim()
    const phoneCheck = validatePhoneRu(formData.phone)
    const emailCheck = validateEmail(formData.email)
    setPhoneError(
      phoneCheck.valid ? null : ('message' in phoneCheck ? phoneCheck.message : null)
    )
    setEmailError(
      emailCheck.valid ? null : ('message' in emailCheck ? emailCheck.message : null)
    )
    if (!fullName || !phoneCheck.valid || !emailCheck.valid) {
      logCartDebug({
        scope: 'cart', event: 'checkout_validation_failed',
        data: { deliveryMethod, reason: !fullName ? 'missing_contact' : !phoneCheck.valid ? 'invalid_phone' : 'invalid_email' },
      })
      return
    }
    let effectiveCityCode = cityCode
    if (effectiveCityCode == null && (deliveryMethod === 'cdek_pvz' || deliveryMethod === 'cdek_door')) {
      effectiveCityCode = await resolveCdekCityCodeByName(selectedCity?.city ?? formData.city)
    }
    if ((deliveryMethod === 'cdek_pvz' || deliveryMethod === 'cdek_door') && effectiveCityCode == null) {
      logCartDebug({
        scope: 'cart',
        event: 'checkout_validation_failed',
        level: 'warn',
        data: {
          reason: 'missing_city_code',
          deliveryMethod,
        },
      })
      setDeliveryError(
        deliveryMethod === 'cdek_door'
          ? 'Не удалось определить город по выбранному адресу. Попробуйте отметить на карте точку ближе к центру города или выбрать доставку в пункт выдачи СДЭК.'
          : 'Не указан код города СДЭК'
      )
      return
    }
    if (deliveryMethod === 'cdek_pvz' && (!selectedPvz?.code || !pvzTariff?.tariffCode)) {
      logCartDebug({
        scope: 'cart',
        event: 'checkout_validation_failed',
        level: 'warn',
        data: {
          reason: 'missing_pvz_or_tariff',
          deliveryMethod,
          pvzCode: selectedPvz?.code ?? null,
          tariffCode: pvzTariff?.tariffCode ?? null,
        },
      })
      setDeliveryError('Выберите пункт выдачи СДЭК и дождитесь расчёта тарифа')
      return
    }
    if (deliveryMethod === 'cdek_door' && !doorTariff?.tariffCode) {
      logCartDebug({
        scope: 'cart',
        event: 'checkout_validation_failed',
        level: 'warn',
        data: {
          reason: 'missing_door_tariff',
          deliveryMethod,
          tariffCode: doorTariff?.tariffCode ?? null,
        },
      })
      setDeliveryError('Не удалось определить тариф СДЭК до двери')
      return
    }
    if (deliveryMethod === 'cdek_door' && (!doorAddress.street.trim() || !doorAddress.house.trim())) {
      logCartDebug({
        scope: 'cart',
        event: 'checkout_validation_failed',
        level: 'warn',
        data: {
          reason: 'missing_door_address',
          deliveryMethod,
        },
      })
      setDeliveryError('Укажите улицу и дом для доставки СДЭК')
      return
    }
    if (deliveryMethod === 'ozon_pvz' && (!ozonEnabled || !ozonSelection || Date.parse(ozonSelection.expiresAt) <= Date.now())) {
      logCartDebug({
        scope: 'cart', event: 'checkout_submit_blocked',
        data: { deliveryMethod, reason: ozonSelection ? 'ozon_quote_expired' : 'missing_ozon_quote' },
      })
      setDeliveryError('Выберите пункт выдачи Ozon и рассчитайте стоимость доставки')
      return
    }
    setDeliveryError(null)
    logCartDebug({
      scope: 'cart',
      event: 'checkout_submit_start',
      data: {
        deliveryMethod,
        totalWithDelivery,
        deliverySum,
        cityCode: effectiveCityCode,
        pvzCode: selectedPvz?.code ?? null,
        pvzTariffCode: pvzTariff?.tariffCode ?? null,
        doorTariffCode: doorTariff?.tariffCode ?? null,
        usingSavedAddress,
        itemsCount: items.length,
      },
    })
    void flushCartActivity()
    const city = deliveryMethod === 'pickup'
      ? formData.city.trim() || resolvePickupCity(pickupAddress)
      : deliveryMethod === 'ozon_pvz'
        ? 'Россия'
        : selectedCity?.city ?? formData.city
    let address: string
    if (deliveryMethod === 'ozon_pvz' && ozonSelection) {
      address = ozonSelection.point.address
    } else if (deliveryMethod === 'cdek_pvz' && selectedPvz) {
      address = selectedPvz.full_address || selectedPvz.address || selectedPvz.name || 'ПВЗ СДЭК'
      if (selectedPvz.code) address = `СДЭК ПВЗ ${selectedPvz.code}: ${address}`
    } else if (deliveryMethod === 'cdek_door') {
      const structuredAddress = buildDoorAddressString(doorAddress)
      address = structuredAddress || formData.address
      if (!address.trim()) address = formData.address
    } else {
      address = pickupAddress?.trim() || 'Самовывоз'
    }
    if (comment.trim()) address = `${address}\nКомментарий: ${comment.trim()}`
    setSubmitting(true)
    try {
      const visit = currentVisit()
      const orderEndpoint = brandId
        ? `/api/orders?brand=${encodeURIComponent(brandId)}`
        : '/api/orders'
      const res = await fetch(orderEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(visit ? { 'x-store-visit': visit.id } : {}),
          ...(brandId !== 'sprint-power' ? purchaseHeaders(metrikaClientId.current) : {}),
        },
        body: JSON.stringify({
          items: items
            .filter((i) => i.isGift !== true)
            .map((i) => ({ productId: i.productId, quantity: i.quantity, price: i.price ?? 0 })),
          total: totalWithDelivery,
          deliverySum: deliverySum > 0 ? deliverySum : undefined,
          promoCodeId: promoResult?.valid ? promoResult.id : null,
          checkoutSessionId: checkoutSessionIdRef.current ?? undefined,
          shipping: {
            ...formData,
            fullName,
            city: city || formData.city,
            address: address || formData.address,
            deliveryMethod,
            ...(deliveryMethod === 'ozon_pvz' && ozonSelection
              ? { ozonDeliveryPointId: ozonSelection.point.id, ozonQuoteToken: ozonSelection.quoteToken }
              : {}),
            ...(deliveryMethod === 'cdek_pvz' || deliveryMethod === 'cdek_door'
              ? {
                  cdekCityCode: effectiveCityCode ?? undefined,
                  cdekCityUuid: selectedCity?.city_uuid ?? undefined,
                  cdekTariffCode:
                    deliveryMethod === 'cdek_pvz'
                      ? pvzTariff?.tariffCode
                      : doorTariff?.tariffCode,
                  ...(deliveryMethod === 'cdek_pvz' ? { cdekPvzCode: selectedPvz?.code } : {}),
                  ...(deliveryMethod === 'cdek_door'
                    ? {
                        doorAddress: {
                          street: doorAddress.street || undefined,
                          house: doorAddress.house || undefined,
                          apartment: doorAddress.apartment || undefined,
                          entrance: doorAddress.entrance || undefined,
                          floor: doorAddress.floor || undefined,
                          intercom: doorAddress.intercom || undefined,
                        },
                      }
                    : {}),
                }
              : {}),
          },
        }),
      })
      if (!res.ok) {
        const err = await res.json()
        logCartDebug({
          scope: 'cart',
          event: 'checkout_submit_failed',
          level: 'error',
          data: {
            status: res.status,
            error: err.error ?? null,
            deliveryMethod,
          },
        })
        throw new Error(err.error || 'Ошибка оформления')
      }
      const data = await res.json()
      logCartDebug({
        scope: 'cart',
        event: 'checkout_submit_success',
        data: {
          orderId: data.id ?? null,
          hasConfirmationUrl: Boolean(data.confirmationUrl),
          deliveryMethod,
        },
      })
      if (data.confirmationUrl) {
        if (brandId === 'inner') {
          savePendingPaymentRedirect(data.id, brandId, data.confirmationUrl)
        }
        try {
          const nonGiftItems = items
            .filter((i) => i.isGift !== true)
            .map((i) => ({
              productId: i.productId,
              title: i.title ?? '',
              price: i.price ?? 0,
              quantity: i.quantity,
            }))
          window.localStorage.setItem(
            'ih_pending_yookassa_payment',
            JSON.stringify({
              orderId: data.id,
              paymentId: data.paymentId,
              receipt: data.receipt,
              value: totalWithDelivery,
              deliveryMethod,
              items: nonGiftItems,
              createdAt: new Date().toISOString(),
            })
          )
        } catch {
          // ignore
        }
        useCartStore.getState().clearCart()
        window.location.href = data.confirmationUrl
        return
      }
      setOrderSuccess(true)
      useCartStore.getState().clearCart()
      if (brandId !== 'sprint-power') {
        reachMetrikaGoal('order_created', { totalWithDelivery, deliveryMethod })
      }
      logAnalyticsEvent({
        type: 'ORDER_CREATED',
        path: '/cart',
        meta: {
          orderId: data.id,
          totalWithDelivery,
          deliveryMethod,
          paymentFlow: 'without_yookassa',
        },
      })
    } catch (err) {
      logCartDebug({
        scope: 'cart',
        event: 'checkout_submit_error',
        level: 'error',
        error: err,
      })
      alert(err instanceof Error ? err.message : 'Ошибка оформления заказа')
    } finally {
      setSubmitting(false)
    }
  }

  if (!mounted) {
    return (
      <div className="animate-pulse space-y-4">
        <div className={cn('h-32 rounded-xl', isSprintTheme ? 'bg-slate-800' : 'bg-gray-200')} />
        <div className={cn('h-32 rounded-xl', isSprintTheme ? 'bg-slate-800' : 'bg-gray-200')} />
      </div>
    )
  }

  const hasNonGiftItems = items.some((i) => i.isGift !== true)

  if (!hasNonGiftItems && !orderSuccess) {
    return (
      <div className={cn('rounded-2xl border p-8 text-center xl:p-10 2xl:p-12 3xl:p-16 4xl:p-20 5xl:p-24 6xl:p-32', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
        <p className={cn('mb-4', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>Корзина пуста</p>
        <Link
          href="/catalog"
          className={cn(
            'inline-flex min-h-[44px] items-center justify-center rounded-full px-6 py-3 font-medium',
            isSprintTheme ? 'bg-[#7AA2FF] text-slate-950 hover:bg-[#9AB8FF]' : 'bg-action-blue text-gray-800 hover:bg-action-blue/90'
          )}
        >
          Перейти в каталог
        </Link>
      </div>
    )
  }

  if (orderSuccess) {
    return (
      <div className={cn('rounded-2xl border p-8 text-center xl:p-10 2xl:p-12 3xl:p-16 4xl:p-20 5xl:p-24 6xl:p-32', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
        <p className={cn('mb-2 text-lg font-medium', isSprintTheme ? 'text-slate-100' : 'text-text')}>Заказ успешно оформлен</p>
        <p className={cn('mb-4', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>Мы свяжемся с вами для подтверждения.</p>
        <Link
          href="/catalog"
          className={cn(
            'inline-flex min-h-[44px] items-center justify-center rounded-full px-6 py-3 font-medium',
            isSprintTheme ? 'bg-[#7AA2FF] text-slate-950 hover:bg-[#9AB8FF]' : 'bg-action-blue text-gray-800 hover:bg-action-blue/90'
          )}
        >
          Вернуться в каталог
        </Link>
      </div>
    )
  }

  return (
    <form
      onSubmit={handleSubmitOrder} noValidate className="space-y-8"
      onKeyDownCapture={(e) => {
        if (e.key === 'Enter' && !e.repeat && e.target instanceof HTMLInputElement &&
          ['cart-full-name', 'cart-phone', 'cart-email'].includes(e.target.id)) recordBlockedSubmit()
      }}
    >
      {/* Список товаров на всю ширину */}
      <div className="space-y-4 xl:space-y-6 2xl:space-y-8 3xl:space-y-10 4xl:space-y-12 5xl:space-y-14 6xl:space-y-16">
        {items.map((line) => {
          const lineTotalOriginal = (line.price ?? 0) * line.quantity
          const isEligibleForPercent =
            !line.hasPromoPrice &&
            line.isPromoEligible !== false &&
            (line.discountPrice == null || line.discountPrice === undefined)
          const lineTotalAfterPromo =
            promoResult?.valid &&
            subtotalEligiblePercent > 0 &&
            isEligibleForPercent
              ? lineTotalOriginal * (totalAfterPromo / subtotalEligiblePercent)
              : lineTotalOriginal
          const isGift = line.isGift === true
          return (
            <CartLineRow
              key={line.productId}
              line={line}
              lineTotalAfterPromo={lineTotalAfterPromo}
              isGift={isGift}
              isSprintTheme={isSprintTheme}
              onRemove={() => {
                if (isGift) return
                logCartDebug({ scope: 'cart', event: 'cart_item_removed', data: { productId: line.productId, quantity: line.quantity } })
                removeItem(line.productId)
              }}
              onQuantityChange={(q) => {
                if (isGift) return
                logCartDebug({ scope: 'cart', event: 'cart_quantity_changed', data: { productId: line.productId, previousQuantity: line.quantity, quantity: q } })
                updateQuantity(line.productId, q)
              }}
            />
          )
        })}
      </div>

      <ScalableSpacing size="lg" />

      {/* Промокод на всю ширину */}
      <div className={cn('rounded-2xl border p-6 xl:p-8 2xl:p-10 3xl:p-12 4xl:p-16 5xl:p-20 6xl:p-24', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
        <Heading2 className={cn('mb-4 xl:mb-6 2xl:mb-8 3xl:mb-10 4xl:mb-12 5xl:mb-16 6xl:mb-20', isSprintTheme && 'text-slate-100')}>
          Промокод
        </Heading2>
        <div className="flex gap-2 xl:gap-3 2xl:gap-4 3xl:gap-5 4xl:gap-6 5xl:gap-8 6xl:gap-10 flex-wrap">
          <input
            type="text"
            value={promoCode}
            onChange={(e) => setPromoCode(e.target.value)}
            placeholder="Введите код"
            className={cn(
              'form-input min-h-[44px] min-w-[200px] flex-1 rounded-lg text-base',
              isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
            )}
          />
          <button
            type="button"
            onClick={handleApplyPromo}
            disabled={promoLoading}
            className={cn(
              'min-h-[44px] rounded-lg px-5 py-2 font-medium disabled:opacity-50',
              isSprintTheme ? 'bg-[#7AA2FF] text-slate-950 hover:bg-[#9AB8FF]' : 'bg-action-blue text-gray-800 hover:bg-action-blue/90'
            )}
          >
            {promoLoading ? '...' : 'Применить'}
          </button>
        </div>
        {promoResult && (
          <p className={`mt-2 xl:mt-3 2xl:mt-4 3xl:mt-5 4xl:mt-6 5xl:mt-8 6xl:mt-10 text-sm ${promoResult.valid ? 'text-green-600' : 'text-red-600'}`}>
            {promoResult.valid ? 'Скидка применена' : promoResult.error}
          </p>
        )}
      </div>

      <ScalableSpacing size="lg" />

      {/* Остальная форма: доставка, контакты, итого */}
      <div className="space-y-6 xl:space-y-8 2xl:space-y-10 3xl:space-y-12 4xl:space-y-14 5xl:space-y-16 6xl:space-y-20">
        {savedAddresses.length > 0 ? (
          <SavedAddressSelector
            addresses={savedAddresses}
            selectedAddressId={selectedSavedAddressId}
            usingSavedAddress={usingSavedAddress}
            isSprintTheme={isSprintTheme}
            onSelectAddress={(addressId) => {
              logCartDebug({ scope: 'cart', event: 'saved_address_selected' })
              setSelectedSavedAddressId(addressId)
              if (usingSavedAddress) applySavedAddress(addressId)
            }}
            onUseSavedAddress={() => {
              if (!selectedSavedAddressId) return
              logCartDebug({ scope: 'cart', event: 'saved_address_used' })
              applySavedAddress(selectedSavedAddressId)
              setUsingSavedAddress(true)
            }}
            onUseAnotherAddress={() => {
              logCartDebug({ scope: 'cart', event: 'saved_address_cleared' })
              setUsingSavedAddress(false)
            }}
          />
        ) : null}

        {usingSavedAddress ? (
          <div className={cn('rounded-2xl border p-6 xl:p-8 2xl:p-10 3xl:p-12 4xl:p-16 5xl:p-20 6xl:p-24', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
            <Heading2 className={cn('mb-2 xl:mb-3 2xl:mb-4 3xl:mb-5 4xl:mb-6 5xl:mb-8 6xl:mb-10', isSprintTheme && 'text-slate-100')}>
              Доставка
            </Heading2>
            <p className={cn('text-sm', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
              Используется сохранённый адрес. Чтобы заполнить поля вручную, выберите
              {' '}«Использовать другой адрес».
            </p>
          </div>
        ) : null}

        {!usingSavedAddress ? (
          <div className={cn('rounded-2xl border p-6 xl:p-8 2xl:p-10 3xl:p-12 4xl:p-16 5xl:p-20 6xl:p-24', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
            <Heading2 className={cn('mb-4 xl:mb-6 2xl:mb-8 3xl:mb-10 4xl:mb-12 5xl:mb-16 6xl:mb-20', isSprintTheme && 'text-slate-100')}>
              Способ получения
            </Heading2>
            <div className="space-y-3">
              <label className={cn('flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border p-3', isSprintTheme ? 'border-slate-600 hover:bg-slate-800/60' : 'border-gray-200 hover:bg-gray-50')}>
                <input
                  type="radio"
                  name="checkout-delivery-kind"
                  checked={deliveryMethod === 'pickup'}
                  onChange={handlePickupModeSelect}
                  className="h-4 w-4"
                />
                <span className="min-w-0">
                  <span className={cn('block text-sm font-medium', isSprintTheme ? 'text-slate-100' : 'text-gray-900')}>
                    Самовывоз
                  </span>
                  {pickupAddress?.trim() ? (
                    <span className={cn('mt-1 block text-xs', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
                      {pickupAddress.trim()}
                    </span>
                  ) : null}
                </span>
              </label>
              <label
                className={cn('flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border p-3', isSprintTheme ? 'border-slate-600 hover:bg-slate-800/60' : 'border-gray-200 hover:bg-gray-50')}
                onMouseEnter={handleCdekWarmup}
                onFocus={handleCdekWarmup}
              >
                <input
                  type="radio"
                  name="checkout-delivery-kind"
                  checked={isCdekDeliverySelected}
                  onChange={handleCdekModeSelect}
                  className="h-4 w-4"
                />
                <span className={cn('text-sm font-medium', isSprintTheme ? 'text-slate-100' : 'text-gray-900')}>
                  Доставка (СДЭК)
                </span>
              </label>
              {ozonEnabled ? (
                <label className={cn('flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border p-3', isSprintTheme ? 'border-slate-600 hover:bg-slate-800/60' : 'border-gray-200 hover:bg-gray-50')}>
                  <input type="radio" name="checkout-delivery-kind" checked={deliveryMethod === 'ozon_pvz'} className="h-4 w-4"
                    onChange={() => {
                      logCartDebug({ scope: 'cart', event: 'delivery_mode_changed', data: { deliveryMethod: 'ozon_pvz', previous: deliveryMethod } })
                      setDeliveryMethod('ozon_pvz')
                      setOzonQuote(null)
                      setDeliveryError(null)
                      if (checkoutSessionIdRef.current) patchCheckoutDelivery(checkoutSessionIdRef.current, brandId, { deliveryMethod: 'ozon_pvz' })
                    }} />
                  <span className={cn('text-sm font-medium', isSprintTheme ? 'text-slate-100' : 'text-gray-900')}>Доставка Ozon в пункт выдачи</span>
                </label>
              ) : null}
            </div>
          </div>
        ) : null}

        {!usingSavedAddress && ozonEnabled && deliveryMethod === 'ozon_pvz' ? (
          <OzonDelivery phone={formData.phone} autoQuoteAllowed={isPrivacyAccepted}
            city={selectedCity?.city || formData.city || undefined}
            items={items.filter((item) => item.isGift !== true).map(({ productId, quantity }) => ({ productId, quantity }))}
            brandId={brandId} promoCodeId={promoResult?.valid ? promoResult.id : undefined}
            isSprintTheme={isSprintTheme} onChange={handleOzonChange} />
        ) : null}

        {!usingSavedAddress && isCdekDeliverySelected ? (
          <div
            role="tablist"
            aria-label="Способ выбора доставки СДЭК"
            className={cn(
              'flex gap-1 rounded-xl border p-1',
              isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-gray-50'
            )}
          >
            {(
              [
                ['map', 'Выбрать на карте'],
                ['manual', 'Заполнить вручную'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={cdekInputMode === mode}
                onClick={() => setCdekInputMode(mode)}
                className={cn(
                  'min-h-[44px] flex-1 rounded-lg px-3 text-sm font-medium transition-colors',
                  cdekInputMode === mode
                    ? isSprintTheme
                      ? 'bg-slate-700 text-white'
                      : 'bg-white text-gray-900 shadow-sm'
                    : isSprintTheme
                      ? 'text-slate-300 hover:text-white'
                      : 'text-gray-600 hover:text-gray-900'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}

        {!usingSavedAddress && isCdekDeliverySelected && cdekInputMode === 'map' && cdekWidgetSlow ? (
          <p className={cn('text-sm', isSprintTheme ? 'text-amber-300' : 'text-amber-700')}>
            Карта грузится долго.{' '}
            <button type="button" className="underline" onClick={() => setCdekInputMode('manual')}>
              Заполнить вручную
            </button>
          </p>
        ) : null}

        {!usingSavedAddress && isCdekDeliverySelected && cdekInputMode === 'manual' ? (
          <div
            className={cn(
              'space-y-4 rounded-2xl border p-4 sm:p-6',
              isSprintTheme ? 'border-slate-700 bg-slate-900 text-slate-100' : 'border-gray-200 bg-white'
            )}
          >
            <div className="text-lg font-semibold">Доставка (СДЭК)</div>
            {cdekMapAutoFallback ? (
              <p className={cn('text-sm', isSprintTheme ? 'text-amber-300' : 'text-amber-700')}>
                Карта не загрузилась — заполните данные вручную.{' '}
                <button type="button" className="underline" onClick={() => setCdekInputMode('map')}>
                  Попробовать карту снова
                </button>
              </p>
            ) : null}
            <div className="flex gap-2">
              {(
                [
                  ['cdek_pvz', 'В пункт выдачи'],
                  ['cdek_door', 'До двери'],
                ] as const
              ).map(([method, label]) => (
                <button
                  key={method}
                  type="button"
                  aria-pressed={deliveryMethod === method}
                  onClick={() => {
                    logCartDebug({ scope: 'cart', event: 'delivery_mode_changed', data: { deliveryMethod: method, previous: deliveryMethod } })
                    setDeliveryMethod(method)
                  }}
                  className={cn(
                    'min-h-[44px] flex-1 rounded-lg border px-3 text-sm font-medium',
                    deliveryMethod === method
                      ? 'border-action-blue bg-action-blue/10 text-action-blue'
                      : isSprintTheme
                        ? 'border-slate-600 text-slate-300'
                        : 'border-gray-300 text-gray-700'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <CdekManualDelivery
              brandId={brandId}
              items={items}
              deliveryMethod={deliveryMethod === 'cdek_door' ? 'cdek_door' : 'cdek_pvz'}
              selectedCity={selectedCity}
              selectedPvz={selectedPvz}
              isSprintTheme={isSprintTheme}
              onCitySelect={(city) => {
                setSelectedCity(city)
                setSelectedPvz(null)
                setPvzTariff(null)
                setDoorTariff(null)
                setHasWidgetTariffSelection(false)
              }}
              onPvzChosen={({ city, pvz, tariff }) => {
                setHasWidgetTariffSelection(true)
                setDeliveryMethod('cdek_pvz')
                setSelectedCity(city)
                setPvzTariff(tariff)
                setSelectedPvz(pvz)
                const pvzAddress = pvz.full_address || pvz.address || pvz.name || ''
                setFormData((prev) => ({
                  ...prev,
                  city: city.city ?? prev.city,
                  address: `СДЭК ПВЗ ${pvz.code ?? ''}: ${pvzAddress}`.trim(),
                }))
                logCartDebug({
                  scope: 'cart',
                  event: 'manual_pvz_chosen',
                  data: { pvzCode: pvz.code ?? null, tariffCode: tariff.tariffCode },
                })
              }}
              onPvzClear={() => {
                logCartDebug({ scope: 'cart', event: 'manual_pvz_cleared', data: { pvzCode: selectedPvz?.code ?? null } })
                setSelectedPvz(null)
                setFormData((prev) => ({
                  ...prev,
                  address: prev.address.startsWith('СДЭК ПВЗ ') ? '' : prev.address,
                }))
              }}
              onDoorReady={({ city, tariff }) => {
                setHasWidgetTariffSelection(true)
                setDeliveryMethod('cdek_door')
                setSelectedCity(city)
                setDoorTariff(tariff)
                setFormData((prev) => ({ ...prev, city: city.city ?? prev.city }))
              }}
              onStreetChosen={({ street, house }) =>
                setDoorAddress((prev) => ({ ...prev, street, house: house ?? prev.house }))
              }
            />
          </div>
        ) : null}

        {!usingSavedAddress && isCdekDeliverySelected && cdekInputMode === 'map' ? (
          <CdekWidget
              onStatusChange={handleCdekWidgetStatus}
              key={[
                'cdek-widget',
                // When user changes the selected saved address, remount the widget to force recalculation.
                selectedSavedAddressId ?? 'none',
                selectedSavedAddress?.deliveryMethod ?? 'none',
                selectedSavedAddress?.cdekCityCode ?? '0',
                selectedSavedAddress?.cdekPvzCode ?? 'none',
                selectedSavedAddress?.addressLine ?? 'none',
              ].join(':')}
              brandId={brandId}
              items={items}
              bootstrapCityCode={selectedSavedAddress?.cdekCityCode ?? undefined}
              defaultLocation={selectedSavedAddress?.city ?? undefined}
              selected={
                selectedSavedAddress
                  ? selectedSavedAddress.deliveryMethod === 'cdek_pvz'
                    ? { office: selectedSavedAddress.cdekPvzCode }
                    : undefined
                  : undefined
              }
              onCalculate={({ office, door }) => {
                logCartDebug({
                  scope: 'cart',
                  event: 'cdek_widget_calculate',
                  data: {
                    hasWidgetTariffSelection,
                    officeCount: office.length,
                    doorCount: door.length,
                    officeTariffCodes: office.map((t) => t.tariffCode),
                    doorTariffCodes: door.map((t) => t.tariffCode),
                  },
                })
                // До выбора пользователем — можно подставить дефолт для отображения.
                // После `onChoose` выбранный тариф является источником истины и не должен затираться.
                if (hasWidgetTariffSelection) return
                const officeTariff = office.find((t) => t.tariffCode === 136) ?? office[0]
                const doorTariff = door.find((t) => t.tariffCode === 137) ?? door[0]
                setPvzTariff(officeTariff ?? null)
                setDoorTariff(doorTariff ?? null)
              }}
              onModeChange={(method) => {
                logCartDebug({
                  scope: 'cart',
                  event: 'cdek_widget_mode_change',
                  data: { deliveryMethod: method },
                })
                setDeliveryMethod(method)
              }}
              onChoose={({ deliveryMethod: method, tariff, cityCode: cdekCityCode, cityUuid, city: cdekCity, pvzCode, pvzAddress, doorAddress: doorAddr }) => {
                logCartDebug({
                  scope: 'cart',
                  event: 'cdek_widget_choose',
                  data: {
                    deliveryMethod: method,
                    tariffCode: tariff.tariffCode,
                    deliverySum: tariff.deliverySum,
                    cityCode: cdekCityCode ?? null,
                    cityUuid: cityUuid ?? null,
                    city: cdekCity ?? null,
                    pvzCode: pvzCode ?? null,
                    hasDoorAddress: Boolean(doorAddr),
                  },
                })
                setHasWidgetTariffSelection(true)
                setDeliveryMethod(method)
                if (
                  (typeof cdekCityCode === 'number' && Number.isFinite(cdekCityCode) && cdekCityCode > 0) ||
                  cdekCity ||
                  cityUuid
                ) {
                  setSelectedCity((prev) => ({
                    code: cdekCityCode ?? prev?.code ?? Number.NaN,
                    city: cdekCity ?? prev?.city,
                    region: prev?.region,
                    country: prev?.country,
                    city_uuid: cityUuid ?? prev?.city_uuid,
                  }))
                }
                  if (method === 'cdek_pvz') {
                    setPvzTariff(tariff)
                    setSelectedPvz(
                    pvzCode
                      ? {
                          code: pvzCode,
                          address: pvzAddress ?? undefined,
                          full_address: pvzAddress ?? undefined,
                        }
                      : null
                  )
                  if (pvzCode) {
                    const formattedPvzAddress = pvzAddress ?? ''
                    setFormData((prev) => ({
                      ...prev,
                      city: cdekCity ?? prev.city,
                      address: `СДЭК ПВЗ ${pvzCode}: ${formattedPvzAddress}`.trim(),
                    }))
                  }
                } else {
                  setDoorTariff(tariff)
                  if (doorAddr) {
                    const parsedAddress = parseDoorAddressFromWidget(doorAddr)
                    setDoorAddress((prev) => ({
                      ...prev,
                      street: parsedAddress.street || prev.street,
                      house: parsedAddress.house || prev.house,
                      apartment: parsedAddress.apartment || prev.apartment,
                    }))
                    setFormData((prev) => ({
                      ...prev,
                      city: cdekCity ?? prev.city,
                      address: doorAddr,
                    }))
                  }
                }
              }}
            />
        ) : null}

        {!usingSavedAddress && deliveryMethod === 'cdek_door' ? (
          <div
            className={cn(
              'rounded-2xl border p-6 xl:p-8 2xl:p-10 3xl:p-12 4xl:p-16 5xl:p-20 6xl:p-24',
              isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white'
            )}
          >
            <Heading2
              className={cn(
                'mb-4 xl:mb-6 2xl:mb-8 3xl:mb-10 4xl:mb-12 5xl:mb-16 6xl:mb-20',
                isSprintTheme && 'text-slate-100'
              )}
            >
              Адрес доставки
            </Heading2>
            <p className={cn('mb-4 text-sm', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
              {cdekInputMode === 'manual' ? 'Укажите улицу и дом и добавьте детали для курьера.' : 'Виджет СДЭК заполняет улицу и дом. Проверьте их и добавьте детали для курьера.'}
            </p>

            <div className="grid gap-3 xl:gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="cdek-door-street"
                  className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}
                >
                  Улица
                </label>
                <input
                  id="cdek-door-street"
                  type="text"
                  required
                  value={doorAddress.street}
                  onChange={(e) => setDoorAddress((prev) => ({ ...prev, street: e.target.value }))}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Улица"
                />
              </div>

              <div>
                <label
                  htmlFor="cdek-door-house"
                  className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}
                >
                  Дом / корпус
                </label>
                <input
                  id="cdek-door-house"
                  type="text"
                  required
                  value={doorAddress.house}
                  onChange={(e) => setDoorAddress((prev) => ({ ...prev, house: e.target.value }))}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Например: 10к2"
                />
              </div>

              <div>
                <label
                  htmlFor="cdek-door-apartment"
                  className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}
                >
                  Квартира / офис
                </label>
                <input
                  id="cdek-door-apartment"
                  type="text"
                  value={doorAddress.apartment}
                  onChange={(e) => setDoorAddress((prev) => ({ ...prev, apartment: e.target.value }))}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Необязательно"
                />
              </div>

              <div>
                <label
                  htmlFor="cdek-door-entrance"
                  className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}
                >
                  Подъезд
                </label>
                <input
                  id="cdek-door-entrance"
                  type="text"
                  value={doorAddress.entrance}
                  onChange={(e) => setDoorAddress((prev) => ({ ...prev, entrance: e.target.value }))}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Необязательно"
                />
              </div>

              <div>
                <label
                  htmlFor="cdek-door-floor"
                  className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}
                >
                  Этаж
                </label>
                <input
                  id="cdek-door-floor"
                  type="text"
                  value={doorAddress.floor}
                  onChange={(e) => setDoorAddress((prev) => ({ ...prev, floor: e.target.value }))}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Необязательно"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="cdek-door-intercom"
                  className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}
                >
                  Домофон
                </label>
                <input
                  id="cdek-door-intercom"
                  type="text"
                  value={doorAddress.intercom}
                  onChange={(e) => setDoorAddress((prev) => ({ ...prev, intercom: e.target.value }))}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Необязательно"
                />
              </div>
            </div>
          </div>
        ) : null}

          <div className={cn('rounded-2xl border p-6 xl:p-8 2xl:p-10 3xl:p-12 4xl:p-16 5xl:p-20 6xl:p-24', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
            <Heading2 className={cn('mb-4 xl:mb-6 2xl:mb-8 3xl:mb-10 4xl:mb-12 5xl:mb-16 6xl:mb-20', isSprintTheme && 'text-slate-100')}>
              Контактные данные
            </Heading2>
            <div className="space-y-3 xl:space-y-4 2xl:space-y-5 3xl:space-y-6 4xl:space-y-7 5xl:space-y-8 6xl:space-y-10">
              <div>
                <label htmlFor="cart-full-name" className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}>Имя</label>
                <input
                  id="cart-full-name"
                  type="text"
                  required
                  autoComplete="name"
                  value={formData.fullName}
                  onChange={(e) => {
                    setFormData((prev) => ({ ...prev, fullName: e.target.value }))
                  }}
                  onBlur={() => {
                    logCartDebug({ scope: 'cart', event: 'contact_field_completed', data: { field: 'fullName', valid: Boolean(formData.fullName.trim()) } })
                    scheduleContactSync()
                  }}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="Иванов Иван Иванович"
                />
              </div>
              <div>
                <label htmlFor="cart-phone" className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}>Телефон</label>
                <input
                  id="cart-phone"
                  type="tel"
                  required
                  autoComplete="tel"
                  value={formData.phone}
                  onChange={(e) => {
                    setFormData((prev) => ({ ...prev, phone: applyPhoneMask(e.target.value) }))
                    if (phoneError) setPhoneError(null)
                  }}
                  onBlur={() => {
                    const result = validatePhoneRu(formData.phone)
                    logCartDebug({ scope: 'cart', event: 'contact_field_completed', data: { field: 'phone', valid: result.valid } })
                    setPhoneError(
                      result.valid ? null : ('message' in result ? result.message : null)
                    )
                    scheduleContactSync()
                  }}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    phoneError ? 'border-red-500 focus:ring-red-500' : '',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="+7 (999) 999-99-99"
                  aria-invalid={!!phoneError}
                  aria-describedby={phoneError ? 'cart-phone-error' : undefined}
                />
                {phoneError && (
                  <p id="cart-phone-error" className="mt-1 text-sm text-red-600" role="alert">
                    {phoneError}
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="cart-email" className={cn('mb-1 block text-sm font-medium', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}>Email</label>
                <input
                  id="cart-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={formData.email}
                  onChange={(e) => {
                    setFormData((prev) => ({ ...prev, email: e.target.value }))
                    if (emailError) setEmailError(null)
                  }}
                  onBlur={() => {
                    const result = validateEmail(formData.email)
                    logCartDebug({ scope: 'cart', event: 'contact_field_completed', data: { field: 'email', valid: result.valid } })
                    setEmailError(
                      result.valid ? null : ('message' in result ? result.message : null)
                    )
                    scheduleContactSync()
                  }}
                  className={cn(
                    'form-input min-h-[44px] w-full rounded-lg text-base',
                    emailError ? 'border-red-500 focus:ring-red-500' : '',
                    isSprintTheme && 'border-slate-600 bg-slate-800 text-slate-100 placeholder:text-slate-400'
                  )}
                  placeholder="example@mail.ru"
                  aria-invalid={!!emailError}
                  aria-describedby={emailError ? 'cart-email-error' : undefined}
                />
                {emailError && (
                  <p id="cart-email-error" className="mt-1 text-sm text-red-600" role="alert">
                    {emailError}
                  </p>
                )}
              </div>
            </div>
          </div>

          <div className={cn('rounded-2xl border p-6 xl:p-8 2xl:p-10 3xl:p-12 4xl:p-16 5xl:p-20 6xl:p-24', isSprintTheme ? 'border-slate-700 bg-slate-900 text-slate-100' : 'border-gray-200 bg-white')}>
            <Heading2 className={cn('mb-4 xl:mb-6 2xl:mb-8 3xl:mb-10 4xl:mb-12 5xl:mb-16 6xl:mb-20', isSprintTheme && 'text-slate-100')}>
              Итого
            </Heading2>
            <dl className="space-y-2 xl:space-y-3 2xl:space-y-4 3xl:space-y-5 4xl:space-y-6 5xl:space-y-8 6xl:space-y-10 text-sm">
              <div className="flex justify-between">
                <span className={cn(isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
                  {discount > 0 ? 'Стоимость товаров (до скидки)' : 'Товары'}
                </span>
                <span>{subtotal.toLocaleString('ru-RU')} ₽</span>
              </div>
              {discount > 0 && (
                <>
                  <div className="flex justify-between text-green-600">
                    <span>Скидка по промокоду</span>
                    <span>-{discount.toLocaleString('ru-RU')} ₽</span>
                  </div>
                  <div className={cn('flex justify-between', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
                    <span>Стоимость товаров со скидкой</span>
                    <span>{total.toLocaleString('ru-RU')} ₽</span>
                  </div>
                </>
              )}
              {(deliveryMethod === 'cdek_pvz' || deliveryMethod === 'cdek_door') && (
                <>
                  <div className={cn('flex justify-between', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
                    <span>
                      Доставка СДЭК ({deliveryMethod === 'cdek_pvz' ? 'до ПВЗ' : 'до двери'})
                    </span>
                    <span>
                      {selectedDeliveryTariff?.deliverySum != null
                        ? `${selectedDeliveryTariff.deliverySum.toLocaleString('ru-RU')} ₽`
                        : `${deliverySum.toLocaleString('ru-RU')} ₽`}
                    </span>
                  </div>
                  {cityCode != null && !deliveryError && (
                    <p
                      className={cn(
                        'mt-0.5 text-xs xl:mt-1 2xl:mt-1.5 3xl:mt-2 4xl:mt-2.5 5xl:mt-3 6xl:mt-4',
                        isSprintTheme ? 'text-slate-400' : 'text-gray-500'
                      )}
                    >
                      Стоимость доставки не зависит от скидки по промокоду.
                    </p>
                  )}
                </>
              )}
              {deliveryMethod === 'ozon_pvz' ? (
                <div className={cn('flex justify-between', isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
                  <span>Доставка Ozon до ПВЗ</span>
                  <span>{ozonSelection ? `${deliverySum.toLocaleString('ru-RU')} ₽` : 'Требуется расчёт'}</span>
                </div>
              ) : null}
              <div className={cn('flex justify-between border-t pt-2 text-lg font-semibold', isSprintTheme ? 'border-slate-700' : 'border-gray-200')}>
                <span>К оплате</span>
                <span>{totalWithDelivery.toLocaleString('ru-RU')} ₽</span>
              </div>
            </dl>
          </div>

        {deliveryError ? (
          <p
            className={cn(
              'text-sm text-center',
              isSprintTheme ? 'text-red-300' : 'text-red-600'
            )}
            role="alert"
          >
            {deliveryError}
          </p>
        ) : null}

        <label className={cn('mb-3 flex items-center justify-center gap-2 text-sm xl:mb-4 xl:gap-3 2xl:mb-5 2xl:gap-4 3xl:mb-6 3xl:gap-5 4xl:mb-8 4xl:gap-6 5xl:mb-10 5xl:gap-8 6xl:mb-12 6xl:gap-10', isSprintTheme ? 'text-slate-200' : 'text-gray-700')}>
          <input
            type="checkbox"
            checked={isPrivacyAccepted}
            onChange={(e) => {
              logCartDebug({ scope: 'cart', event: 'privacy_changed', data: { accepted: e.target.checked } })
              setIsPrivacyAccepted(e.target.checked)
            }}
            required
            className={cn('h-4 w-4 shrink-0 rounded', isSprintTheme ? 'border-slate-500 bg-slate-800' : 'border-gray-300')}
          />
          <span>
            Ознакомлен(а) с{' '}
            <Link href="/privacy" className={cn('hover:underline', isSprintTheme ? 'text-[#7AA2FF]' : 'text-action-blue')}>
              политикой конфиденциальности
            </Link>
            .
          </span>
        </label>
        <button
          type="submit"
          disabled={submitDisabled}
          onPointerUp={(e) => { if (e.button === 0) recordBlockedSubmit() }}
          className={cn(
            'min-h-[44px] w-full rounded-full py-3 font-medium disabled:opacity-50',
            isSprintTheme ? 'bg-[#7AA2FF] text-slate-950 hover:bg-[#9AB8FF]' : 'bg-action-blue text-gray-800 hover:bg-action-blue/90'
          )}
        >
          {submitting ? 'Оформление...' : 'Оформить заказ'}
        </button>
      </div>
    </form>
  )
}

function CartLineRow({
  line,
  lineTotalAfterPromo,
  isGift = false,
  isSprintTheme = false,
  onRemove,
  onQuantityChange,
}: {
  line: CartLine
  /** Сумма по строке после скидки по промокоду (если применена). */
  lineTotalAfterPromo: number
  isGift?: boolean
  isSprintTheme?: boolean
  onRemove: () => void
  onQuantityChange: (q: number) => void
}) {
  const lineTotalOriginal = (line.price ?? 0) * line.quantity
  const hasDiscount = lineTotalAfterPromo < lineTotalOriginal && lineTotalOriginal > 0
  return (
    <div className={cn('flex gap-4 rounded-xl border p-4 xl:gap-6 xl:p-6 2xl:gap-8 2xl:p-8 3xl:gap-10 3xl:p-10 4xl:gap-12 4xl:p-12 5xl:gap-16 5xl:p-16 6xl:gap-20 6xl:p-20', isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-white')}>
      <div
        className={cn(
          'relative w-20 shrink-0 overflow-hidden rounded-lg aspect-[3/4] border',
          isSprintTheme ? 'border-slate-700 bg-transparent' : 'border-gray-100 bg-transparent'
        )}
      >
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
          className={cn('line-clamp-2 font-medium', isSprintTheme ? 'text-slate-100 hover:text-[#7AA2FF]' : 'text-text hover:text-action-blue')}
        >
          {line.title ?? 'Загрузка...'}
        </Link>
        {isGift ? (
          <span
            className={cn(
              'mt-1 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
              isSprintTheme ? 'bg-emerald-900/40 text-emerald-200' : 'bg-emerald-50 text-emerald-700'
            )}
          >
            Подарок
          </span>
        ) : null}
        <div className="mt-1 flex items-center gap-3">
          <span className={cn(isSprintTheme ? 'text-slate-300' : 'text-gray-600')}>
            {line.price != null
              ? `${line.price.toLocaleString('ru-RU')} ₽ × `
              : '— × '}
            {isGift ? (
              <span className="inline-block w-14 text-center text-base">{line.quantity}</span>
            ) : (
              <input
                type="number"
                min={1}
                value={line.quantity}
                onChange={(e) => onQuantityChange(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className={cn('inline-block w-14 rounded border px-1 py-0.5 text-center text-base', isSprintTheme ? 'border-slate-600 bg-slate-800 text-slate-100' : 'border-gray-300')}
              />
            )}
          </span>
          {!isGift ? (
            <button type="button" onClick={onRemove} className="text-sm text-red-600 hover:underline">
              Удалить
            </button>
          ) : null}
        </div>
      </div>
      <div className={cn('text-right font-medium', isSprintTheme ? 'text-slate-100' : 'text-text')}>
        {hasDiscount ? (
          <span className="flex flex-col items-end gap-0.5">
            <span className={cn('text-sm line-through', isSprintTheme ? 'text-slate-500' : 'text-gray-400')}>
              {lineTotalOriginal.toLocaleString('ru-RU')} ₽
            </span>
            <span className="text-green-600">
              {lineTotalAfterPromo.toLocaleString('ru-RU')} ₽
            </span>
          </span>
        ) : (
          <span>{lineTotalOriginal.toLocaleString('ru-RU')} ₽</span>
        )}
      </div>
    </div>
  )
}
