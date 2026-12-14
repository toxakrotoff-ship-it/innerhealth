'use client'

import { signOut } from 'next-auth/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkQueue } from '@/lib/unf-work'
import { PackingDetail } from './packing-detail'
import { CodeJournal, QueueList } from './packing-search'
import {
  endpoint, errorMessage, inputClass, request, secondaryClass, submitClass, usePackingData, type WorkAccess,
} from './packing-data'

const tabs = { paid: 'Заказы', practice: 'Тренировки', journal: 'Журнал' }
type Tab = keyof typeof tabs

function PracticeForm({ products, open, onDenied, alertError }: WorkAccess & {
  products: WorkQueue['products']
  open: (id: string) => void
}) {
  const [productIds, setProductIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function create() {
    if (busy || !productIds.length) return
    setBusy(true)
    setError('')
    try {
      const result = await request<{ id: string }>(endpoint, onDenied, { productIds })
      open(result.id)
    } catch (e) {
      setError(errorMessage(e))
      alertError()
    } finally {
      setBusy(false)
    }
  }
  return <details className="mb-4 rounded-2xl border border-teal-200 bg-white px-4">
    <summary className="cursor-pointer py-4 font-semibold text-teal-900">Создать тренировку без покупателя</summary>
    {products.length ? <div className="space-y-3 pb-4">
      <p>Добавьте до пяти упаковок. Для нескольких штук выберите товар повторно.</p>
      <select aria-label="Добавить товар" className={inputClass} disabled={busy || productIds.length >= 5} value=""
        onChange={event => setProductIds([...productIds, event.target.value])}>
        <option value="" disabled>Выберите товар</option>
        {products.map(product => <option key={product.id} value={product.id}>{product.title} · {product.gtin}</option>)}
      </select>
      <ol className="divide-y divide-slate-100">
        {productIds.map((id, i) => <li key={i} className="flex items-center justify-between gap-2 [overflow-wrap:anywhere]">
          <span>{i + 1}. {products.find(item => item.id === id)?.title || 'Товар недоступен'}</span>
          <button className="min-h-11 text-red-800 underline" aria-label={`Удалить упаковку ${i + 1}`}
            disabled={busy} onClick={() => setProductIds(productIds.filter((_, j) => j !== i))}>Убрать</button>
        </li>)}
      </ol>
      {error && <p role="alert" className="text-red-800">{error}</p>}
      <button type="button" className={submitClass} onClick={create}
        disabled={busy || !productIds.length || productIds.some(id => !products.some(item => item.id === id))}>
        {busy ? 'Создание…' : `Начать тренировку · ${productIds.length} из 5`}
      </button>
    </div> : <p className="pb-4">Для тренировки нужны связанные с УНФ товары с GTIN.</p>}
  </details>
}

function Exit() {
  return <button className="min-h-11 px-2 font-medium text-teal-900 underline underline-offset-4"
    onClick={() => void signOut({ callbackUrl: '/login' })}>Выйти</button>
}

function PackingSession({ onDenied }: Pick<WorkAccess, 'onDenied'>) {
  const { data, error, reload } = usePackingData<WorkQueue>(endpoint, onDenied)
  const [tab, setTab] = useState<Tab>('paid')
  const [selected, setSelected] = useState('')
  const [sound, setSound] = useState(true)
  const context = useRef<AudioContext | null>(null)
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('order')
    if (id && id !== '.' && id !== '..') setSelected(id)
    return () => {
      void context.current?.close()
      context.current = null
    }
  }, [])
  function enableAudio() {
    if (!sound || !window.AudioContext) return
    try {
      context.current ??= new AudioContext()
      if (context.current.state === 'suspended') void context.current.resume().catch(() => {})
    } catch { /* Audio may be unavailable in embedded browsers. */ }
  }
  function alertError() {
    if (!sound) return
    try {
      navigator.vibrate?.([90, 60, 90])
      const audio = context.current
      if (!audio) return
      const tone = audio.createOscillator()
      const gain = audio.createGain()
      tone.frequency.value = 240
      gain.gain.value = 0.09
      tone.connect(gain).connect(audio.destination)
      tone.start()
      tone.stop(audio.currentTime + 0.2)
    } catch { /* Error text is always shown. */ }
  }
  function open(id: string) {
    setSelected(id)
    window.history.replaceState(window.history.state, '', id ? '/packing?order=' + encodeURIComponent(id) : '/packing')
    window.scrollTo?.(0, 0)
    if (!id) void reload()
  }
  const active = selected && data?.rows.find(row => row.id === selected)?.practice ? 'practice' : tab
  const access = { onDenied, alertError }
  return <main className="ym-hide-content min-h-screen bg-[#f4f7f6] text-sm text-slate-900"
    onPointerDownCapture={enableAudio} onKeyDownCapture={enableAudio}>
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <span aria-hidden className="grid h-11 w-11 place-items-center rounded-2xl bg-teal-900 text-lg font-semibold text-white">IH</span>
          <div><p className="text-xs font-medium uppercase tracking-widest text-teal-800">Inner Health</p>
            <h1 className="text-xl font-semibold tracking-tight">Сборка заказов</h1>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 [overflow-wrap:anywhere]">
          <span className="font-medium">{data?.me.name}</span>
          <button type="button" className="min-h-11 text-xs font-medium text-slate-700" aria-pressed={sound}
            onClick={() => setSound(!sound)}>Звук и вибрация · {sound ? 'вкл' : 'выкл'}</button>
          <Exit />
        </div>
      </div>
    </header>
    <div className={'mx-auto space-y-4 px-4 py-5 sm:px-6 ' + (selected ? 'max-w-2xl' : 'max-w-6xl')}>
      <p className="rounded-xl bg-teal-100 px-4 py-3 text-teal-950">
        <strong>Учебный режим.</strong> Проверка в «Честном знаке», продажи и возвраты имитируются. Заказы и остатки сайта не меняются.
      </p>
      {error && <div role="alert" className="space-y-3"><p>{error}</p>
        <button className={secondaryClass} onClick={reload}>Обновить</button></div>}
      {!data && !error && <p role="status">Загрузка очереди…</p>}
      {data && (!data.switches.packing || !data.switches.onec ? <p role="alert">Сборка отключена администратором.</p> :
        selected ? <>
          <button className="min-h-11 font-medium text-teal-900" onClick={() => { setTab(active); open('') }}>
            ← {active === 'practice' ? 'К тренировкам' : 'К очереди'}
          </button>
          <PackingDetail key={selected} id={selected} queue={data} {...access} />
        </> : <>
          <nav aria-label="Разделы сборки" className="grid grid-cols-3 gap-1 rounded-2xl bg-slate-200/70 p-1 sm:max-w-md">
            {(Object.keys(tabs) as Tab[]).map(key => <button key={key} aria-current={tab === key ? 'page' : undefined}
              onClick={() => setTab(key)}
              className={'min-h-11 rounded-xl px-1 text-xs font-medium sm:text-sm ' +
                (tab === key ? 'bg-white text-teal-900 shadow-sm' : 'text-slate-600 hover:text-slate-950')}>
              {tabs[key]}
            </button>)}
          </nav>
          {tab === 'journal' ? <CodeJournal {...access} /> : <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">{tab === 'practice' ? 'Тренировки' : 'Оплаченные заказы'}</h2>
              <button className="min-h-11 font-medium text-teal-900 underline underline-offset-4" onClick={reload}>Обновить</button>
            </div>
            {tab === 'practice' && <PracticeForm products={data.products} open={open} {...access} />}
            <QueueList key={tab} rows={data.rows.filter(row => row.practice === (tab === 'practice'))}
              user={data.me.id} open={open} alertError={alertError} />
          </>}
        </>)}
    </div>
  </main>
}

export function PackingClient() {
  const [denied, setDenied] = useState(false)
  const onDenied = useCallback(() => {
    setDenied(true)
    if (window.location.pathname === '/packing') window.history.replaceState(window.history.state, '', '/packing')
  }, [])
  if (denied) return <main className="mx-auto max-w-md space-y-4 p-6">
    <h1 role="alert" className="text-xl font-semibold">Доступ к сборке закрыт</h1>
    <p>Войдите заново или обратитесь к администратору.</p>
    <Exit />
  </main>
  return <PackingSession onDenied={onDenied} />
}
