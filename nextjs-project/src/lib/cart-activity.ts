// Only named UI transitions are persisted. Free-form text, addresses, contact data,
// error messages and stacks never enter the checkout timeline.
export const cartActivityActions = [
  'ozon_points_loaded',
  'ozon_points_failed',
  'ozon_map_failed',
  'ozon_map_empty',
  'ozon_pvz_chosen',
  'ozon_phone_required',
  'ozon_quote_start',
  'ozon_quote_ready',
  'ozon_quote_failed',
  'ozon_quote_expired',
  'saved_tariff_failed',
  'page_mounted', 'cart_quantity_changed', 'cart_item_removed',
  'promo_apply_started', 'promo_apply_result', 'saved_address_selected',
  'saved_address_used', 'saved_address_cleared', 'contact_field_completed',
  'privacy_changed', 'delivery_mode_changed', 'cdek_input_mode_changed',
  'manual_mode_auto_fallback', 'manual_city_selected', 'manual_pvz_chosen',
  'manual_pvz_cleared', 'manual_points_loaded', 'manual_points_failed',
  'manual_tariff_ready', 'manual_tariff_failed', 'manual_tariff_retry',
  'cdek_map_slow',
  'cdek_widget_mode_change', 'cdek_widget_choose', 'cdek_widget_calculate',
  'cdek_widget_status', 'checkout_validation_failed', 'checkout_submit_blocked',
  'checkout_form_hidden', 'checkout_submit_start',
  'checkout_submit_failed', 'checkout_submit_error', 'checkout_submit_success',
  'resolve_city_failed', 'resolve_city_empty', 'resolve_city_error',
  'resolve_city_success', 'config_failed', 'init_failed', 'init_timeout',
  'missing_yandex_maps_key', 'parcels_sync_failed', 'init_start',
  'config_loaded', 'ready', 'retry', 'expand_offices_background_failed',
] as const

export interface CartActivityEvent {
  id: string
  action: (typeof cartActivityActions)[number]
  scope: 'cart' | 'cdek-widget' | 'cdek-api'
  occurredAt: string
  data?: Record<string, unknown>
}

const deliveryReasonLabels = {
  timeout: 'истекло время ожидания', network: 'ошибка сети', http: 'ошибка сервиса',
  invalid_response: 'некорректный ответ', no_tariff: 'нет подходящего тарифа',
  point_unavailable: 'ПВЗ недоступен или устарел', recipient_unavailable: 'Ozon отклонил доставку по телефону',
  parcel_limits: 'превышены габариты посылки', missing_dimensions: 'нет веса или габаритов',
  invalid_cart: 'некорректная корзина', item_unavailable: 'товар или подарок недоступен',
  delivery_config: 'ошибка настроек доставки', rate_limit: 'превышен лимит запросов',
  redirect: 'ошибка перенаправления', antibot: 'сервис заблокировал запрос', insufficient_scope: 'недостаточно прав API',
}

export type DeliveryReason = keyof typeof deliveryReasonLabels
export const deliveryReasons: Record<string, string> = deliveryReasonLabels

export const checkoutReasons: Record<string, string> = {
  missing_contact: 'нет имени', invalid_phone: 'некорректный телефон',
  invalid_email: 'некорректный email', missing_city_code: 'не выбран город',
  missing_pvz_or_tariff: 'нет ПВЗ или тарифа', missing_door_tariff: 'нет тарифа до двери',
  missing_door_address: 'не заполнен адрес', privacy_not_accepted: 'нет согласия',
  missing_ozon_quote: 'нет тарифа Ozon', ozon_quote_expired: 'истёк срок тарифа Ozon',
}

const stringValues: Record<string, readonly string[]> = {
  deliveryMethod: ['pickup', 'cdek_pvz', 'cdek_door', 'ozon_pvz'],
  previous: ['pickup', 'cdek_pvz', 'cdek_door', 'ozon_pvz'],
  mode: ['map', 'manual'],
  field: ['fullName', 'phone', 'email'],
  trigger: ['manual', 'auto'],
  reason: [...Object.keys(deliveryReasons), ...Object.keys(checkoutReasons)],
  brandId: ['inner', 'sprint-power'],
  widgetStatus: ['loading', 'ready', 'error'],
}
const numericKeys = new Set([
  'durationMs', 'itemsCount', 'quantity', 'previousQuantity', 'cityCode', 'tariffCode',
  'pvzTariffCode', 'doorTariffCode', 'deliverySum', 'status', 'pointsCount',
  'officeCount', 'doorCount',
  'viewportWidth', 'initGeneration', 'fallbackCityCode', 'geoRegionCode',
])
const booleanKeys = new Set([
  'local', 'valid', 'accepted', 'success', 'usingSavedAddress', 'hasWidgetTariffSelection',
  'hasConfirmationUrl', 'hasDoorAddress', 'contactReady', 'deliveryReady',
  'isMobile', 'online',
  'canUseSavedAddresses', 'geoDenied', 'isMobileClient', 'shouldBackgroundExpandCountry',
])

export function sanitizeCartActivityData(data: Record<string, unknown> | undefined): Record<string, string | number | boolean> {
  if (!data) return {}
  const safe: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(data)) {
    if (key === 'pvzCode' && typeof value === 'string' && /^[A-Za-z0-9-]{1,32}$/.test(value)) {
      safe[key] = value
    } else if (key === 'productId' && typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)) {
      safe[key] = value
    } else if (Object.hasOwn(stringValues, key) && stringValues[key].includes(value as string)) {
      safe[key] = value as string
    } else if (numericKeys.has(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000) {
      safe[key] = value
    } else if (booleanKeys.has(key) && typeof value === 'boolean') {
      safe[key] = value
    }
  }
  return safe
}

export function cartActivityTimestamp(occurredAt: string, now = new Date()): Date {
  const time = new Date(occurredAt).getTime()
  return Number.isFinite(time) && Math.abs(time - now.getTime()) <= 10 * 60_000
    ? new Date(time)
    : now
}
