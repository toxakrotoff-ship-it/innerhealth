'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import Button from '@/components/ui/button'
import { useAdminBrand } from '@/app/admin/context/admin-brand'
import { useAdminBasePath } from '@/app/admin/context/admin-base-path'
import { getBrandDefinitions, type BrandId } from '@/lib/brand/brand'
import { UnfStockPanel } from './unf-stock-panel'
import {
  ONEC_STATUS_LABELS, OnecStatusBadge, OnecLoadError, OnecPagination, fieldClass,
  onecDate, onecErrorLabel, onecJson, onecOrderLabel, onecOperationLabel, useOnecData,
  type OnecEventView, type OnecPage,
} from './onec-admin-ui'

export default function OnecExchangePage() {
  const brand = useAdminBrand()
  return <OnecDashboard key={brand} brand={brand} />
}

function OnecDashboard({ brand }: { brand: BrandId }) {
  const [tab, setTab] = useState<'events' | 'products' | 'stock'>('events')
  const [mapping, setMapping] = useState<{ query?: string; guid?: string }>({})
  function openProducts(preset: typeof mapping) {
    setMapping(preset)
    setTab('products')
  }
  return <div className="space-y-5">
    <div className="admin-page-header"><h1>Обмен с 1С</h1><p>{getBrandDefinitions().find(item => item.id === brand)?.label}. Витрину можно переключить в верхней панели.</p></div>
    <p className="text-sm text-gray-600">Отправка заказов в 1С пока отключена. События сохраняются в очереди.</p>
    <div role="tablist" aria-label="Разделы обмена с 1С" className="flex flex-wrap gap-2">
      <Button id="onec-events-tab" role="tab" aria-selected={tab === 'events'} aria-controls="onec-events-panel" variant={tab === 'events' ? 'primary' : 'secondary'} onClick={() => setTab('events')}>Очередь обмена</Button>
      <Button id="onec-products-tab" role="tab" aria-selected={tab === 'products'} aria-controls="onec-products-panel" variant={tab === 'products' ? 'primary' : 'secondary'} onClick={() => openProducts({})}>Соответствия товаров</Button>
      {brand === 'inner' && <Button id="onec-stock-tab" role="tab" aria-selected={tab === 'stock'} aria-controls="onec-stock-panel" variant={tab === 'stock' ? 'primary' : 'secondary'} onClick={() => setTab('stock')}>Сверка склада</Button>}
    </div>
    {tab === 'events' && <div id="onec-events-panel" role="tabpanel" aria-labelledby="onec-events-tab"><EventsPanel brand={brand} /></div>}
    {tab === 'products' && <div id="onec-products-panel" role="tabpanel" aria-labelledby="onec-products-tab"><ProductsPanel brand={brand} preset={mapping} /></div>}
    {tab === 'stock' && brand === 'inner' && <div id="onec-stock-panel" role="tabpanel" aria-labelledby="onec-stock-tab"><UnfStockPanel openProducts={openProducts} /></div>}
  </div>
}

