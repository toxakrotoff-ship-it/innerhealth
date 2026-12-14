'use client'

import { useRef, useState, type KeyboardEvent } from 'react'
import { UnfCamera } from '@/components/admin/unf-camera'
import { onecDate } from '@/app/admin/integrations/onec/onec-admin-ui'
import type { WorkHistory, WorkRow, WorkStatus } from '@/lib/unf-work'
import { endpoint, errorMessage, inputClass, request, secondaryClass, submitClass, type WorkAccess } from './packing-data'

const states: Record<WorkStatus, string> = {
  waiting: 'Ожидает', packing: 'В работе', packed: 'Собрано', problem: 'Проблема',
  cancelled: 'Отменено', sold: 'Продано', returned: 'Возвращено',
}

function groupSeparator(event: KeyboardEvent<HTMLInputElement>) {
  if (event.ctrlKey && event.code === 'BracketRight') {
    event.preventDefault()
    const field = event.currentTarget
    field.setRangeText('\u001d', field.selectionStart ?? 0, field.selectionEnd ?? 0, 'end')
  }
}

function CodeSearch({ journal, submit, busy = false }: {
  journal?: boolean
  submit: (value: string) => void
  busy?: boolean
}) {
  const [camera, setCamera] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const apply = (value: string) => {
    setCamera(false)
    if (input.current) input.current.value = ''
    submit(value)
  }
  return camera ? <UnfCamera onCode={apply} onClose={() => setCamera(false)} /> :
    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); apply(input.current?.value ?? '') }}>
      <input ref={input} aria-label={journal ? 'Код упаковки' : 'Поиск по номеру или штрихкоду'}
        className={inputClass + ' ym-disable-keys ym-hide-content flex-1 basis-64'}
        placeholder={journal ? 'Полный Data Matrix' : '№ заказа, GTIN или Data Matrix'}
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} required
        onKeyDown={groupSeparator} disabled={busy} />
      <button type="submit" className={submitClass} disabled={busy}>Найти</button>
      <button type="button" className={secondaryClass} disabled={busy} onClick={() => setCamera(true)}>Камера</button>
    </form>
}

function gtin(value: string) {
  if (/^(?:\d{8}|\d{12,14})$/.test(value)) return value.padStart(14, '0')
  const text = value.replace(/^\]d2/i, '')
  const normalized = text.startsWith('\u001d') ? text.slice(1) : text
  return normalized.match(/^(?:01|\(01\))(\d{14})(?:21|\(21\)|$)/i)?.[1]
}

