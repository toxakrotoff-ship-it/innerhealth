/**
 * Интеграция с API ЮKassa (https://yookassa.ru/developers).
 * Создание платежа (redirect), чек 54-ФЗ, идемпотентность.
 *
 * Учётные данные — только явно переданные (из настроек админки / SiteSetting).
 * Env-fallback намеренно отсутствует: иначе при пустых/непрочитанных настройках
 * платёж может уйти в тестовый/чужой магазин из YOOKASSA_* в окружении.
 * APP_URL или NEXTAUTH_URL — базовый URL для return_url (опционально).
 */

const YOOKASSA_API = 'https://api.yookassa.ru/v3'

/** Retry temporary DNS failures only; HTTP/API errors keep their existing handling. */
async function fetchYookassa(path: string, init: RequestInit): Promise<Response> {
  const maxAttempts = 3
  const signal = AbortSignal.timeout(35_000)
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(`${YOOKASSA_API}${path}`, { ...init, signal })
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined
      const isTemporaryDnsError =
        cause != null && typeof cause === 'object' && 'code' in cause && cause.code === 'EAI_AGAIN'
      if (!isTemporaryDnsError) throw error
      if (attempt === maxAttempts || signal.aborted) {
        // Keep alerts useful without including request bodies, headers or credentials.
        throw new Error(`YooKassa DNS error (EAI_AGAIN) after ${attempt} attempts`, { cause: error })
      }
      // Reuse the exact body and Idempotence-Key: a retry must remain the same operation.
      await new Promise((resolve) => setTimeout(resolve, 300 * attempt))
    }
  }
}

export interface YookassaCredentials {
  shopId: string
  secretKey: string
}

function buildAuthHeader(credentials: YookassaCredentials): string {
  const encoded = Buffer.from(`${credentials.shopId}:${credentials.secretKey}`).toString('base64')
  return `Basic ${encoded}`
}

/** Секрет тестового магазина ЮKassa (`test_…`). */
export function isYookassaTestSecretKey(secretKey: string): boolean {
  return secretKey.trim().startsWith('test_')
}

/**
 * Нормализует и требует валидные credentials. Без env-fallback.
 * @throws если shopId/secretKey отсутствуют.
 */
export function requireYookassaCredentials(
  credentials: YookassaCredentials | null | undefined
): YookassaCredentials {
  const shopId = credentials?.shopId?.trim() ?? ''
  const secretKey = credentials?.secretKey?.trim() ?? ''
  if (!shopId || !secretKey) {
    throw new Error('YooKassa credentials are required (shopId and secretKey from admin settings)')
  }
  return { shopId, secretKey }
}

/**
 * В production запрещает тестовые ключи, чтобы заказ/СДЭК не ушли в test-контур.
 * Обход: YOOKASSA_ALLOW_TEST_KEYS=1 (только для осознанного staging).
 */
export function assertYookassaCredentialsAllowedForEnvironment(
  credentials: YookassaCredentials
): void {
  if (process.env.NODE_ENV !== 'production') return
  if (process.env.YOOKASSA_ALLOW_TEST_KEYS === '1') return
  if (isYookassaTestSecretKey(credentials.secretKey)) {
    throw new Error(
      'YooKassa test credentials (test_*) are not allowed in production. Set live keys in admin settings.'
    )
  }
}

function resolveCredentialsForRequest(
  credentials: YookassaCredentials | null | undefined
): YookassaCredentials {
  const resolved = requireYookassaCredentials(credentials)
  assertYookassaCredentialsAllowedForEnvironment(resolved)
  return resolved
}

function getBaseUrl(): string {
  const url = process.env.APP_URL ?? process.env.NEXTAUTH_URL
  if (url) return url.replace(/\/$/, '')
  return 'http://localhost:3000'
}

/** Позиция чека 54-ФЗ для одного товара/услуги */
export interface YookassaReceiptItem {
  description: string
  quantity: number
  amount: { value: string; currency: string }
  vat_code: number
  payment_mode: 'full_prepayment' | 'full_payment'
  payment_subject: 'commodity' | 'service'
}

/** Параметры создания платежа ЮKassa */
export interface CreatePaymentParams {
  /** Сумма в рублях (число, будет отформатировано "0.00") */
  amount: number
  /** Описание заказа (до 128 символов) */
  description: string
  /** ID заказа в нашей БД (для metadata и webhook) */
  orderId: string
  /** Email покупателя (для чека 54-ФЗ) */
  customerEmail: string
  /** Позиции чека: товары/услуги с суммами */
  receiptItems: YookassaReceiptItem[]
  /** URL возврата после оплаты (успех) */
  returnUrl: string
  /** Ключ идемпотентности (уникальный на запрос) */
  idempotenceKey: string
  /** Учётные данные ЮKassa из настроек админки (обязательны, без env-fallback) */
  credentials: YookassaCredentials
}

