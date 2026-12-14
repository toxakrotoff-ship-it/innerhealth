'use client'

import { useState } from 'react'
import { PackingWorkspace } from '@/components/admin/unf-packing-workspace'
import type { Problem, WorkCommand, WorkDetail, WorkQueue } from '@/lib/unf-work'
import {
  endpoint, errorMessage, inputClass, secondaryClass, submitClass, usePackingData, type WorkAccess,
} from './packing-data'

type DetailProps = WorkAccess & {
  id: string
  queue: Pick<WorkQueue, 'admin' | 'me' | 'staff'>
}

const problemNames = { damaged: 'Повреждена упаковка', unreadable: 'Код не читается' }

function Ownership({ detail, queue, saving, execute }: {
  detail: WorkDetail
  queue: DetailProps['queue']
  saving: boolean
  execute: (command: WorkCommand) => void
}) {
  const [userId, setUserId] = useState('')
  const { owner } = detail
  const mine = owner?.id === queue.me.id
  const candidates = queue.staff.filter(user => user.id !== owner?.id)
  const recipient = candidates.find(user => user.id === userId)
  if (detail.stage === 'cancelled' || detail.stage === 'returned') {
    return <p>{detail.stage === 'cancelled' ? 'Сборка отменена' : 'Все позиции возвращены'}</p>
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium">{!owner ? 'Свободно' : mine ? 'В работе у вас' : `В работе · ${owner.name}`}</p>
      {!owner && <button type="button" disabled={saving} className={submitClass}
        onClick={() => execute({ action: 'claim' })}>Взять в работу</button>}
      {owner && (mine || queue.admin) && <button type="button" disabled={saving} className={secondaryClass}
        onClick={() => execute({ action: 'release' })}>Освободить сборку</button>}
    </div>
    {owner && (mine || queue.admin) && !!candidates.length && <div className="flex flex-wrap gap-2">
      <select aria-label="Передать сотруднику" disabled={saving} className={inputClass + ' flex-1 basis-44'}
        value={recipient?.id ?? ''} onChange={event => setUserId(event.target.value)}>
        <option value="">Выберите сотрудника</option>
        {candidates.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
      </select>
      <button type="button" className={secondaryClass} disabled={!recipient || saving}
        onClick={() => recipient && execute({ action: 'transfer', userId: recipient.id })}>Передать</button>
    </div>}
  </div>
}

function ProblemForm({ detail, mine, saving, execute }: {
  detail: WorkDetail
  mine: boolean
  saving: boolean
  execute: (command: WorkCommand) => void
}) {
  const [itemId, setItemId] = useState('')
  const [kind, setKind] = useState<Problem['kind']>('damaged')
  const { items, problem, stage } = detail
  if (!['open', 'packed'].includes(stage)) return null
  if (problem) return <div role="alert" className="space-y-2 rounded-xl bg-amber-50 p-3 text-amber-950">
    <p className="font-semibold">{problemNames[problem.kind]} · {items.find(item => item.id === problem.itemId)?.title || 'Позиция недоступна'}</p>
    <p>Завершение сборки и учебная продажа заблокированы. Проверьте товар и при необходимости замените упаковку.</p>
    {mine && <button type="button" className={secondaryClass} disabled={saving} onClick={() => execute({ action: 'fix' })}>Проблема решена</button>}
  </div>
  if (!mine) return null
  const selected = items.find(item => item.id === itemId)
  return <details className="rounded-xl border border-amber-200 bg-amber-50 px-3 text-amber-950">
    <summary className="cursor-pointer py-3 font-medium">Повреждение или нечитаемый код</summary>
    <div className="space-y-2 pb-3">
      <select className={inputClass} aria-label="Проблемная позиция" disabled={saving} value={selected?.id ?? ''}
        onChange={event => setItemId(event.target.value)}>
        <option value="">Выберите товар</option>
        {items.map((item, i) => <option key={item.id} value={item.id}>{i + 1}. {item.title}{item.isGift ? ' · Подарок' : ''}</option>)}
      </select>
      <select className={inputClass} aria-label="Вид проблемы" disabled={saving} value={kind}
        onChange={event => setKind(event.target.value as Problem['kind'])}>
        {Object.entries(problemNames).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select>
      <button type="button" className={secondaryClass} disabled={saving || !selected}
        onClick={() => selected && execute({ action: 'problem', itemId: selected.id, kind })}>Отметить проблему</button>
    </div>
  </details>
}

export function PackingDetail({ id, queue, onDenied, alertError }: DetailProps) {
  const { data, error, saving, update, reload } = usePackingData<WorkDetail>(`${endpoint}/${encodeURIComponent(id)}`, onDenied)
  const [actionError, setActionError] = useState('')
  if (error) return <div role="alert" className="space-y-3"><p>{error}</p>
    <button className={secondaryClass} onClick={reload}>Загрузить снова</button></div>
  if (!data) return <p role="status">Загрузка сборки…</p>
  const { owner, problem, switches, version } = data
  const mine = owner?.id === queue.me.id
  const execute = async (command: WorkCommand) => {
    setActionError('')
    try {
      await update({ ...command, version })
    } catch (e) {
      setActionError(errorMessage(e))
      alertError()
    }
  }
  return <section aria-label="Учебная сборка" className="space-y-4 [overflow-wrap:anywhere]">
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      <h2 className="text-xl font-semibold">{data.practice ? 'Тренировка' : 'Заказ'} №{data.orderNumber}</h2>
      <Ownership key={owner?.id} detail={data} queue={queue} saving={saving} execute={execute} />
      {actionError && <p role="alert" className="text-red-800">{actionError}</p>}
      <ProblemForm detail={data} mine={mine} saving={saving} execute={execute} />
      {!mine && <ul className="divide-y divide-slate-100">
        {data.items.map(item => <li key={item.id} className="flex items-start justify-between gap-2 py-2">
          <span>{item.title}{item.isGift && ' · Подарок'}</span><span className="shrink-0 tabular-nums">{item.picked} из {item.quantity}</span>
        </li>)}
      </ul>}
    </div>
    {mine && <div className="space-y-3 rounded-2xl bg-slate-100 p-3 sm:p-5">
      {!switches.checking && <p className="text-amber-900">Администратор отключил учебную проверку кодов.</p>}
      {!switches.fiscal && <p className="text-amber-900">Администратор отключил учебные продажи и возвраты.</p>}
      <PackingWorkspace key={String(switches.checking)} packing={data} saving={saving}
        checking={switches.checking} fiscal={switches.fiscal} hasProblem={!!problem}
        send={action => { setActionError(''); return update({ ...action, version }) }}
        reload={() => { setActionError(''); void reload() }} alertError={alertError} />
    </div>}
  </section>
}
