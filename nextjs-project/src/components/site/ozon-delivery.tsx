'use client'

import { deliveryReasons } from '@/lib/cart-activity'
import { trackCartActivity } from '@/lib/cart-activity-client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { BrandId } from '@/lib/brand/brand'
import { validatePhoneRu } from '@/lib/phone-mask'
import { cn } from '@/lib/utils'
import { createCheckoutPointSearch, DeliveryFailure, failureDetails } from '@/lib/ozon-pvz-client'
import { OzonPointsMap, type OzonMapPoint } from './ozon-points-map'
import { OzonSearchInput } from './ozon-search-input'

type OzonDeliveryPoint = OzonMapPoint

export interface OzonDeliverySelection {
  quoteToken: string
  deliverySum: number
  estimatedDeliveryDays: number
  expiresAt: string
  point: OzonDeliveryPoint
}

interface OzonDeliveryProps {
  autoQuoteAllowed?: boolean
  phone: string
  items: Array<{ productId: string; quantity: number }>
  brandId?: BrandId
  city?: string
  promoCodeId?: string
  isSprintTheme?: boolean
  onChange: (selection: OzonDeliverySelection | null) => void
}

function withBrand(path: string, brandId?: BrandId): string {
  return brandId ? `${path}${path.includes('?') ? '&' : '?'}brand=${encodeURIComponent(brandId)}` : path
}

export function OzonDelivery(props: OzonDeliveryProps) {
  return <ScopedOzonDelivery key={props.brandId ?? 'default'} {...props} />
}