/** Ответ API создания платежа (нужные поля) */
export interface YookassaPaymentResponse {
  id: string
  status: string
  amount: { value: string; currency: string }
  confirmation?: {
    type: string
    confirmation_url?: string
  }
}

export interface YookassaCancellationDetails {
  party: string
  reason: string
}

/** Ответ GET /payments/{id} — только нужные поля для верификации webhook. */
export interface YookassaGetPaymentResponse {
  captured_at?: string
  id: string
  status: string
  metadata?: { orderId?: string }
  cancellation_details?: YookassaCancellationDetails
}

/**
 * Создаёт платёж в ЮKassa и возвращает confirmation_url для редиректа.
 * Платёж в одну стадию (capture: true), с чеком 54-ФЗ.
 */
export async function createYookassaPayment(
  params: CreatePaymentParams
): Promise<{ paymentId: string; confirmationUrl: string }> {
  const credentials = resolveCredentialsForRequest(params.credentials)
  const auth = buildAuthHeader(credentials)
  const body = {
    amount: {
      value: params.amount.toFixed(2),
      currency: 'RUB',
    },
    capture: true,
    confirmation: {
      type: 'redirect',
      return_url: params.returnUrl,
    },
    description: params.description.slice(0, 128),
    metadata: { orderId: params.orderId },
    receipt: {
      customer: { email: params.customerEmail },
      items: params.receiptItems.map((item) => ({
        description: item.description.slice(0, 128),
        quantity: item.quantity,
        amount: {
          value: item.amount.value,
          currency: item.amount.currency,
        },
        vat_code: item.vat_code,
        payment_mode: item.payment_mode,
        payment_subject: item.payment_subject,
      })),
    },
  }

  const res = await fetchYookassa('/payments', {
    method: 'POST',
    headers: {
      Authorization: auth,
      'Idempotence-Key': params.idempotenceKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const errText = await res.text()
    let message = `YooKassa API error ${res.status}`
    try {
      const errJson = JSON.parse(errText)
      if (errJson.description) message = errJson.description
      if (errJson.code) message = `${errJson.code}: ${message}`
    } catch {
      if (errText) message = errText.slice(0, 200)
    }
    throw new Error(message)
  }

  const data = (await res.json()) as YookassaPaymentResponse
  const url = data.confirmation?.confirmation_url
  if (!url) {
    throw new Error('YooKassa did not return confirmation_url')
  }
  return { paymentId: data.id, confirmationUrl: url }
}

/**
 * Запрашивает текущий статус платежа в ЮKassa (GET /payments/{id}).
 * Используется для верификации webhook перед установкой статуса заказа «оплачен».
 * @returns Объект со статусом или null при ошибке/404.
 */
export async function getYookassaPayment(
  paymentId: string,
  credentials?: YookassaCredentials | null
): Promise<{
  status: string
  metadata?: { orderId?: string }
  cancellationDetails?: YookassaCancellationDetails
  capturedAt?: Date
} | null> {
  let creds: YookassaCredentials
  try {
    creds = resolveCredentialsForRequest(credentials)
  } catch {
    // Нет валидных credentials из админки — не ходим в env и не подтверждаем оплату.
    return null
  }
  const auth = buildAuthHeader(creds)
  const res = await fetchYookassa(`/payments/${paymentId}`, {
    method: 'GET',
    headers: { Authorization: auth },
  })
  if (!res.ok) return null
  const data = (await res.json()) as YookassaGetPaymentResponse
  if (data.id && data.id !== paymentId) return null
  const capturedAt = data.captured_at ? new Date(data.captured_at) : undefined
  return {
    status: data.status, metadata: data.metadata, cancellationDetails: data.cancellation_details,
    ...(capturedAt && Number.isFinite(capturedAt.getTime()) ? { capturedAt } : {}),
  }
}

/**
 * Whitelist-маппинг известных `cancellation_details.reason` ЮKassa на короткий код и
 * человеко-читаемое сообщение. Никогда не пробрасывает сырой ответ банка/провайдера.
 */
export function normalizeYookassaError(details: YookassaCancellationDetails | undefined | null): {
  code: string
  message: string
  providerStatus: string
} {
  const reason = details?.reason ?? 'unknown'
  const messages: Record<string, string> = {
    payment_declined: 'Банк отклонил платёж',
    insufficient_funds: 'Недостаточно средств на карте',
    invalid_card_number: 'Неверный номер карты',
    expired_card: 'Истёк срок действия карты',
    general_decline: 'Платёж отклонён банком',
    fraud_suspected: 'Платёж заблокирован по подозрению в мошенничестве',
    card_expired: 'Истёк срок действия карты',
    call_issuer: 'Банк отклонил платёж, обратитесь в банк',
    expired_on_confirmation: 'Время на подтверждение оплаты истекло',
    canceled_by_merchant: 'Платёж отменён продавцом',
  }
  return {
    code: reason.toUpperCase(),
    message: messages[reason] ?? 'Оплата не прошла',
    providerStatus: details?.party ?? 'unknown',
  }
}

/**
 * Отличает «банк отклонил платёж» от «пользователь не завершил оплату» (таймаут
 * подтверждения, отмена продавцом) — граница из ТЗ между payment_failed и abandoned.
 */
const YOOKASSA_DECLINE_REASONS = new Set([
  'payment_declined',
  'insufficient_funds',
  'invalid_card_number',
  'invalid_csc',
  'expired_card',
  'card_expired',
  'general_decline',
  'fraud_suspected',
  'call_issuer',
  'issuer_unavailable',
  '3d_secure_failed',
  'identification_required',
  'payment_method_limit_exceeded',
  'payment_method_restricted',
])

export function isYookassaDeclineReason(reason: string | undefined | null): boolean {
  return reason != null && YOOKASSA_DECLINE_REASONS.has(reason)
}

/** Result of checking YooKassa API connection (credentials and network). */
export interface YookassaConnectionCheck {
  ok: boolean
  error?: string
}

/**
 * Проверяет подключение к API ЮKassa: валидность учётных данных и доступность API.
 * Выполняет GET /payments?limit=1 — при 200 подключение OK, при 401 неверные учётные данные.
 */
export async function checkYookassaConnection(
  credentials?: YookassaCredentials | null
): Promise<YookassaConnectionCheck> {
  try {
    let creds: YookassaCredentials
    try {
      creds = resolveCredentialsForRequest(credentials)
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Учётные данные ЮKassa не заданы',
      }
    }
    const auth = buildAuthHeader(creds)
    const res = await fetchYookassa('/payments?limit=1', {
      method: 'GET',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
    })
    if (res.status === 401) {
      return { ok: false, error: 'Неверный Shop ID или секретный ключ' }
    }
    if (!res.ok) {
      const errText = await res.text()
      let message = `HTTP ${res.status}`
      try {
        const errJson = JSON.parse(errText)
        if (errJson.description) message = errJson.description
        if (errJson.code) message = `${errJson.code}: ${message}`
      } catch {
        if (errText) message = errText.slice(0, 200)
      }
      return { ok: false, error: message }
    }
    return { ok: true }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: message }
  }
}