function EventsPanel({ brand }: { brand: BrandId }) {
  const base = useAdminBasePath()
  const [status, setStatus] = useState('')
  const [order, setOrder] = useState('')
  const [filters, setFilters] = useState({ status: '', order: '' })
  const [page, setPage] = useState(1)
  const [filterError, setFilterError] = useState('')
  const params = new URLSearchParams({ brand, page: String(page), pageSize: '30' })
  if (filters.status) params.set('status', filters.status)
  if (filters.order) params.set('orderNumber', filters.order)
  const result = useOnecData<OnecPage<OnecEventView>>(`/api/admin/integrations/onec/events?${params}`)
  function apply(event: FormEvent) {
    event.preventDefault()
    const number = order.trim().replace(/^№\s*/, '')
    if (number && (!/^\d+$/.test(number) || Number(number) < 1 || Number(number) > 2147483647)) {
      setFilterError('Введите корректный номер заказа'); return
    }
    setFilterError(''); setFilters({ status, order: number }); setPage(1)
  }
  return <section className="admin-card p-4 space-y-4" aria-label="Очередь событий">
    <form onSubmit={apply} className="flex flex-wrap items-end gap-3">
      <label className="space-y-1 text-sm">Статус<select className={fieldClass} value={status} onChange={event => setStatus(event.target.value)}><option value="">Все статусы</option>{Object.entries(ONEC_STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="space-y-1 text-sm">Номер заказа<input className={fieldClass} value={order} onChange={event => setOrder(event.target.value)} placeholder="Например, 1234" maxLength={12} /></label>
      <Button type="submit" size="sm">Применить</Button>
      <Button type="button" size="sm" variant="secondary" onClick={() => { setStatus(''); setOrder(''); setFilters({ status: '', order: '' }); setFilterError(''); setPage(1) }}>Сбросить</Button>
      <Button type="button" size="sm" variant="secondary" onClick={result.reload} disabled={result.loading}>Обновить</Button>
    </form>
    {filterError && <p role="alert" className="text-sm text-red-700">{filterError}</p>}
    {result.error ? <OnecLoadError error={result.error} retry={result.reload} /> : <div className="admin-table-wrap overflow-x-auto"><table className="admin-table w-full min-w-[850px] text-sm">
      <thead><tr><th>Заказ</th><th>Статус</th><th>Попытки</th><th>Последняя ошибка</th><th>Следующая попытка</th><th>Создано, МСК</th></tr></thead>
      <tbody>{result.loading ? <tr><td colSpan={6} role="status">Загрузка…</td></tr> : !result.data?.items.length ? <tr><td colSpan={6}>Событий не найдено</td></tr> : result.data.items.map(item => <tr key={item.id}>
        <td><Link className="text-blue-700 underline" href={`/${base}/${brand}/integrations/onec/${encodeURIComponent(item.id)}`}>{onecOrderLabel(item)}</Link><p className="text-xs text-gray-500">{onecOperationLabel(item.eventType)}</p></td>
        <td><OnecStatusBadge status={item.status} />{item.needsReconciliation && <p className="mt-1 text-xs text-amber-800">Требуется сверка</p>}</td>
        <td>{item.attemptCount}<p className="text-xs text-gray-500">В цикле: {item.attemptsInCycle} / 5</p></td>
        <td className="max-w-[240px]">{onecErrorLabel(item.lastErrorCode)}</td><td>{item.status === 'PENDING' ? onecDate(item.nextAttemptAt) : '—'}</td><td>{onecDate(item.createdAt)}</td>
      </tr>)}</tbody>
    </table></div>}
    <OnecPagination page={page} total={result.data?.total ?? 0} loading={result.loading} change={setPage} />
  </section>
}

interface ProductOption { id: string; title: string; sku: string | null }
interface ProductLink { id: string; productId: string; externalId: string; product: { title: string; sku: string | null } }

function ProductsPanel({ brand, preset }: { brand: BrandId; preset: { query?: string; guid?: string } }) {
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState(preset.query ?? '')
  const [search, setSearch] = useState(preset.query ?? '')
  const [productId, setProductId] = useState('')
  const [externalId, setExternalId] = useState(preset.guid ?? '')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const links = useOnecData<OnecPage<ProductLink>>(`/api/admin/integrations/onec/products?${new URLSearchParams({ brand, page: String(page), pageSize: '30' })}`)
  const candidates = useOnecData<ProductOption[]>(search ? `/api/admin/integrations/onec/products/suggest?${new URLSearchParams({ brand, q: search })}` : null)
  async function save(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(''); setMessage('')
    try {
      await onecJson(`/api/admin/integrations/onec/products?brand=${brand}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productId, externalId: externalId.trim() }) })
      setMessage('Соответствие сохранено'); setExternalId(''); setProductId(''); setPage(1); links.reload()
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось сохранить соответствие') }
    finally { setSaving(false) }
  }
  return <section className="admin-card p-4 space-y-5" aria-label="Соответствия товаров">
    <h2 className="text-lg font-semibold">Добавить соответствие</h2>
    <form onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setProductId('') }} className="flex flex-wrap items-end gap-3">
      <label className="min-w-[220px] flex-1 space-y-1 text-sm">Название или артикул<input className={fieldClass} required minLength={2} maxLength={120} value={query} onChange={event => { setQuery(event.target.value); setProductId(''); setSearch('') }} /></label>
      <Button type="submit" size="sm">Найти товар</Button>
    </form>
    {candidates.error && <OnecLoadError error={candidates.error} retry={candidates.reload} />}
    {candidates.loading && <p role="status">Поиск товаров…</p>}
    {candidates.data?.length === 0 && <p>Товары не найдены</p>}
    <form onSubmit={event => void save(event)} className="flex flex-wrap items-end gap-3">
      <label className="min-w-[220px] flex-1 space-y-1 text-sm">Товар сайта<select className={fieldClass} value={productId} required disabled={!candidates.data?.length || candidates.loading || saving} onChange={event => setProductId(event.target.value)}><option value="">Выберите товар</option>{candidates.data?.map(item => <option key={item.id} value={item.id}>{item.title}{item.sku ? ` · ${item.sku}` : ''}</option>)}</select></label>
      <label className="min-w-[220px] flex-1 space-y-1 text-sm">ID товара в 1С<input className={fieldClass} required maxLength={128} value={externalId} disabled={saving} onChange={event => setExternalId(event.target.value)} /></label>
      <Button type="submit" size="sm" disabled={saving || !productId || !externalId.trim()}>{saving ? 'Сохранение…' : 'Сохранить соответствие'}</Button>
    </form>
    <p className="text-sm text-gray-600">Существующие соответствия не заменяются. Изменение связи требует отдельной проверки.</p>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}{message && <p role="status" className="text-sm text-green-800">{message}</p>}
    {links.error ? <OnecLoadError error={links.error} retry={links.reload} /> : <div className="admin-table-wrap overflow-x-auto"><table className="admin-table w-full min-w-[550px] text-sm"><thead><tr><th>Товар сайта</th><th>Артикул</th><th>ID товара в 1С</th></tr></thead><tbody>
      {links.loading ? <tr><td colSpan={3}>Загрузка…</td></tr> : !links.data?.items.length ? <tr><td colSpan={3}>Соответствий пока нет</td></tr> : links.data.items.map(item => <tr key={item.id}><td>{item.product.title}</td><td>{item.product.sku ?? '—'}</td><td className="break-all">{item.externalId}</td></tr>)}
    </tbody></table></div>}
    <OnecPagination page={page} total={links.data?.total ?? 0} loading={links.loading} change={setPage} />
  </section>
}
