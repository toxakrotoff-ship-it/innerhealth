import 'server-only'
import { prisma } from '@/lib/prisma'
import type { BrandId } from '@/lib/brand/brand'
import { productBelongsToBrandScope } from '@/lib/brand/brand-scope'
import { checkoutReasons, deliveryReasons } from '@/lib/cart-activity'
import { PAID_ORDER_STATUSES } from '@/lib/order-paid-statuses'
import { channels } from './visit'

const devices = { mobile: 'Телефон', desktop: 'Компьютер', tablet: 'Планшет' }
const delivery = { cdek_pvz: 'СДЭК · ПВЗ', cdek_door: 'СДЭК · курьер', ozon_pvz: 'Ozon · ПВЗ', pickup: 'Самовывоз' }

function label(values: Record<string, string>, key: unknown) {
  return typeof key === 'string' && Object.hasOwn(values, key) ? values[key] : 'Нет данных'
}

function bucket<T>(map: Map<string, T>, key: string, init: () => T) {
  const existing = map.get(key)
  if (existing) return existing
  const value = init()
  map.set(key, value)
  return value
}

function totals() {
  return { visits: 0, views: 0, carts: 0, checkouts: 0, paid: 0, paidOrders: 0, revenue: 0 }
}

const signals: Record<string, string> = {
  ozon_points_failed: 'Ozon · не загрузились ПВЗ',
  ozon_map_empty: 'Ozon · нет координат для карты',
  ozon_map_failed: 'Ozon · ошибка карты',
  ozon_pvz_chosen: 'Ozon · выбран ПВЗ',
  ozon_phone_required: 'Ozon · расчёт ждёт телефон',
  ozon_quote_start: 'Ozon · запрос тарифа',
  ozon_quote_ready: 'Ozon · получен тариф',
  ozon_quote_failed: 'Ozon · ошибка расчёта',
  ozon_quote_expired: 'Ozon · истёк срок тарифа',
  manual_mode_auto_fallback: 'СДЭК · сбой карты, переход на список',
  init_failed: 'СДЭК · не запустился виджет',
  init_timeout: 'СДЭК · истекло время запуска',
  config_failed: 'СДЭК · не загрузились настройки',
  parcels_sync_failed: 'СДЭК · ошибка обновления посылки',
  cdek_map_slow: 'СДЭК · карта дольше 12 секунд',
  manual_points_failed: 'СДЭК · ошибка списка ПВЗ',
  manual_tariff_failed: 'СДЭК · ошибка расчёта вручную',
  saved_tariff_failed: 'СДЭК · ошибка тарифа по адресу',
  checkout_validation_failed: 'Не пройдена проверка формы',
  checkout_submit_failed: 'Сервер отклонил оформление',
  checkout_submit_error: 'Ошибка при отправке заказа',
}

type Session = {
  status: string; currentStep: string; deliveryMethod: string | null
  order: { status: string; deletedAt: Date | null; brand: string } | null
  events: { eventType?: string; metadata: unknown }[]
}

