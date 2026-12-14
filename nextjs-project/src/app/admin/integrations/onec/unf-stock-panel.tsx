'use client'

import { useState } from 'react'
import Button from '@/components/ui/button'
import type { UnfReport, UnfRow } from '@/lib/unf-types'
import type { Control, Switches } from '@/lib/unf-work'
import { fieldClass, onecDate, onecJson, OnecLoadError, OnecPagination, useOnecData } from './onec-admin-ui'
import { UnfReadinessPanel } from './unf-readiness'

type OpenMapping = (preset: { query?: string; guid?: string }) => void

const filters = [
  { name: 'Все товары', match: () => true },
  { name: 'Расхождения', match: (row: UnfRow) => !!row.difference },
  { name: 'Без привязки', match: (row: UnfRow) => !row.site },
  { name: 'Новые', match: (row: UnfRow) => row.first_seen },
  { name: 'Требуют проверки', match: (row: UnfRow) => row.flags.length > 0 },
]
const pageSize = 30
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 })
const delta = new Intl.NumberFormat('ru-RU', { signDisplay: 'exceptZero', maximumFractionDigits: 6 })

function Metric({ name, value, comparison = false }: { name: string; value?: number | null; comparison?: boolean }) {
  return <div>
    <dt className="text-xs text-gray-600">{name}</dt>
    <dd className={`mt-1 text-base font-semibold tabular-nums ${comparison && value ? 'text-amber-800' : 'text-gray-900'}`}>
      {value == null ? '—' : (comparison ? delta : number).format(value)}
    </dd>
  </div>
}

