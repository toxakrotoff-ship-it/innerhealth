'use client'

import { useState } from 'react'
import type { UnfReadiness } from '@/lib/unf-types'

function Coverage({ name, count, base, color }: { name: string; count: number; base: number; color: string }) {
  const percent = base ? Math.round(count / base * 1000) / 10 : null
  return <div className="space-y-1.5">
    <p className="text-xs text-gray-600">{name}</p>
    <div className="flex flex-wrap items-baseline justify-between gap-1 tabular-nums">
      <span className="text-lg font-semibold">{count} из {base}</span>
      <span className="text-sm text-gray-600">{percent == null ? '—' : `${percent.toLocaleString('ru-RU')} %`}</span>
    </div>
    <div className="h-1.5 overflow-hidden rounded-full bg-gray-100">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${percent ?? 0}%` }} />
    </div>
  </div>
}

export function UnfReadinessPanel({ periods }: { periods: UnfReadiness[] }) {
  const [days, setDays] = useState(30)
  const current = periods.find(period => period.days === days) ?? periods[0]
  if (!current) return null
  const { total, pilot, ready, linked, gifts, gains, blockers, failures } = current

  return <section aria-label="Готовность заказов" className="admin-card space-y-4 p-4 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-gray-900">Готовность к тестовой сборке</h3>
      <div role="group" aria-label="Период оценки" className="flex gap-1 rounded-lg bg-gray-100 p-1">
        {periods.map(period => <button key={period.days} type="button" aria-pressed={period === current}
          className={`rounded-md px-3 py-2 text-sm font-medium ${period === current ? 'bg-white text-indigo-800 shadow-sm' : 'text-gray-600'}`}
          onClick={() => setDays(period.days)}>{period.days} дней</button>)}
      </div>
    </div>
    <div className="grid gap-4 sm:grid-cols-3">
      <Coverage name="Хотя бы один товар привязан" count={pilot} base={total} color="bg-sky-500" />
      <Coverage name="В пилоте · все товары привязаны" count={linked} base={pilot} color="bg-indigo-500" />
      <Coverage name="В пилоте · готовы без ручной проверки" count={ready} base={pilot} color="bg-emerald-600" />
    </div>
    <p className="text-xs leading-relaxed text-gray-600">
      Всего оплаченных заказов Inner Health без Яндекса · {total}. В пилоте · {pilot}, из них с подарками · {gifts}.
      {' '}В пилот входят заказы хотя бы с одной привязкой. Для готовности нужны свежая сверка и подходящие карточки всех товаров, включая подарки.
    </p>
    {!pilot && <p role="status">За этот период нет заказов с привязкой к УНФ.</p>}
    <div key={current.days} className="divide-y divide-gray-100 border-t border-gray-100">
      {blockers.length > 0 && <details>
        <summary className="cursor-pointer py-3 font-medium text-amber-900">Что мешает сборке · {blockers.length}</summary>
        <ul className="mb-3 space-y-2">
          {blockers.map((blocker, index) => <li key={index} className="flex flex-wrap justify-between gap-x-2">
            <div className="min-w-0 flex-1 basis-52">
              <p>{blocker.title}{blocker.sku && <span className="text-xs text-gray-500"> · {blocker.sku}</span>}</p>
              <p className="text-xs text-amber-800">{blocker.reason}</p>
            </div>
            <span className="text-gray-600">Заказов · {blocker.orders}</span>
          </li>)}
        </ul>
      </details>}
      {gains.length > 0 && <details>
        <summary className="cursor-pointer py-3 font-medium text-indigo-800">Какие привязки дадут больше полных заказов</summary>
        <p className="mb-2 text-xs text-gray-600">Варианты рассчитаны отдельно для заказов пилота. Числа не складываются. Сама привязка не подтверждает готовность маркировки.</p>
        <ul className="mb-3 space-y-2">
          {gains.map((option, index) => <li key={index} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="min-w-0 flex-1 basis-52">{option.titles.join(' + ')}</span>
            <span className="font-medium tabular-nums text-indigo-800">Заказов +{option.extraOrders}</span>
          </li>)}
        </ul>
      </details>}
      <details>
        <summary className="cursor-pointer pt-3 font-medium text-gray-700">Ошибки учебных операций · {failures.reduce((sum, item) => sum + item.count, 0)}</summary>
        {failures.length ? <ul className="mt-2 space-y-1">
          {failures.map(item => <li className="flex justify-between gap-2" key={item.reason}><span>{item.reason}</span><span>{item.count}</span></li>)}
        </ul> : <p className="mt-2 text-xs text-gray-600">За этот период ошибок нет.</p>}
      </details>
    </div>
  </section>
}