export function checkoutReport(sessions: Session[], brand: BrandId) {
  const summary = () => ({ count: 0, submitted: 0, paid: 0, abandoned: 0 })
  const total = summary()
  const methods = new Map<string, ReturnType<typeof summary>>()
  const screens = new Map<string, ReturnType<typeof summary>>()
  const observations = new Map<string, ReturnType<typeof summary>>()
  const timings = new Map<string, number[]>()
  const stages: Record<string, string> = {
    ozon_points: 'Ozon · ПВЗ', ozon_quote: 'Ozon · тариф',
    manual_points: 'СДЭК · ПВЗ', manual_tariff: 'СДЭК · тариф',
  }
  const stops = new Map<string, number>()
  for (const session of sessions) {
    const paid = session.order?.brand === brand && !session.order.deletedAt && PAID_ORDER_STATUSES.some(s => s === session.order?.status)
    if (!paid && session.events.some(e => e.eventType === 'CHECKOUT_STARTED' && (e.metadata as { isBot?: boolean } | null)?.isBot === true)) continue
    const flags = new Set<string>()
    let screen = 'Нет данных'
    let submitted = false
    for (const event of session.events) {
      const meta = event.metadata as { action?: string; data?: Record<string, unknown> } | null
      const action = meta?.action
      if (!action) continue
      const data = meta.data ?? {}
      const stage = stages[action.replace(/_(failed|loaded|ready)$/, '')]
      if (stage && typeof data.durationMs === 'number' && data.durationMs >= 0 && data.durationMs <= 1_000_000) {
        const kind = data.local ? ' · локально' : data.trigger === 'auto' ? ' · авто' : data.trigger === 'manual' ? ' · вручную' : ''
        bucket(timings, stage + kind, (): number[] => []).push(data.durationMs)
      }
      if (stage && action.endsWith('_failed') && typeof data.reason === 'string' && Object.hasOwn(deliveryReasons, data.reason)) {
        const status = typeof data.status === 'number' && data.status >= 400 ? ' ' + data.status : ''
        flags.add(stage + ' · ' + deliveryReasons[data.reason] + status)
      }
      if (action === 'page_mounted' && typeof data.isMobile === 'boolean') screen = data.isMobile ? 'До 768 px' : 'От 768 px'
      if ((action === 'checkout_validation_failed' || action === 'checkout_submit_blocked') &&
          typeof data.reason === 'string' && Object.hasOwn(checkoutReasons, data.reason)) {
        const stageLabel = action === 'checkout_submit_blocked' ? 'Отправка недоступна' : 'Проверка формы'
        flags.add(data.reason === 'missing_pvz_or_tariff' ? 'СДЭК · не выбран ПВЗ или тариф' : stageLabel + ' · ' + checkoutReasons[data.reason])
      }
      if (action === 'checkout_form_hidden') {
        if (data.deliveryReady === false) flags.add('Форма скрыта до выбора доставки')
        if (data.contactReady === false) flags.add('Форма скрыта до заполнения контактов')
        if (data.accepted === false) flags.add('Форма скрыта до согласия')
      }
      if (action === 'checkout_submit_start') submitted = true
      if (Object.hasOwn(signals, action)) flags.add(signals[action])
      if (action === 'ozon_points_loaded' && data.pointsCount === 0) flags.add('Ozon · ПВЗ не найдены')
      if (action === 'manual_points_loaded' && data.pointsCount === 0) flags.add('СДЭК · ПВЗ не найдены')
      if (action === 'cdek_widget_status' && data.widgetStatus === 'ready') flags.add('СДЭК · карта готова')
      if (action === 'cdek_widget_calculate' && data.officeCount === 0 && data.doorCount === 0) flags.add('СДЭК · карта без тарифов')
      if (action === 'manual_pvz_chosen' || (action === 'cdek_widget_choose' && data.deliveryMethod === 'cdek_pvz')) flags.add('СДЭК · выбран ПВЗ')
    }
    const abandoned = !paid && session.status === 'ABANDONED'
    if (abandoned) {
      const step = label({ CART: 'Корзина', CONTACT: 'Контакты', DELIVERY: 'Доставка', CONFIRMATION: 'Подтверждение', PAYMENT_CREATED: 'Оплата', PAYMENT_REDIRECT: 'Оплата', PAYMENT_PROCESSING: 'Оплата', PAYMENT_INITIALIZATION: 'Оплата', ORDER_CREATED: 'Заказ создан' }, session.currentStep)
      stops.set(step, (stops.get(step) ?? 0) + 1)
    }
    if (!paid && session.status === 'PAYMENT_FAILED') flags.add('Сбой оплаты')
    if (!paid && session.status === 'PAYMENT_CANCELLED') flags.add('Отмена оплаты')
    const method = bucket(methods, label(delivery, session.deliveryMethod), summary)
    for (const row of [total, method, bucket(screens, screen, summary), ...Array.from(flags, key => bucket(observations, key, summary))]) {
      row.count++
      if (submitted) row.submitted++
      if (paid) row.paid++
      if (abandoned) row.abandoned++
    }
  }
  const latency = Array.from(timings, ([stage, values]) => {
    values.sort((a, b) => a - b)
    const percentile = (p: number) => values[Math.ceil(values.length * p) - 1]
    return { stage, count: values.length, median: percentile(0.5), p95: percentile(0.95) }
  })
  return { total, stops, methods, observations, screens, latency }
}

function skuVisit() {
  return { converted: false, viewed: false, added: false, checkout: false, unavailable: false, preorder: false }
}

function newVisit(channel: string, device: string) {
  return {
    channel, device, products: new Map<string, ReturnType<typeof skuVisit>>(),
    viewed: false, added: false, checkoutAt: null as Date | null, started: false, paidAfter: false, orders: 0, revenue: 0,
  }
}