function StockCard({ row, openProducts }: { row: UnfRow; openProducts: OpenMapping }) {
  const site = row.site
  return <article className="admin-card space-y-3 p-4 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold text-gray-900">{row.title ?? site?.title ?? 'Товар отсутствует в справочнике'}</h3>
          {row.first_seen && <span className="rounded-full bg-sky-100 px-2 py-1 text-xs font-medium text-sky-900">Новый</span>}
        </div>
        <p className="mt-1 text-xs text-gray-600">УНФ {row.sku || '—'} · Сайт {site ? site.sku || site.title : 'без привязки'} · GTIN {row.gtin ?? '—'}</p>
      </div>
      <div className="text-xs text-gray-600">Маркировка в УНФ
        <p className="mt-0.5 text-sm font-medium text-gray-900">{row.marking === 'НеМаркируется' ? 'Не маркируется' : row.marking || 'Не указана'}</p>
      </div>
    </div>
    <dl className="grid grid-cols-2 gap-3 rounded-lg bg-gray-50 p-3 sm:grid-cols-3 xl:grid-cols-6">
      <Metric name="На складе УНФ" value={row.physical} />
      <Metric name="Под заказы УНФ" value={row.allocated} />
      <Metric name="Резерв сайта" value={site?.reserved} />
      <Metric name="Расчётно свободно" value={row.estimated} />
      <Metric name="На сайте" value={site?.quantity} />
      <Metric name="Разница" value={row.difference} comparison />
    </dl>
    {site && <div className="space-y-1 text-xs text-gray-600">
      {site.legacy > 0 && <p className="font-medium text-amber-900">Старые заказы без подтверждённого резерва · {site.legacy} шт. Исключены из расчёта.</p>}
      <p>Резерв старше суток · {site.aged} шт. · В корзине администратора · {site.trashed} шт.</p>
      <p>Оплачено без подтверждения из 1С · {site.unexported} шт. · На проверке оплаты · {site.review} шт.</p>
    </div>}
    {row.flags.length > 0 && <ul className="flex flex-wrap gap-1.5" aria-label="Что проверить">
      {row.flags.map(flag => <li key={flag} className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">{flag}</li>)}
    </ul>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-xs text-gray-500">ID в 1С <span className="font-mono select-all">{row.guid}</span></p>
      {!site && row.title && <Button variant="secondary" size="sm" onClick={() => openProducts({ guid: row.guid })}>Подобрать товар сайта</Button>}
    </div>
  </article>
}

function StockList({ report, openProducts }: { report: UnfReport; openProducts: OpenMapping }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState(filters[0])
  const [page, setPage] = useState(1)
  const query = search.trim().toLowerCase()
  const hits = report.rows.filter(row => !query || [row.title, row.sku, row.guid, row.gtin, row.site?.sku, row.site?.title]
    .some(field => field?.toLowerCase().includes(query)))
  const rows = hits.filter(filter.match)
  return <>
    {report.missing.length > 0 && <details className="admin-card px-4 text-sm">
      <summary className="cursor-pointer py-3 font-medium text-amber-900">
        Товары из оплаченных заказов без привязки к УНФ · {report.missing.length}
      </summary>
      <ul className="divide-y divide-gray-100 border-t border-gray-100">
        {report.missing.map(item => <li key={item.productId} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">
            <p className="font-medium">{item.title}</p>
            <p className="text-xs text-gray-600">{item.sku || 'Без артикула'} · Заказов {item.orders} · {item.units} шт.</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => openProducts({ query: item.sku?.trim().length >= 2 ? item.sku.trim().slice(0, 120) : item.productId })}>Найти соответствие</Button>
        </li>)}
      </ul>
    </details>}
    <div className="space-y-3">
      <input className={fieldClass} type="search" aria-label="Поиск по складу" placeholder="Название, артикул, GTIN или ID в 1С" value={search}
        onChange={event => { setSearch(event.target.value); setPage(1) }} />
      <div className="flex flex-wrap gap-2" role="group" aria-label="Отбор товаров УНФ">
        {filters.map(option => <Button key={option.name} size="sm" aria-pressed={option === filter}
          variant={option === filter ? 'primary' : 'outline'} onClick={() => { setFilter(option); setPage(1) }}>
          {option.name} · {hits.filter(option.match).length}
        </Button>)}
      </div>
    </div>
    {!rows.length && <p role="status" className="py-4 text-gray-600">Товары не найдены.</p>}
    {rows.slice((page - 1) * pageSize, page * pageSize).map(row => <StockCard key={row.guid} row={row} openProducts={openProducts} />)}
    {rows.length > pageSize && <OnecPagination page={page} pageSize={pageSize} total={rows.length} loading={false} change={setPage} />}
  </>
}

const controlUrl = '/api/admin/integrations/onec/control?brand=inner'
const controls: [keyof Switches, string, string][] = [
  ['packing', 'Рабочее место сборщика', 'Доступ к сборке заказов и тренировкам.'],
  ['onec', 'Сверка с УНФ', 'При отключении остановятся сверка, отчёт и сборка.'],
  ['checking', 'Проверка кодов', 'Имитация ответа «Честного знака».'],
  ['fiscal', 'Продажи и возвраты', 'Учебные операции без отправки в кассу.'],
  ['alerts', 'Telegram и MAX', 'Реальные сообщения подключённым администраторам.'],
]

function PackingControls({ refreshStock }: { refreshStock: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const { data, error, loading, reload } = useOnecData<Control>(expanded ? controlUrl : null)
  async function toggle(key: keyof Switches) {
    if (!data || saving) return
    const enabled = !data[key]
    if (key === 'alerts' && enabled && !window.confirm('Включить реальные сообщения в Telegram и MAX для подключённых администраторов?')) return
    if (!enabled && (key === 'packing' || key === 'onec') && !window.confirm('Отключить сборку для всех сотрудников' +
      (key === 'onec' ? ' и остановить сверку с УНФ?' : '?'))) return
    setFailure('')
    setSaving(true)
    try {
      await onecJson<Control>(controlUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [key]: enabled }) })
      if (key === 'onec') refreshStock()
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'Ошибка сохранения')
    } finally {
      setSaving(false)
      reload()
    }
  }
  return <section className="admin-card p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className="min-h-10 font-semibold" aria-expanded={expanded} disabled={saving}
        onClick={() => { setFailure(''); setExpanded(!expanded) }}>Настройки сборки и уведомлений {expanded ? '−' : '+'}</button>
      <a className="font-medium text-teal-800 underline" href="/packing">К сборке заказов</a>
    </div>
    {expanded && <>
      {loading && <p role="status">Загрузка настроек…</p>}
      {error && <OnecLoadError error={error} retry={reload} />}
      {failure && <p role="alert" className="text-red-800">{failure}</p>}
      {data && <>
        <ul className="divide-y divide-gray-100">
          {controls.map(([key, label, note]) => <li key={key} className="flex items-center justify-between gap-3 py-3">
            <div><p className="font-medium">{label}</p><p className="text-xs text-gray-600">{note}</p></div>
            <button type="button" role="switch" aria-label={label} aria-checked={data[key]} disabled={saving}
              onClick={() => void toggle(key)} className={'min-h-10 min-w-20 rounded-full px-3 font-medium disabled:opacity-50 ' +
                (data[key] ? 'bg-teal-800 text-white' : 'bg-gray-100 text-gray-700')}>
              {data[key] ? 'Вкл' : 'Выкл'}
            </button>
          </li>)}
        </ul>
        <div className="mt-2 rounded-xl bg-gray-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">{data.alerts ? 'Уведомления включены' : 'Предпросмотр без отправки'}</p>
            <button className="min-h-9 underline" disabled={saving} onClick={reload}>Обновить настройки</button>
          </div>
          {!data.notices.length && <p className="text-gray-600">Уведомлений пока нет.</p>}
          <ul className="max-h-72 divide-y divide-gray-200 overflow-auto [overflow-wrap:anywhere]">
            {data.notices.map((notice, i) => <li key={i} className="py-2">
              <p>{notice.text}</p><p className="text-xs text-gray-600">{onecDate(notice.time)} МСК · {notice.status}</p>
            </li>)}
          </ul>
        </div>
      </>}
    </>}
  </section>
}

export function UnfStockPanel({ openProducts }: { openProducts: OpenMapping }) {
  const { data, loading, error, reload } = useOnecData<UnfReport>('/api/admin/integrations/onec/stock?brand=inner')
  return <section aria-label="Сверка склада" className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">УНФ ИП{data && ` · ${data.warehouse}`}</h2>
        {data && <p className="text-sm text-gray-600">Последняя успешная сверка · {onecDate(data.time)} МСК</p>}
      </div>
      <Button size="sm" variant="secondary" onClick={reload} disabled={loading}>Обновить отчёт</Button>
    </div>
    <PackingControls refreshStock={reload} />
    <p className="text-sm text-gray-600">При включённой сверке сервер проверяет склад каждый час. Остатки на сайте остаются без изменений. Разница показывает, на сколько расчётное количество больше или меньше остатка сайта. Прочерк означает, что данных для сравнения нет.</p>
    {loading && <p role="status">Загрузка отчёта…</p>}
    {error && <OnecLoadError error={error} retry={reload} />}
    {data && <>
      {(data.stale || data.status !== 'OK') && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        {data.stale ? 'Отчёт устарел.' : 'При последней сверке произошла ошибка.'} Проверьте подключение к УНФ и расписание на сервере.
        {data.status !== 'OK' && <span className="ml-2 break-all font-mono text-xs">{data.status}</span>}
      </p>}
      <UnfReadinessPanel periods={data.readiness ?? []} />
      <StockList report={data} openProducts={openProducts} />
    </>}
  </section>
}
