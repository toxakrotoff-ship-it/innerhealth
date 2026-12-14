'use client'

import { onecDate } from '@/app/admin/integrations/onec/onec-admin-ui'
import Button from '@/components/ui/button'
import type { CheckResult, UnfAction, UnfPacking } from '@/lib/unf-types'

type Line = UnfPacking['items'][number]
type Submit = (action: UnfAction) => void

export const checkLabels: Record<CheckResult, string> = {
  success: 'Код подтверждён',
  invalid: 'Код недействителен',
  sold: 'Уже продано',
  offline: 'Нет связи',
  timeout: 'Ответ не получен',
}

export function canScan(item: Line) {
  return item.gtin && !item.issue && (item.mode === 'marked' || item.mode === 'review')
}

export function PackingHistory({ packing, scanId }: { packing: UnfPacking; scanId?: string }) {
  const events = scanId ? packing.history.filter(event => event.scanId === scanId) : packing.history
  if (!events.length) return null
  return <details className="text-xs text-gray-600">
    <summary className="cursor-pointer py-2 font-medium">{scanId ? 'История упаковки' : 'История сборки'} · {events.length}</summary>
    <ol className="max-h-64 divide-y divide-gray-100 overflow-auto rounded-lg bg-white px-2 [overflow-wrap:anywhere]">
      {events.map(event => {
        const item = packing.items.find(line => line.id === event.itemId)
        return <li key={event.version} className="space-y-1 py-2">
          <p className="text-gray-800">{event.label}</p>
          {!scanId && item && <p>{item.title}{event.tail && <span className="font-mono"> · …{event.tail}</span>}</p>}
          <p>№{event.version} · {onecDate(event.time)} МСК{event.actor && ` · ${event.actor}`}</p>
          {event.operationId && <p className="font-mono">ID {event.operationId}</p>}
        </li>
      })}
    </ol>
  </details>
}

function OrdinaryPicker({ line, disabled, stale, submit }: { line: Line; disabled: boolean; stale: boolean; submit: Submit }) {
  const locked = disabled || stale || !!line.issue
  const change = (quantity: number) => submit({ action: 'pick', itemId: line.id, quantity })
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
    <div className="flex items-center gap-3">
      <Button type="button" variant="outline" size="icon" aria-label={`Убрать штуку · ${line.title}`}
        disabled={locked || line.picked < 1} onClick={() => change(line.picked - 1)}>−</Button>
      <span className="font-medium tabular-nums">{line.picked} шт.</span>
      <Button type="button" variant="outline" size="icon" aria-label={`Добавить штуку · ${line.title}`}
        disabled={locked || line.picked >= line.quantity} onClick={() => change(line.picked + 1)}>+</Button>
    </div>
    <button type="button" disabled={disabled} className="min-h-10 text-xs font-medium text-indigo-700 underline disabled:opacity-50"
      onClick={() => {
        if (!line.picked || window.confirm('Сбросить количество в учебной сборке и перейти к сканированию?')) {
          submit({ action: 'ordinary', itemId: line.id, enabled: false })
        }
      }}>Вернуть к сканированию</button>
  </div>
}

interface LinesProps {
  packing: UnfPacking
  disabled: boolean
  checking: boolean
  fiscal: boolean
  submit: Submit
  replace: (scanId: string) => void
}

export function PackingLines({ packing, disabled, checking, fiscal, submit, replace }: LinesProps) {
  const { items, stage, stale } = packing
  const open = stage === 'open'
  const sold = stage === 'sold' || stage === 'partial'
  return <ul className="space-y-2">
    {items.map(item => <li key={item.id} className="space-y-2 rounded-lg border border-gray-200 bg-white p-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <p className="min-w-0 flex-1 basis-36 font-medium">
          {item.isGift && <span className="mr-2 inline-block rounded-full bg-violet-100 px-2 py-0.5 text-xs text-violet-900">Подарок</span>}
          {item.title}
        </p>
        <span className="text-xs tabular-nums text-gray-600">Собрано {item.picked} из {item.quantity}</span>
      </div>
      <p className="text-xs text-gray-600">{item.sku || 'Без артикула'} · GTIN {item.gtin || '—'}</p>
      {item.issue && <p className="text-amber-900">{item.issue}</p>}
      {item.mode === 'blocked' && !item.issue && <p className="text-amber-900">Уточните данные товара в УНФ.</p>}
      {item.mode === 'marked' && <p className="text-xs text-gray-600">Маркировка в УНФ · {item.marking}</p>}
      {open && item.mode === 'review' && !item.issue && <div className="space-y-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
        <p>Маркировка в УНФ не настроена. {item.scans.length
          ? 'В учебной сборке используются коды упаковок.'
          : 'Проверьте упаковку. Для товара без кода подтвердите ручной подсчёт.'}</p>
        {!item.scans.length && <Button type="button" size="sm" variant="outline" disabled={disabled || stale}
          onClick={() => submit({ action: 'ordinary', itemId: item.id, enabled: true })}>Обычный товар</Button>}
      </div>}
      {item.mode === 'ordinary' && <>
        <p className="text-xs text-gray-600">Обычный товар · ручной подсчёт</p>
        {open && <OrdinaryPicker line={item} disabled={disabled} stale={stale} submit={submit} />}
        {sold && item.returned < item.picked && <Button type="button" variant="secondary" size="sm" disabled={disabled || !fiscal}
          onClick={() => submit({ action: 'return', itemId: item.id })}>Вернуть 1 шт.</Button>}
      </>}
      {item.returned > 0 && <p className="text-xs font-medium text-indigo-800">Возвращено {item.returned} из {item.quantity}</p>}
      {item.scans.map((entry, index) => <div key={entry.id} className="border-t border-gray-100 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono text-xs">№{index + 1} · …{entry.tail}</span>
          <span className={`text-xs font-medium ${entry.returned ? 'text-indigo-800' : entry.result === 'success' ? 'text-emerald-800' : 'text-amber-900'}`}>
            {entry.returned ? 'Возвращено' : checkLabels[entry.result]}
          </span>
        </div>
        {open && <div className="mt-1 flex flex-wrap items-center gap-2">
          {entry.result === 'timeout' ? <Button type="button" size="sm" disabled={disabled || !checking}
            onClick={() => submit({ action: 'reconcile', scanId: entry.id })}>Сверить результат</Button> : <>
            {entry.result === 'offline' && <Button type="button" size="sm" disabled={disabled || !checking || stale || !!item.issue}
              onClick={() => submit({ action: 'retry', scanId: entry.id })}>Повторить проверку</Button>}
            {canScan(item) && <Button type="button" variant="secondary" size="sm" disabled={disabled || !checking || stale}
              onClick={() => replace(entry.id)}>Заменить код</Button>}
            <button type="button" disabled={disabled}
              aria-label={`Снять код ${index + 1} · ${item.title}`}
              className="min-h-10 px-2 text-xs font-medium text-indigo-700 underline disabled:opacity-50"
              onClick={() => submit({ action: 'remove', scanId: entry.id })}>Снять код</button>
          </>}
        </div>}
        {sold && !entry.returned && <Button type="button" variant="secondary" size="sm" disabled={disabled || !fiscal}
          onClick={() => submit({ action: 'return', itemId: item.id, scanId: entry.id })}>Вернуть упаковку</Button>}
        <PackingHistory packing={packing} scanId={entry.id} />
      </div>)}
    </li>)}
  </ul>
}