function ScopedOzonDelivery({ autoQuoteAllowed = false, phone, items, brandId, city, promoCodeId, isSprintTheme = false, onChange }: OzonDeliveryProps) {
  const tabsId = useId()
  const [inputMode, setInputModeState] = useState<'map' | 'manual'>('map')
  const modeStorageKey = `ozon-delivery-input-mode:${brandId ?? 'default'}`
  useEffect(() => {
    try {
      if (localStorage.getItem(modeStorageKey) === 'manual') setInputModeState('manual')
    } catch { /* Storage is optional. */ }
  }, [modeStorageKey])
  function setInputMode(mode: 'map' | 'manual') {
    if (mode !== inputMode) {
      searchController.current?.abort()
      if (searchTimer.current) clearTimeout(searchTimer.current)
      setSearching(false)
      setPoints([])
      setCitySuggestions([])
      setHasMore(false)
      setSearched(false)
    }
    setInputModeState(mode)
    try { localStorage.setItem(modeStorageKey, mode) } catch { /* Storage is optional. */ }
  }
  const providedCity = city?.trim().slice(0, 100) ?? ''
  const [cityValue, setCityValue] = useState(providedCity)
  const [cityEdited, setCityEdited] = useState(false)
  const [citySuggestions, setCitySuggestions] = useState<string[]>([])
  const [detectingCity, setDetectingCity] = useState(false)
  const [query, setQuery] = useState('')
  const [points, setPoints] = useState<OzonDeliveryPoint[]>([])
  const [mapApiKey, setMapApiKey] = useState<string | undefined>()
  const [hasMore, setHasMore] = useState(false)
  const [searched, setSearched] = useState(false)
  const [searching, setSearching] = useState(false)
  const [point, setPoint] = useState<OzonDeliveryPoint | null>(null)
  const [selection, setSelection] = useState<OzonDeliverySelection | null>(null)
  const [calculating, setCalculating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const citySearch = useMemo(createCheckoutPointSearch, [])
  useEffect(() => citySearch.reset, [citySearch, cityValue])
  const autoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchController = useRef<AbortController | null>(null)
  const quoteController = useRef<AbortController | null>(null)
  const cityController = useRef<AbortController | null>(null)
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const context = JSON.stringify([brandId, cityValue, phone, promoCodeId, items.map(({ productId, quantity }) => [productId, quantity])])
  const contextRef = useRef(context)
  contextRef.current = context
  const searchContext = JSON.stringify([brandId, cityValue.trim(), query.trim(), cityEdited, inputMode])
  const searchContextRef = useRef(searchContext)
  searchContextRef.current = searchContext
  const cityStorageKey = `ozon-delivery-city:${brandId ?? 'default'}`

  const clearQuote = useCallback(() => {
    quoteController.current?.abort()
    setCalculating(false)
    setSelection(null)
    onChangeRef.current(null)
    setError(null)
  }, [])

  const clearPoints = useCallback(() => {
    searchController.current?.abort()
    if (searchTimer.current) clearTimeout(searchTimer.current)
    setSearching(false)
    setPoints([])
    setCitySuggestions([])
    setHasMore(false)
    setSearched(false)
    setPoint(null)
    clearQuote()
  }, [clearQuote])

  const selectCity = useCallback((name: string) => {
    cityController.current?.abort()
    setDetectingCity(false)
    clearPoints()
    setQuery('')
    setCityValue(name)
    setCityEdited(false)
  }, [clearPoints])

  useEffect(() => {
    const controller = new AbortController()
    cityController.current = controller
    let timeout: ReturnType<typeof setTimeout> | undefined
    const applyCity = (value: string) => {
      clearPoints()
      setQuery('')
      setCityValue(value)
      setCityEdited(false)
    }
    if (providedCity.length >= 2) {
      applyCity(providedCity)
      setDetectingCity(false)
    } else {
      let remembered = ''
      try { remembered = localStorage.getItem(cityStorageKey)?.trim().slice(0, 100) ?? '' } catch { /* Storage is optional. */ }
      if (remembered.length >= 2) {
        applyCity(remembered)
      } else {
        setDetectingCity(true)
        timeout = setTimeout(() => { controller.abort(); setDetectingCity(false) }, 8000)
        fetch(withBrand('/api/ozon-delivery/city', brandId), { cache: 'no-store', signal: controller.signal })
          .then(async response => response.ok ? response.json() : null)
          .then(payload => {
            if (controller.signal.aborted) return
            const detected = typeof payload?.city === 'string' ? payload.city.trim().slice(0, 100) : ''
            if (detected.length >= 2) applyCity(detected)
          })
          .catch(() => { /* Manual city selection stays available when geolocation is unavailable. */ })
          .finally(() => {
            if (timeout) clearTimeout(timeout)
            if (!controller.signal.aborted) setDetectingCity(false)
          })
      }
    }
    return () => { controller.abort(); if (timeout) clearTimeout(timeout) }
  }, [brandId, cityStorageKey, providedCity, clearPoints])

  useEffect(() => {
    quoteController.current?.abort()
    setSelection(null)
    setCalculating(false)
    setError(null)
    onChangeRef.current(null)
  }, [context])

  useEffect(() => () => {
    searchController.current?.abort()
    quoteController.current?.abort()
    cityController.current?.abort()
    if (searchTimer.current) clearTimeout(searchTimer.current)
  }, [])

  useEffect(() => {
    if (!selection) return
    const timer = setTimeout(() => {
      setSelection(null)
      onChangeRef.current(null)
      trackCartActivity({ scope: 'cart', action: 'ozon_quote_expired' })
      setError('Расчёт доставки устарел. Рассчитайте стоимость ещё раз.')
    }, Math.max(0, Date.parse(selection.expiresAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [selection])

  const searchPoints = useCallback(async () => {
    const requestedCity = cityValue.trim()
    if (requestedCity.length < 2) return
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchController.current?.abort()
    const controller = new AbortController()
    searchController.current = controller
    setSearching(true)
    setError(null)
    setSearched(false)
    setPoints([])
    setHasMore(false)
    const started = Date.now()
    const requestedContext = searchContext
    try {
      const payload = await citySearch.search({ city: requestedCity, query, brandId, suggestCities: cityEdited, view: inputMode === 'map' ? 'map' : 'list', signal: controller.signal })
      if (controller.signal.aborted || searchContextRef.current !== requestedContext) return
      setPoints(Array.isArray(payload.points) ? payload.points : [])
      setCitySuggestions(payload.cities ?? [])
      if (payload.points.length > 0) {
        try { localStorage.setItem(cityStorageKey, requestedCity) } catch { /* Storage is optional. */ }
      }
      setMapApiKey(typeof payload.mapApiKey === 'string' ? payload.mapApiKey : undefined)
      setHasMore(payload.hasMore === true)
      if (!payload.cities?.length || payload.points.length) {
        trackCartActivity({ scope: 'cart', action: 'ozon_points_loaded', data: { pointsCount: payload.points.length, durationMs: Date.now() - started, local: payload.local } })
      }
      setSearched(true)
    } catch (cause) {
      if (controller.signal.aborted || searchContextRef.current !== requestedContext) return
      trackCartActivity({ scope: 'cart', action: 'ozon_points_failed', data: { durationMs: Date.now() - started, ...failureDetails(cause) } })
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить пункты выдачи Ozon')
    } finally {
      if (!controller.signal.aborted && searchContextRef.current === requestedContext) setSearching(false)
    }
  }, [citySearch, brandId, cityValue, cityEdited, cityStorageKey, query, searchContext, inputMode])

  useEffect(() => {
    if (cityValue.trim().length < 2) return
    searchTimer.current = setTimeout(() => { void searchPoints() }, 300)
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); searchController.current?.abort() }
  }, [cityValue, searchPoints])

  async function calculate(trigger: 'manual' | 'auto' = 'manual') {
    if (autoTimer.current) clearTimeout(autoTimer.current)
    if (!point || !validatePhoneRu(phone).valid) return
    clearQuote()
    const controller = new AbortController()
    quoteController.current = controller
    const requestedContext = context
    const started = Date.now()
    const timeout = setTimeout(() => {
      if (controller.signal.aborted || contextRef.current !== requestedContext) return
      controller.abort()
      setCalculating(false)
      trackCartActivity({ scope: 'cart', action: 'ozon_quote_failed', data: { trigger, reason: 'timeout', durationMs: Date.now() - started } })
      setError('Не удалось рассчитать доставку Ozon')
    }, 35_000)
    controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
    trackCartActivity({ scope: 'cart', action: 'ozon_quote_start', data: { trigger } })
    setCalculating(true)
    try {
      const response = await fetch(withBrand('/api/ozon-delivery/quote', brandId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items, phone, deliveryPointId: point.id, promoCodeId }),
        signal: controller.signal,
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) {
        const code = response.headers.get('X-Delivery-Reason')
        throw new DeliveryFailure(payload?.error || 'Не удалось рассчитать доставку Ozon',
          code && Object.hasOwn(deliveryReasons, code) ? code : 'http', response.status)
      }
      if (controller.signal.aborted || contextRef.current !== requestedContext) return
      if (
        typeof payload?.quoteToken !== 'string' || !payload.quoteToken ||
        !Number.isFinite(payload.deliverySum) || payload.deliverySum < 0 ||
        !Number.isFinite(payload.estimatedDeliveryDays) || payload.estimatedDeliveryDays < 0 ||
        !Number.isFinite(Date.parse(payload.expiresAt)) || Date.parse(payload.expiresAt) <= Date.now() ||
        payload.point?.id !== point.id || typeof payload.point?.address !== 'string'
      ) throw new DeliveryFailure('Не удалось подтвердить стоимость доставки. Повторите расчёт.', 'invalid_response')
      trackCartActivity({ scope: 'cart', action: 'ozon_quote_ready', data: { trigger, durationMs: Date.now() - started } })
      setSelection(payload as OzonDeliverySelection)
      onChangeRef.current(payload as OzonDeliverySelection)
    } catch (cause) {
      if (controller.signal.aborted || contextRef.current !== requestedContext) return
      trackCartActivity({ scope: 'cart', action: 'ozon_quote_failed', data: { trigger, durationMs: Date.now() - started, ...failureDetails(cause) } })
      setError(cause instanceof Error ? cause.message : 'Не удалось рассчитать доставку Ozon')
    } finally {
      clearTimeout(timeout)
      if (!controller.signal.aborted && contextRef.current === requestedContext) setCalculating(false)
    }
  }

  const phoneValid = validatePhoneRu(phone).valid
  const autoCalculate = useRef<() => void>(() => {})
  autoCalculate.current = () => {
    if (!selection && !calculating) void calculate('auto')
  }
  useEffect(() => {
    if (!point || !phoneValid || !autoQuoteAllowed) return
    const timer = setTimeout(() => autoCalculate.current(), 600)
    autoTimer.current = timer
    return () => clearTimeout(timer)
  }, [point, phoneValid, autoQuoteAllowed, context])
  useEffect(() => {
    if (!point) return
    trackCartActivity({ scope: 'cart', action: 'ozon_pvz_chosen' })
  }, [point])
  useEffect(() => {
    if (point && !phoneValid) trackCartActivity({ scope: 'cart', action: 'ozon_phone_required' })
  }, [point, phoneValid])
  const mapPointCount = useMemo(() => points.filter(option => {
    const coordinates = option.coordinates
    return coordinates && Number.isFinite(coordinates.latitude) && Math.abs(coordinates.latitude) <= 90 &&
      Number.isFinite(coordinates.longitude) && Math.abs(coordinates.longitude) <= 180
  }).length, [points])
  const buttonClass = cn('min-h-[44px] rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50',
    isSprintTheme ? 'bg-[#7AA2FF] text-slate-950' : 'bg-action-blue text-gray-800')
  const mapPlaceholder = detectingCity ? 'Определяем город для карты…'
    : searching ? 'Загружаем пункты на карту…'
      : error ? 'Не удалось загрузить пункты на карту. Повторите поиск.'
        : citySuggestions.length > 0 ? 'Выберите город, чтобы показать карту пунктов выдачи.'
          : searched ? 'Пункты выдачи не найдены. Уточните город или адрес, чтобы показать карту.'
            : cityValue.trim().length < 2 ? 'Укажите город, чтобы показать карту пунктов выдачи.'
              : 'Карта появится после загрузки пунктов выбранного города.'

  return (
    <section aria-label="Доставка Ozon в пункт выдачи" className={cn('space-y-4 rounded-2xl border p-6',
      isSprintTheme ? 'border-slate-700 bg-slate-900 text-slate-100' : 'border-gray-200 bg-white')}>
      <h2 className="text-lg font-semibold">Доставка Ozon в пункт выдачи</h2>
      <div role="tablist" aria-label="Способ выбора доставки Ozon"
        className={cn('flex gap-1 rounded-xl border p-1',
          isSprintTheme ? 'border-slate-700 bg-slate-900' : 'border-gray-200 bg-gray-50')}>
        {([['map', 'Выбрать на карте'], ['manual', 'Заполнить вручную']] as const).map(([mode, label]) => (
          <button key={mode} id={`${tabsId}-${mode}-tab`} type="button" role="tab"
            aria-selected={inputMode === mode} aria-controls={`${tabsId}-${mode}-panel`}
            tabIndex={inputMode === mode ? 0 : -1} onClick={() => setInputMode(mode)}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const next = event.key === 'Home' ? 'map' : event.key === 'End' ? 'manual' : mode === 'map' ? 'manual' : 'map'
              setInputMode(next)
              document.getElementById(`${tabsId}-${next}-tab`)?.focus()
            }}
            className={cn('min-h-[44px] flex-1 rounded-lg px-3 text-sm font-medium transition-colors',
              inputMode === mode
                ? isSprintTheme ? 'bg-slate-700 text-white' : 'bg-white text-gray-900 shadow-sm'
                : isSprintTheme ? 'text-slate-300 hover:text-white' : 'text-gray-600 hover:text-gray-900')}>
            {label}
          </button>
        ))}
      </div>
      <div>
        <label htmlFor="ozon-city" className="mb-1 block text-sm font-medium">Город доставки Ozon</label>
        <OzonSearchInput id="ozon-city" value={cityValue} placeholder="Например: Москва или Санкт"
          isSprintTheme={isSprintTheme} suggestions={citySuggestions.map(name => ({ id: name, label: name }))}
          onSearch={() => void searchPoints()}
          onSelect={selectCity}
          onChange={value => {
            cityController.current?.abort()
            setDetectingCity(false)
            clearPoints()
            setQuery('')
            setCityValue(value)
            setCityEdited(true)
            try { localStorage.removeItem(cityStorageKey) } catch { /* Storage is optional. */ }
          }} />
        {detectingCity ? <p role="status" className="mt-1 text-sm">Определяем город…</p> : <p className="mt-1 text-sm">Начните вводить название и выберите город из подсказок.</p>}
      </div>
      <div>
        <label htmlFor="ozon-point-query" className="mb-1 block text-sm font-medium">Улица или адрес пункта выдачи</label>
        <div className="flex flex-wrap gap-2">
          <OzonSearchInput
            id="ozon-point-query"
            value={query}
            placeholder="Например: Тверская, 10"
            isSprintTheme={isSprintTheme}
            suggestions={query.trim().length >= 2 && !searching ? points.slice(0, 6).map(option => ({ id: String(option.id), label: option.address })) : []}
            onSearch={() => void searchPoints()}
            onSelect={id => {
              const option = points.find(candidate => String(candidate.id) === id)
              if (option && point?.id !== option.id) { clearQuote(); setPoint(option) }
            }}
            onChange={value => {
              clearPoints()
              setQuery(value)
            }}
          />
          <button type="button" className={buttonClass} disabled={cityValue.trim().length < 2 || searching} onClick={() => void searchPoints()}>
            {searching ? 'Поиск...' : 'Найти пункты'}
          </button>
        </div>
      </div>
      {inputMode === 'manual' && searching ? <p role="status" className="text-sm">Загружаем пункты выдачи Ozon...</p> : null}
      {inputMode === 'manual' && searched && points.length === 0 ? <p role="status" className="text-sm">{citySuggestions.length > 0 ? 'Выберите город из подсказок, чтобы увидеть пункты выдачи.' : 'Пункты выдачи не найдены. Уточните город или адрес.'}</p> : null}
      {inputMode === 'manual' && searched && hasMore ? <p className="text-sm">Показаны первые 30 пунктов. Уточните улицу или адрес, чтобы найти нужный.</p> : null}
      <div role="tabpanel" id={`${tabsId}-${inputMode}-panel`} aria-labelledby={`${tabsId}-${inputMode}-tab`} className="space-y-2">
          {inputMode === 'map' ? points.length > 0 ? (
            <>
              <p className="text-sm">На карте ПВЗ: {mapPointCount.toLocaleString('ru-RU')}{mapPointCount < points.length ? ` из ${points.length.toLocaleString('ru-RU')} найденных` : ''}.</p>
              <p className="text-sm">На карте показаны найденные пункты, для которых доступны координаты.</p>
              <OzonPointsMap points={points} selectedId={point?.id} apiKey={mapApiKey}
                onSelect={option => { if (point?.id !== option.id) { clearQuote(); setPoint(option) } }} />
            </>
          ) : (
            <div role="region" aria-label="Карта пунктов выдачи Ozon" aria-busy={detectingCity || searching}
              className={cn('flex min-h-[320px] flex-col items-center justify-center gap-4 rounded-xl border p-6 text-center lg:min-h-[400px]',
                isSprintTheme ? 'border-slate-700 bg-slate-800 text-slate-100' : 'border-gray-200 bg-gray-100 text-gray-700')}>
              <p role="status" className="text-sm">{mapPlaceholder}</p>
              {!detectingCity && !searching && !error && searched && citySuggestions.length > 0 ? (
                <ul aria-label="Города для карты Ozon" className="flex flex-wrap justify-center gap-2">
                  {citySuggestions.map(name => <li key={name}>
                    <button type="button" className={buttonClass} onClick={() => selectCity(name)}>{name}</button>
                  </li>)}
                </ul>
              ) : null}
              {error && cityValue.trim().length >= 2 ? <button type="button" className={buttonClass} onClick={() => void searchPoints()}>Повторить поиск</button> : null}
            </div>
          ) : points.length > 0 ? (
            <ul aria-label="Пункты выдачи Ozon" className="max-h-80 space-y-2 overflow-y-auto lg:max-h-[400px]">
              {points.slice(0, 30).map((option) => (
                <li key={option.id}>
                  <button type="button" aria-pressed={point?.id === option.id} onClick={() => { if (point?.id !== option.id) { clearQuote(); setPoint(option) } }}
                    className={cn('min-h-[44px] w-full rounded-lg border p-3 text-left text-sm',
                      point?.id === option.id ? 'border-action-blue bg-action-blue/10' : isSprintTheme ? 'border-slate-600' : 'border-gray-200')}>
                    <span className="block font-medium">{option.name}</span>
                    <span className="mt-1 block">{option.address}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
      </div>
      {point ? (
        <div className="space-y-3">
          <p className="text-sm">Выбран пункт выдачи: {point.address}</p>
          {!phoneValid ? <p className="text-sm">Укажите корректный телефон в контактных данных ниже, чтобы рассчитать доставку.</p> : null}
          <button type="button" className={buttonClass} disabled={!phoneValid || calculating} onClick={() => void calculate()}>
            {calculating ? 'Расчёт...' : 'Рассчитать доставку Ozon'}
          </button>
        </div>
      ) : null}
      {selection ? <p role="status" className="text-sm">Доставка: {selection.deliverySum.toLocaleString('ru-RU')} ₽. Срок: {selection.estimatedDeliveryDays} дн.</p> : null}
      {error ? <p role="alert" className={cn('text-sm', isSprintTheme ? 'text-red-300' : 'text-red-600')}>{error}</p> : null}
    </section>
  )
}
