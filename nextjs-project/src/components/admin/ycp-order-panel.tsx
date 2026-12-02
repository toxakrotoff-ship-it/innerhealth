'use client'

import { useCallback, useEffect, useState } from 'react'
import type { AdminYcpSummary } from '@/lib/admin-order-navigation'

interface YcpDetail extends AdminYcpSummary {
  units: { productId: string; orderItemId: string; title: string }[]
  delivery?: {
    service_display_name?: string
    delivery_notes?: string
    address?: { pickup_point_id?: string; address?: string; locality?: string }
    delivery_date_interval?: { start_interval?: { date: string }; end_interval?: { date: string } }
  }
}

const stateLabels: Record<string, string> = {
  reserved: 'Ожидает оформления', placed: 'Оформлен', cancelled: 'Отменён', delivered: 'Доставка завершена',
}

export function YcpOrderPanel({ orderId }: { orderId: string }) {
  const [detail, setDetail] = useState<YcpDetail | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [codes, setCodes] = useState<Record<string, string>>({})
  const endpoint = `/api/admin/ycp/orders/${encodeURIComponent(orderId)}`
  const reload = useCallback(async () => {
    const response = await fetch(endpoint)
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Не удалось загрузить заказ Яндекса')
    setDetail(data)
  }, [endpoint])
  useEffect(() => { reload().catch(e => setError(e.message)) }, [reload])

  async function action(payload: unknown, success: string) {
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Не удалось выполнить действие')
      setMessage(success)
      setCodes({})
      await reload()
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка запроса') }
    finally { setBusy(false) }
  }

  return <section className="mt-4 space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 text-sm">
    <h4 className="font-semibold">Заказ из Яндекса</h4>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {message && <p role="status" className="text-green-800">{message}</p>}
    {!detail && !error && <p>Загрузка данных Яндекса…</p>}
    {detail && <>
      <p>№ {detail.externalOrderNumber ?? 'ещё не присвоен'} · {stateLabels[detail.state] ?? detail.state}</p>
      {detail.externalOrderId && <p className="break-all text-xs text-gray-500">ID Яндекса: {detail.externalOrderId}</p>}
      <p>{detail.paymentMethod === 'on_delivery' ? 'Оплата при получении' : detail.paymentMethod === 'online' ? 'Оплата через Яндекс' : 'Ожидает выбора оплаты'}</p>
      {detail.refundRequired && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 font-medium text-amber-900">
        Проверьте возврат оплаты в кабинете YCP: заказ отменён или выкуплен частично. Автоматический возврат через ЮKassa не выполняется.
      </p>}
      <p>Доставкой управляет Яндекс{detail.delivery?.service_display_name ? `: ${detail.delivery.service_display_name}` : ''}.</p>
      {detail.delivery?.address?.pickup_point_id && <p>ПВЗ: {detail.delivery.address.pickup_point_id}</p>}
      {detail.delivery?.delivery_date_interval && <p>Доставка: {detail.delivery.delivery_date_interval.start_interval?.date} — {detail.delivery.delivery_date_interval.end_interval?.date}</p>}
      {detail.delivery?.delivery_notes && <p>Комментарий: {detail.delivery.delivery_notes}</p>}
      <div className="flex flex-wrap gap-3">
        {detail.trackingUrl && <a href={detail.trackingUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">Отслеживание</a>}
        {detail.barcodeUrl && <a href={detail.barcodeUrl} target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">Этикетка</a>}
        <a href="https://merchants.yandex.ru/" target="_blank" rel="noopener noreferrer" className="text-indigo-700 underline">Кабинет Яндекса</a>
      </div>
      {detail.state === 'placed' && <>
        <details>
          <summary className="cursor-pointer font-medium">Коды «Честного знака» — по одному на единицу</summary>
          <div className="mt-3 space-y-3">
            {detail.units.map((unit, index) => <div key={unit.orderItemId} className="space-y-1">
              <label htmlFor={`ycp-code-${orderId}-${index}`} className="block">{unit.title} · единица {index + 1}</label>
              <p className="break-all text-xs text-gray-500">{unit.orderItemId}</p>
              <input id={`ycp-code-${orderId}-${index}`} value={codes[unit.orderItemId] ?? ''} onChange={e => setCodes(previous => ({ ...previous, [unit.orderItemId]: e.target.value }))}
                placeholder="Полный код с криптохвостом" className="w-full rounded-lg border border-gray-300 bg-white p-2" disabled={busy} />
              <button type="button" disabled={busy} className="text-xs text-indigo-700 underline disabled:opacity-50" onClick={() => {
                if (window.confirm('Снять ранее переданный код маркировки у этой единицы?')) void action({ action: 'marking-codes', items: [{ order_item_id: unit.orderItemId, marking_code: null }] }, 'Код снят в Яндексе')
              }}>Снять ранее переданный код</button>
            </div>)}
            <button type="button" disabled={busy || !Object.values(codes).some(Boolean)} className="rounded-lg bg-indigo-700 px-3 py-2 text-white disabled:opacity-50" onClick={() => void action({
              action: 'marking-codes', items: Object.entries(codes).filter(([, code]) => !!code).map(([order_item_id, marking_code]) => ({ order_item_id, marking_code })),
            }, 'Коды приняты Яндексом')}>Передать заполненные коды</button>
          </div>
        </details>
        <button type="button" disabled={busy} className="rounded-lg border border-red-300 px-3 py-2 text-red-800 disabled:opacity-50" onClick={() => {
          if (window.confirm('Отменить заказ в Яндексе и вернуть товары в доступный остаток? Для оплаченного заказа потребуется проверить возврат денег.')) void action({ action: 'cancel' }, 'Яндекс подтвердил отмену заказа')
        }}>Отменить заказ в Яндексе</button>
      </>}
    </>}
  </section>
}
