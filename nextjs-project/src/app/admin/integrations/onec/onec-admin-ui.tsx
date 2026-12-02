'use client'

import { useEffect, useState } from 'react'
import Button from '@/components/ui/button'

export const ONEC_STATUS_LABELS = { PENDING: 'В очереди', PROCESSING: 'Обрабатывается', SUCCEEDED: 'Выполнено', FAILED: 'Ошибка' } as const
export type OnecStatus = keyof typeof ONEC_STATUS_LABELS
export interface OnecEventView {
  eventType?: string; predecessorId?: string | null
  id: string; sourceId: string; status: OnecStatus; payload: unknown; attemptCount: number; attemptsInCycle: number
  needsReconciliation: boolean; lastErrorCode: string | null; nextAttemptAt: string; createdAt: string
  externalDocumentId: string | null; idempotencyKey: string
  manualRetries?: Array<{ id: string; actorId: string; previousAttemptCount: number; needsReconciliation: boolean; createdAt: string }>
}
export interface OnecAttemptView {
  id: string; number: number; kind: 'SEND' | 'RECONCILE'; status: string; errorCode: string | null; startedAt: string; finishedAt: string | null
}
export interface OnecPage<T> { items: T[]; total: number; page: number; pageSize: number }

export const fieldClass = 'w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900'
const ERROR_LABELS: Record<string, string> = {
  TEMPORARY_UNAVAILABLE: 'Сервис временно недоступен', RATE_LIMITED: 'Превышен лимит запросов',
  INVALID_DATA: 'Ошибка в данных документа', MISSING_MAPPING: 'Не заполнены соответствия товаров', AUTHORIZATION_FAILED: 'Ошибка доступа к 1С',
  TIMEOUT: 'Истекло время ожидания ответа', CONNECTION_LOST: 'Соединение прервано', INVALID_RESPONSE: 'Некорректный ответ сервиса',
  TRANSPORT_ERROR: 'Ошибка соединения', RESULT_PENDING: 'Результат операции ещё не подтверждён', DOCUMENT_ABSENT: 'Отсутствие документа подтверждено',
  LEASE_EXPIRED: 'Обработка прервана', ATTEMPT_LIMIT: 'Лимит попыток исчерпан',
}
export const ATTEMPT_LABELS: Record<string, string> = {
  STARTED: 'Выполняется', SUCCEEDED: 'Выполнено', RETRYABLE: 'Назначен повтор', REJECTED: 'Отклонено', UNKNOWN: 'Результат неизвестен', ABSENT: 'Документ отсутствует', EXPIRED: 'Прервана',
}
export function onecErrorLabel(code: string | null) { return code ? ERROR_LABELS[code] ?? code : '—' }
export function onecOperationLabel(type?: string) {
  return ({ ORDER_PAID: 'Оплата заказа', ORDER_ADJUSTED: 'Частичный выкуп', ORDER_CANCELLED: 'Отмена оплаченного заказа' } as Record<string, string>)[type ?? 'ORDER_PAID'] ?? type
}
export function onecDate(value: string | null) {
  if (!value || !Number.isFinite(new Date(value).getTime())) return '—'
  return new Date(value).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' })
}
export function onecOrderLabel(event: OnecEventView) {
  const payload = event.payload as { orderNumber?: unknown } | null
  return typeof payload?.orderNumber === 'number' ? `Заказ №${payload.orderNumber}` : `Заказ ${event.sourceId}`
}

export async function onecJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store', ...init })
  let body: Awaited<ReturnType<Response['json']>>
  try { body = await response.json() } catch { throw new Error('Сервер вернул некорректный ответ') }
  if (!response.ok) {
    if (response.status === 401) throw new Error('Войдите в админку повторно')
    if (response.status === 403) throw new Error('Недостаточно прав для этого действия')
    throw new Error(typeof body?.error === 'string' ? body.error : 'Не удалось выполнить запрос')
  }
  return body as T
}

/** Do not display a previous storefront or filter response while a new request is in flight. */
export function useOnecData<T>(url: string | null) {
  const [version, setVersion] = useState(0)
  const [state, setState] = useState<{ url: string | null; data: T | null; error: string | null; loading: boolean }>({ url: null, data: null, error: null, loading: false })
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    setState({ url, data: null, error: null, loading: true })
    void onecJson<T>(url, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ url, data, error: null, loading: false })
    }).catch(error => {
      if (!controller.signal.aborted) setState({ url, data: null, error: error instanceof Error ? error.message : 'Ошибка загрузки', loading: false })
    })
    return () => controller.abort()
  }, [url, version])
  const current = state.url === url ? state : { url, data: null, error: null, loading: Boolean(url) }
  return { ...current, reload: () => setVersion(value => value + 1) }
}

export function OnecStatusBadge({ status }: { status: OnecStatus }) {
  const color = { PENDING: 'bg-blue-50 text-blue-800', PROCESSING: 'bg-amber-50 text-amber-800', SUCCEEDED: 'bg-green-50 text-green-800', FAILED: 'bg-red-50 text-red-800' }[status]
  return <span className={`inline-flex rounded-full px-3 py-1 text-xs font-medium ${color}`}>{ONEC_STATUS_LABELS[status]}</span>
}

export function OnecLoadError({ error, retry }: { error: string; retry: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center gap-3 py-4 text-red-700"><span>{error}</span><Button variant="secondary" size="sm" onClick={retry}>Загрузить снова</Button></div>
}

export function OnecPagination({ page, total, pageSize = 30, loading, change }: { page: number; total: number; pageSize?: number; loading: boolean; change: (page: number) => void }) {
  if (!total) return null
  return <div className="flex flex-wrap items-center justify-between gap-3 pt-4 text-sm text-gray-600">
    <span>Страница {page} · всего: {total}</span>
    <div className="flex gap-2"><Button size="sm" variant="secondary" disabled={loading || page <= 1} onClick={() => change(page - 1)}>Назад</Button>
      <Button size="sm" variant="secondary" disabled={loading || page >= 10000 || page * pageSize >= total} onClick={() => change(page + 1)}>Вперёд</Button></div>
  </div>
}