export function QueueList({ rows, user, open, alertError }: {
  rows: WorkRow[]
  user: string
  open: (id: string) => void
  alertError: () => void
}) {
  const [query, setQuery] = useState<{ number?: string; barcode?: string } | null>(null)
  const [filter, setFilter] = useState('all')
  const [limit, setLimit] = useState(30)
  function search(value: string) {
    const text = value.trim().replace(/^[№#]\s*/, '')
    const barcode = gtin(text)
    const number = /^-?\d{1,14}$/.test(text) ? text : undefined
    setFilter('all')
    setLimit(30)
    setQuery({ number, barcode })
    if (!number && !barcode) alertError()
  }
  const found = rows.filter(row => (!query || String(row.orderNumber) === query.number ||
    (query.barcode && row.products.some(item => item.gtin && gtin(item.gtin) === query.barcode))) &&
    (filter === 'all' || (filter === 'mine' ? row.owner?.id === user : filter === 'free' ? !row.owner : row.status === filter)))
  return <div className="space-y-3">
    <CodeSearch submit={search} />
    {query && <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium">{query.barcode ? 'GTIN ' + query.barcode : query.number ? '№' + query.number : 'Не удалось распознать номер или GTIN'}</p>
      <button className="min-h-10 text-teal-900 underline" onClick={() => setQuery(null)}>Сбросить поиск</button>
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-slate-600" role="status">В списке · {found.length}</p>
      <select aria-label="Фильтр сборок" className="min-h-11 max-w-full rounded-xl border border-slate-200 bg-white px-3"
        value={filter} onChange={event => { setFilter(event.target.value); setLimit(30) }}>
        <option value="all">Все сборки</option><option value="mine">Мои</option><option value="free">Без сборщика</option>
        {Object.entries(states).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </div>
    {!found.length && <p className="rounded-2xl bg-white p-6 text-center text-slate-600">
      {query || filter !== 'all' ? 'Подходящих сборок нет.' : 'Здесь пока нет сборок.'}
    </p>}
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {found.slice(0, limit).map(row => <li key={row.id} className="min-w-0">
        <button className="flex h-full w-full flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-teal-600 focus-visible:outline-teal-700 [overflow-wrap:anywhere]"
          onClick={() => open(row.id)}>
          <span className="flex w-full flex-wrap items-center justify-between gap-1">
            <strong className="text-lg">{row.practice && 'Тренировка '}№{row.orderNumber}</strong>
            <span className={'rounded-full px-2.5 py-1 text-xs font-medium ' +
              (row.problem ? 'bg-amber-100 text-amber-950' : row.status === 'waiting' ? 'bg-slate-100 text-slate-700' : 'bg-teal-50 text-teal-900')}>
              {row.problem ? (row.problem.kind === 'damaged' ? 'Повреждение' : 'Код не читается') : states[row.status]}
            </span>
          </span>
          <span className="text-xs text-slate-500">{onecDate(row.createdAt)} МСК</span>
          <span className="mb-auto line-clamp-2">{row.products.map(item => item.title).join(' · ')}</span>
          <span className="mt-1 flex w-full flex-wrap justify-between gap-1 text-sm font-medium">
            <span className={row.owner?.id === user ? 'text-teal-800' : 'text-slate-600'}>
              {row.owner?.id === user ? 'У вас' : row.owner?.name ?? 'Свободно'}
            </span>
            <span className="tabular-nums">{row.picked} из {row.total} шт.</span>
          </span>
          <progress aria-label="Собрано" className="h-1.5 w-full overflow-hidden rounded-full accent-teal-700" value={row.picked} max={row.total || 1} />
        </button>
      </li>)}
    </ul>
    {found.length > limit && <button className={secondaryClass} onClick={() => setLimit(limit + 30)}>Показать ещё</button>}
  </div>
}

export function CodeJournal({ onDenied, alertError }: WorkAccess) {
  const [history, setHistory] = useState<WorkHistory | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function lookup(code: string) {
    if (busy) return
    setBusy(true)
    setHistory(null)
    setError('')
    try {
      setHistory(await request<WorkHistory>(endpoint + '/history', onDenied, { code }))
    } catch (e) {
      setError(errorMessage(e))
      alertError()
    } finally {
      setBusy(false)
    }
  }
  return <section className="mx-auto max-w-2xl space-y-4">
    <h2 className="text-xl font-semibold">Журнал упаковки</h2>
    <p className="text-slate-600">Считайте код с упаковки камерой, USB-сканером или вставьте его в поле. Здесь видны только учебные операции.</p>
    <CodeSearch journal submit={lookup} busy={busy} />
    {busy && <p role="status">Ищем операции…</p>}
    {error && <p role="alert" className="text-red-800">{error}</p>}
    {history && !history.events.length && <p role="status">Для этого кода операций нет.</p>}
    <ol className="divide-y divide-slate-200 rounded-2xl bg-white px-4 [overflow-wrap:anywhere]">
      {history?.events.map((entry, i) => <li key={i} className="space-y-1 py-4">
        <p className="font-semibold">{entry.label} · {entry.practice ? 'Тренировка' : 'Заказ'} №{entry.orderNumber}</p>
        <p>{entry.title} · <span className="font-mono">…{entry.tail}</span></p>
        <p className="text-sm text-slate-600">{onecDate(entry.time)} МСК · {entry.actor}</p>
      </li>)}
    </ol>
  </section>
}
