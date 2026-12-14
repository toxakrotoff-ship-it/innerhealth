'use client'

import { useEffect, useRef, useState } from 'react'
import { UnfCamera } from '@/components/admin/unf-camera'
import Button from '@/components/ui/button'
import type { CheckResult, UnfAction, UnfPacking } from '@/lib/unf-types'
import { canScan, checkLabels, PackingHistory, PackingLines } from './unf-packing-lines'
type SaleScenario = Extract<UnfAction, { action: 'sell' }>['scenario']
const stageLabels: Record<UnfPacking['stage'], string> = {
  open: 'Сборка', packed: 'Собрано', pending: 'Продажа ожидает сверки', sold: 'Продано',
  partial: 'Частичный возврат', returned: 'Всё возвращено', cancelled: 'Сборка отменена',
}

function actionMessage(action: UnfAction) {
  switch (action.action) {
    case 'scan':
    case 'replace':
      if (action.scenario !== 'success') return checkLabels[action.scenario]
      return action.action === 'replace' ? 'Код заменён' : 'Код добавлен'
    case 'remove': return 'Код снят'
    case 'retry':
    case 'reconcile': return 'Проверка пройдена'
    case 'ordinary': return action.enabled ? 'Включён ручной подсчёт' : 'Можно сканировать'
    case 'pick': return 'Количество сохранено'
    case 'finish': return 'Тестовая сборка завершена'
    case 'reopen': return 'Сборка снова открыта'
    case 'cancel': return 'Тестовая сборка отменена'
    case 'return': return 'Учебный возврат оформлен'
    case 'sell':
      if (action.scenario === 'offline') return 'Нет связи. Повторите учебную продажу.'
      if (action.scenario === 'timeout') return 'Ответ не получен. Сверьте результат продажи.'
      return 'Учебная продажа завершена'
    case 'resolve': return 'Учебная продажа подтверждена'
  }
}

interface WorkspaceProps {
  packing: UnfPacking
  reload: () => void
  send: (action: UnfAction) => Promise<void>
  alertError: () => void
  checking: boolean
  fiscal: boolean
  hasProblem: boolean
  saving: boolean
}