export async function salesFunnel(brand: BrandId, from?: Date, to?: Date) {
  const period = { gte: from, lte: to }
  const [events, orders, inventory, sessions, created] = await Promise.all([
    prisma.salesTouch.findMany({
      where: { brand, occurredAt: period },
      omit: { id: true, brand: true },
      orderBy: { occurredAt: 'asc' },
    }),
    prisma.order.findMany({
      where: { brand, status: { in: [...PAID_ORDER_STATUSES] }, ycpCheckout: null, deletedAt: null, createdAt: period },
      select: { createdAt: true, analyticsVisitId: true, total: true, items: { where: { isGift: false }, select: { productId: true } } },
    }),
    prisma.product.findMany({ select: { id: true, title: true, brand: true } }),
    prisma.checkoutSession.findMany({
      where: { brand, createdAt: period },
      select: {
        status: true, currentStep: true, deliveryMethod: true,
        order: { select: { status: true, deletedAt: true, brand: true } },
        events: { orderBy: { createdAt: 'asc' }, where: { eventType: { in: ['CART_INTERACTION', 'CHECKOUT_STARTED'] } }, select: { eventType: true, metadata: true } },
      },
    }),
    prisma.order.count({ where: { brand, ycpCheckout: null, deletedAt: null, createdAt: period } }),
  ])
  const products = new Map(inventory.filter(p => productBelongsToBrandScope(p.brand, brand)).map(p => [p.id, {
    id: p.id, title: p.title, views: 0, unavailable: 0, preorder: 0, carts: 0, checkouts: 0, orders: 0,
    min: Infinity, max: 0, converted: 0,
  }]))
  const visits = new Map<string, ReturnType<typeof newVisit>>()
  const robots = new Set(events.filter(event => event.isBot).map(event => event.visit))
  const robotSources = new Map<string, number>()
  const countedRobots = new Set<string>()
  for (const event of events) {
    if (robots.has(event.visit)) {
      if (!countedRobots.has(event.visit)) {
        const source = label(channels, event.channel)
        robotSources.set(source, (robotSources.get(source) ?? 0) + 1)
        countedRobots.add(event.visit)
      }
      continue
    }
    const visit = bucket(visits, event.visit, () => newVisit(label(channels, event.channel), label(devices, event.device)))
    const id = event.productId
    if (event.step === 'CHECKOUT_START') {
      visit.started = true
      // Opening a saved cart is not a conversion from an add later in this visit.
      if (visit.added && !visit.checkoutAt) visit.checkoutAt = event.occurredAt
      if (id && products.has(id)) bucket(visit.products, id, skuVisit).checkout = true
      continue
    }
    if (!id) continue
    const product = products.get(id)
    if (!product) continue
    const sku = bucket(visit.products, id, skuVisit)
    if (event.step === 'CART_ADD') {
      if (sku.viewed) sku.converted = true
      visit.added = sku.added = true
    } else if (event.step === 'PRODUCT_VIEW') {
      visit.viewed = sku.viewed = true
      if (event.availability === 'unavailable') sku.unavailable = true
      if (event.availability === 'preorder') sku.preorder = true
      if (typeof event.price === 'number' && Number.isFinite(event.price) && event.price >= 0) {
        product.min = Math.min(product.min, event.price)
        product.max = Math.max(product.max, event.price)
      }
    }
  }
  let revenue = 0
  for (const order of orders) {
    revenue += order.total
    const visit = order.analyticsVisitId && visits.get(order.analyticsVisitId)
    if (visit) {
      if (visit.checkoutAt && order.createdAt >= visit.checkoutAt) visit.paidAfter = true
      visit.orders++
      visit.revenue += order.total
    }
    for (const id of new Set(order.items.map(i => i.productId))) {
      const row = products.get(id)
      if (row) row.orders++
    }
  }
  const total = totals()
  const sources = new Map<string, ReturnType<typeof totals>>()
  const platforms = new Map<string, ReturnType<typeof totals>>()
  let afterCart = 0
  let paidAfterCart = 0
  for (const visit of visits.values()) {
    if (visit.checkoutAt) {
      afterCart++
      if (visit.paidAfter) paidAfterCart++
    }
    for (const row of [total, bucket(sources, visit.channel, totals), bucket(platforms, visit.device, totals)]) {
      row.visits++
      if (visit.viewed) row.views++
      if (visit.added) row.carts++
      if (visit.started) row.checkouts++
      if (visit.orders) row.paid++
      row.paidOrders += visit.orders
      row.revenue += visit.revenue
    }
    for (const [id, state] of visit.products) {
      const row = products.get(id)!
      if (state.converted) row.converted++
      if (state.viewed) row.views++
      if (state.added) row.carts++
      if (state.checkout) row.checkouts++
      if (state.unavailable) row.unavailable++
      if (state.preorder) row.preorder++
    }
  }
  return {
    first: events.find(event => !robots.has(event.visit))?.occurredAt, robots: robots.size, robotSources, total, sources, platforms, afterCart, paidAfterCart,
    created, paid: orders.length, revenue, checkout: checkoutReport(sessions, brand),
    products: [...products.values()].filter(p => p.views || p.carts || p.checkouts || p.orders)
      .sort((a, b) => b.orders - a.orders || b.carts - a.carts || b.views - a.views),
  }
}
