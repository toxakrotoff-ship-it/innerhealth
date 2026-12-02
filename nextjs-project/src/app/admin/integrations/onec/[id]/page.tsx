'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import Button from '@/components/ui/button'
import { useAdminBrand } from '@/app/admin/context/admin-brand'
import { useAdminBasePath } from '@/app/admin/context/admin-base-path'
import type { BrandId } from '@/lib/brand/brand'
import {
  ATTEMPT_LABELS, OnecStatusBadge, OnecLoadError, OnecPagination,
  onecDate, onecErrorLabel, onecJson, onecOrderLabel, onecOperationLabel, useOnecData,
  type OnecEventView, type OnecAttemptView, type OnecPage,
} from '../onec-admin-ui'

export default function OnecEventPage() {
  const brand = useAdminBrand()
  const params = useParams()
  const id = typeof params.id === 'string' ? params.id : ''
  return <OnecEventDetail key={`${brand}:${id}`} id={id} brand={brand} />
}

function OnecEventDetail({ id, brand }: { id: string; brand: BrandId }) {
  const base = useAdminBasePath()
  const [page, setPage] = useState(1)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const path = `/api/admin/integrations/onec/events/${encodeURIComponent(id)}`
  const result = useOnecData<OnecEventView>(id ? `${path}?brand=${brand}` : null)
  const history = useOnecData<OnecPage<OnecAttemptView>>(id ? `${path}/attempts?${new URLSearchParams({ brand, page: String(page), pageSize: '30' })}` : null)
  const event = result.data
  async function retry() {
    if (!event || retrying) return
    setRetrying(true); setError(''); setMessage('')
    try {
      await onecJson(`${path}/retry?brand=${brand}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedAttemptCount: event.attemptCount }) })
      setMessage('Событие поставлено в очередь повторно')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось повторить обработку') }
    finally { result.reload(); history.reload(); setRetrying(false) }
  }
  return <div className="space-y-5">
    <Link className="text-sm text-blue-700 underline" href={`/${base}/${brand}/integrations/onec`}>← Обмен с 1С</Link>
    <div className="admin-page-header"><h1>{event ? onecOrderLabel(event) : 'Событие обмена с 1С'}</h1><p>Время указано по Москве</p></div>
    {!id && <p role="alert">Не указан идентификатор события</p>}
    {result.loading && <p role="status">Загрузка события…</p>}
    {result.error && <OnecLoadError error={result.error} retry={result.reload} />}
    {message && <p role="status" className="text-green-800">{message}</p>}{error && <p role="alert" className="text-red-700">{error}</p>}
    {event && <>
      <section className="admin-card p-5 space-y-4" aria-label="Состояние события">
        <div className="flex flex-wrap items-center justify-between gap-3"><OnecStatusBadge status={event.status} /><Button size="sm" variant="secondary" onClick={() => { result.reload(); history.reload() }} disabled={retrying}>Обновить</Button></div>
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-gray-500">Операция</dt><dd>{onecOperationLabel(event.eventType)}</dd></div>
          <div><dt className="text-gray-500">Всего попыток</dt><dd>{event.attemptCount}</dd></div><div><dt className="text-gray-500">Попыток в текущем цикле</dt><dd>{event.attemptsInCycle} / 5</dd></div>
          <div><dt className="text-gray-500">Создано</dt><dd>{onecDate(event.createdAt)}</dd></div><div><dt className="text-gray-500">Последняя ошибка</dt><dd>{onecErrorLabel(event.lastErrorCode)}</dd></div>
          <div><dt className="text-gray-500">Следующая попытка</dt><dd>{event.status === 'PENDING' ? onecDate(event.nextAttemptAt) : '—'}</dd></div><div><dt className="text-gray-500">Документ 1С</dt><dd className="break-all">{event.externalDocumentId ?? '—'}</dd></div>
        </dl>
        {event.predecessorId && <p className="text-sm text-gray-600">Обработка разрешена после успешной <Link className="text-blue-700 underline" href={`/${base}/${brand}/integrations/onec/${encodeURIComponent(event.predecessorId)}`}>выгрузки исходной оплаты</Link>.</p>}
        {event.needsReconciliation && <p className="text-sm text-amber-800">Результат предыдущей отправки неизвестен. Следующая попытка сначала проверит его в 1С.</p>}
        {event.status === 'FAILED' && <div className="flex flex-wrap items-center gap-3 border-t border-gray-200 pt-4"><Button onClick={() => void retry()} disabled={retrying}>{retrying ? 'Постановка в очередь…' : 'Повторить обработку'}</Button><p className="text-sm text-gray-600">История и ключ операции сохранятся. Новому циклу доступны 5 попыток.</p></div>}
      </section>
      <section className="admin-card p-5 space-y-3" aria-label="История попыток"><h2 className="text-lg font-semibold">История попыток</h2>
        {history.error ? <OnecLoadError error={history.error} retry={history.reload} /> : <div className="admin-table-wrap overflow-x-auto"><table className="admin-table w-full min-w-[700px] text-sm"><thead><tr><th>№</th><th>Действие</th><th>Результат</th><th>Ошибка</th><th>Начало</th><th>Завершение</th></tr></thead><tbody>
          {history.loading ? <tr><td colSpan={6}>Загрузка…</td></tr> : !history.data?.items.length ? <tr><td colSpan={6}>Попыток пока нет</td></tr> : history.data.items.map(item => <tr key={item.id}><td>{item.number}</td><td>{item.kind === 'SEND' ? 'Отправка' : 'Сверка результата'}</td><td>{ATTEMPT_LABELS[item.status] ?? item.status}</td><td>{onecErrorLabel(item.errorCode)}</td><td>{onecDate(item.startedAt)}</td><td>{onecDate(item.finishedAt)}</td></tr>)}
        </tbody></table></div>}
        <OnecPagination page={page} total={history.data?.total ?? 0} loading={history.loading} change={setPage} />
      </section>
      {!!event.manualRetries?.length && <section className="admin-card p-5 space-y-3"><h2 className="text-lg font-semibold">Последние ручные повторы</h2><ul className="space-y-2 text-sm">{event.manualRetries.map(item => <li key={item.id}>{onecDate(item.createdAt)} · предыдущих попыток: {item.previousAttemptCount} · {item.needsReconciliation ? 'со сверкой результата' : 'повтор отправки'}<span className="block break-all text-xs text-gray-500">ID администратора: {item.actorId}</span></li>)}</ul></section>}
      <details className="admin-card p-5"><summary className="cursor-pointer font-medium">Исходные данные события</summary><p className="my-3 break-all text-xs text-gray-500">Ключ операции: {event.idempotencyKey}</p><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-gray-50 p-3 text-xs">{JSON.stringify(event.payload, null, 2)}</pre></details>
    </>}
  </div>
}