export function PackingWorkspace({ packing, reload, send, alertError, checking, fiscal, hasProblem, saving }: WorkspaceProps) {
  const [selectedId, setSelectedId] = useState('')
  const [camera, setCamera] = useState(false)
  const [scenario, setScenario] = useState<CheckResult>('success')
  const [sale, setSale] = useState<SaleScenario>('success')
  const [replacementId, setReplacementId] = useState<string | null>(null)
  const busy = saving
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const pending = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const { items, stale, stage } = packing
  const available = items.filter(item => canScan(item) && item.scans.length < item.quantity)
  const replacing = items.find(item => item.scans.some(scan => scan.id === replacementId))
  const original = replacing?.scans.find(scan => scan.id === replacementId)
  const target = replacing ?? available.find(item => item.id === selectedId) ?? available[0]
  const locked = !checking || stale || stage !== 'open'
  const count = items.reduce((n, item) => n + item.picked, 0)
  const total = items.reduce((n, item) => n + item.quantity, 0)
  const scans = items.flatMap(item => item.scans)
  const confirmed = scans.filter(scan => scan.result === 'success').length
  const expected = items.reduce((n, item) => n + (item.mode === 'marked' || item.scans.length ? item.quantity : 0), 0)
  const review = items.filter(item => item.issue || item.mode === 'blocked' || (item.mode === 'review' && !item.scans.length)
    || item.scans.some(scan => scan.result !== 'success')).length
  const awaitingCheck = scans.some(scan => scan.result === 'timeout')
  const targetId = target?.id
  const controlsDisabled = busy || camera || !!replacing

  useEffect(() => {
    if (!busy && !camera && !locked) input.current?.focus({ preventScroll: !replacementId })
  }, [busy, camera, locked, targetId, replacementId])

  useEffect(() => {
    if (!camera) return
    const stop = () => setCamera(false)
    document.addEventListener('visibilitychange', stop)
    return () => document.removeEventListener('visibilitychange', stop)
  }, [camera])

  async function submit(action: UnfAction) {
    if (pending.current) return
    pending.current = true
    setError('')
    setMessage('')
    setCamera(false)
    if (input.current) input.current.value = ''
    try {
      await send(action)
      setReplacementId(null)
      setScenario('success')
      setSale('success')
      if ('scenario' in action && action.scenario !== 'success') {
        setError(actionMessage(action))
        alertError()
      } else setMessage(actionMessage(action))
    } catch (e) {
      alertError()
      setError(e instanceof Error ? e.message : 'Ошибка сохранения. Обновите сборку.')
    } finally {
      pending.current = false
    }
  }

  function scan(code: string) {
    if (locked || !target || !code) return
    void submit(original ? { action: 'replace', scanId: original.id, code, scenario }
      : { action: 'scan', itemId: target.id, code, scenario })
  }

  function replace(scanId: string | null) {
    setError('')
    setMessage('')
    setCamera(false)
    setScenario('success')
    if (input.current) input.current.value = ''
    setReplacementId(scanId)
  }

  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium">№{packing.orderNumber} · {stageLabels[stage]}</p>
      <button type="button" disabled={busy} onClick={reload} className="font-medium text-indigo-700 underline disabled:opacity-50">Обновить сборку</button>
    </div>
    <dl className="flex flex-wrap gap-2 text-xs tabular-nums">
      <div className="min-w-24 flex-1 rounded-lg bg-white p-2"><dt>Собрано, шт.</dt><dd className="mt-1 text-base font-semibold">{count} из {total}</dd></div>
      <div className="min-w-24 flex-1 rounded-lg bg-white p-2"><dt>Коды подтверждены</dt><dd className="mt-1 text-base font-semibold">{confirmed} из {expected}</dd></div>
      <div className="min-w-24 flex-1 rounded-lg bg-white p-2"><dt>Строк на проверке</dt><dd className="mt-1 text-base font-semibold">{review}</dd></div>
    </dl>
    <div className="h-1.5 overflow-hidden rounded-full bg-gray-200">
      <div className="h-full bg-emerald-600" style={{ width: `${total ? Math.min(100, 100 * count / total) : 0}%` }} />
    </div>
    {stale && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900">Данные УНФ устарели. Дождитесь новой сверки и обновите сборку.</p>}
    {!locked && target && <div className="space-y-2">
      {original ? <div className="space-y-1 rounded-lg bg-amber-50 p-3 text-amber-900">
        <p className="font-medium">Замена упаковки …{original.tail} · {target.title}</p>
        <p className="text-xs">Отсканируйте новый код. При ошибке ввода прежний останется в сборке.</p>
        <button type="button" disabled={busy} onClick={() => replace(null)} className="min-h-9 text-xs font-medium underline">Отменить замену</button>
      </div> : <label className="block font-medium">Сканируемый товар
        <select className="mt-1 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-2 py-2 text-base" value={target.id} disabled={busy || camera}
          onChange={event => { setSelectedId(event.target.value); setError(''); setMessage(''); if (input.current) input.current.value = '' }}>
          {available.map(item => <option key={item.id} value={item.id}>{item.title} · {item.sku} · {item.scans.length} из {item.quantity}</option>)}
        </select>
      </label>}
      <label className="block text-xs text-gray-700">Учебный ответ при проверке кода
        <select value={scenario} disabled={busy || camera} onChange={event => setScenario(event.target.value as CheckResult)}
          className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-base">
          {Object.entries(checkLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <p className="text-xs text-gray-600">GTIN {target.gtin}</p>
      {camera ? <UnfCamera onCode={scan} onClose={() => setCamera(false)} /> :
        <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); scan(input.current?.value ?? '') }}>
          <input ref={input} type="text" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-label="Код Data Matrix"
            placeholder="Data Matrix · сканер или вставка" className="ym-disable-keys ym-hide-content w-full min-w-0 flex-1 basis-56 rounded-lg border border-gray-300 bg-white px-3 py-2 text-base"
            required disabled={busy}
            onKeyDown={event => {
              if (event.ctrlKey && event.code === 'BracketRight') {
                event.preventDefault()
                event.currentTarget.setRangeText('\u001d', event.currentTarget.selectionStart ?? 0, event.currentTarget.selectionEnd ?? 0, 'end')
              }
            }} />
          <Button type="submit" disabled={busy}>{original ? 'Сохранить замену' : 'Добавить код'}</Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => setCamera(true)}>Камера</Button>
        </form>}
    </div>}
    {busy && <p role="status">Сохранение…</p>}
    {error && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-amber-900 [overflow-wrap:anywhere]">{error}</p>}
    {message && <p role="status" className="text-emerald-800">{message}</p>}
    <PackingLines packing={packing} disabled={controlsDisabled} checking={checking} fiscal={fiscal} submit={submit} replace={replace} />
    {stage === 'open' && <>
      {awaitingCheck && <p className="text-xs text-amber-900">Сначала сверьте результат проверки кода. До сверки нельзя отменить сборку или снять этот код.</p>}
      {!stale && !packing.canFinish && !awaitingCheck && <p className="text-xs text-gray-600">Для завершения соберите все позиции, включая подарки, и подтвердите каждый код.</p>}
      <Button type="button" disabled={controlsDisabled || stale || !checking || hasProblem || !packing.canFinish} onClick={() => void submit({ action: 'finish' })}>Завершить тестовую сборку</Button>
    </>}
    {stage === 'packed' && <div className="space-y-2">
      {!hasProblem && !stale && !packing.canSell && <p className="text-xs text-amber-900">Проверьте состав заказа. Откройте сборку для исправления и завершите её повторно.</p>}
      <label className="block text-xs text-gray-700">Учебный ответ при продаже
        <select className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-base"
          value={sale} disabled={busy || !checking || !fiscal || hasProblem || !packing.canSell || stale} onChange={event => setSale(event.target.value as SaleScenario)}>
          <option value="success">Успешная продажа</option>
          <option value="offline">Нет связи</option>
          <option value="timeout">Ответ не получен</option>
        </select>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !checking || !fiscal || hasProblem || stale || !packing.canSell} onClick={() => void submit({ action: 'sell', scenario: sale })}>Имитировать продажу</Button>
        <Button variant="secondary" type="button" disabled={busy} onClick={() => void submit({ action: 'reopen' })}>Открыть для исправления</Button>
      </div>
    </div>}
    {(stage === 'open' || stage === 'packed') && <button type="button" disabled={controlsDisabled || awaitingCheck}
      className="block min-h-10 text-xs font-medium text-red-800 underline disabled:opacity-50" onClick={() => {
        if (window.confirm('Отменить учебную сборку? Открыть её заново будет нельзя. Заказ на сайте не изменится.')) {
          void submit({ action: 'cancel' })
        }
      }}>Отменить тестовую сборку</button>}
    {stage === 'pending' && <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-900">
      <p>Статус продажи неизвестен. Повторная отправка заблокирована.</p>
      <Button type="button" disabled={busy || !fiscal} onClick={() => void submit({ action: 'resolve' })}>Сверить результат продажи</Button>
    </div>}
    <PackingHistory packing={packing} />
  </>
}