/**
 * Формирует позиции чека 54-ФЗ из позиций заказа.
 * Сумма позиций должна совпадать с суммой платежа (требование ЮKassa).
 * @param orderItems — позиции заказа (название, кол-во, цена за единицу).
 * @param vatCode — код НДС (1 — без НДС, 2—6 — см. документацию ЮKassa).
 * @param targetGoodsTotal — целевая сумма по товарам (например, после скидки). Если не задана, используется сумма (price × quantity).
 */
export function buildReceiptItemsFromOrderItems(
  orderItems: Array<{ description: string; quantity: number; price: number }>,
  vatCode: number = 1,
  targetGoodsTotal?: number
): YookassaReceiptItem[] {
  const fullSubtotal = orderItems.reduce((s, i) => s + i.price * i.quantity, 0)
  const totalToUse = targetGoodsTotal ?? fullSubtotal

  if (orderItems.length === 0) return []
  if (fullSubtotal <= 0) return []

  const scale = totalToUse / fullSubtotal
  const amounts: number[] = []
  let runningSum = 0

  for (let i = 0; i < orderItems.length; i++) {
    const lineTotal = orderItems[i].price * orderItems[i].quantity
    const scaled = lineTotal * scale
    const value =
      i < orderItems.length - 1
        ? Math.round(scaled * 100) / 100
        : Math.max(0, totalToUse - runningSum)
    amounts.push(value)
    runningSum += value
  }

  return orderItems.map((item, i) => ({
    description: item.description.slice(0, 128),
    quantity: item.quantity,
    amount: {
      // YooKassa ожидает здесь цену за единицу товара, а не сумму позиции.
      // amounts[i] — это сумма по позиции, делим на quantity, чтобы получить цену за единицу.
      value: (amounts[i] / item.quantity).toFixed(2),
      currency: 'RUB',
    },
    vat_code: vatCode,
    payment_mode: 'full_prepayment',
    payment_subject: 'commodity',
  }))
}

/**
 * Добавляет позицию «Доставка» в чек, если deliverySum > 0.
 * Сумма доставки должна совпадать с переданной в amount платежа (товары + доставка).
 */
export function appendDeliveryReceiptItem(
  items: YookassaReceiptItem[],
  deliverySum: number,
  vatCode: number = 1
): YookassaReceiptItem[] {
  if (deliverySum <= 0) return items
  return [
    ...items,
    {
      description: 'Доставка',
      quantity: 1,
      amount: { value: deliverySum.toFixed(2), currency: 'RUB' },
      vat_code: vatCode,
      payment_mode: 'full_prepayment',
      payment_subject: 'service',
    },
  ]
}

export { getBaseUrl }
