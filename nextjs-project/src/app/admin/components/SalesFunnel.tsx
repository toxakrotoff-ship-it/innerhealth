import type { ReactNode } from 'react'
import type { salesFunnel } from '@/lib/analytics/sales-funnel'

type Report = Awaited<ReturnType<typeof salesFunnel>>
const money = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽'
const percent = (value: number, base: number) => base ? (value / base * 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '%' : '—'

function Table({ columns, rows }: { columns: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm text-right tabular-nums">
        <thead><tr>{columns.map(name => (
          <th key={name} className="whitespace-nowrap px-3 py-2 first:text-left font-medium text-gray-500">{name}</th>
        ))}</tr></thead>
        <tbody>{rows.map((row, i) => (
          <tr key={i} className="border-t border-gray-100 hover:bg-gray-50">
            {row.map((value, j) => (
              <td key={j} className="px-3 py-2 whitespace-nowrap first:whitespace-normal first:min-w-44 first:text-left">{value}</td>
            ))}
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

function Segments({ data, title }: { data: Report['sources']; title: string }) {
  return <Table columns={[title, 'Визиты', 'Карточка', 'Корзина', 'Оформление', 'С оплатой', 'Конверсия', 'Сумма']}
    rows={[...data].sort((a, b) => b[1].visits - a[1].visits).map(([key, r]) =>
      [key, r.visits, r.views, r.carts, r.checkouts, r.paid, percent(r.paid, r.visits), money(r.revenue)])} />
}

function Diagnostics({ data, title }: { data: Report['checkout']['methods']; title: string }) {
  return <Table columns={[title, 'Сессии', 'Отправили заказ', 'Брошено', 'Оплачено', 'Доля оплат']}
    rows={[...data].sort((a, b) => b[1].count - a[1].count).map(([key, r]) =>
      [key, r.count, r.submitted, r.abandoned, r.paid, percent(r.paid, r.count)])} />
}

export function SalesFunnel({ report }: { report: Report }) {
  const { total, checkout } = report
  const stages: [string, number][] = [
    ['Визиты', total.visits], ['Добавили товар', total.carts],
    ['Открыли оформление', report.afterCart], ['Оплатили', report.paidAfterCart],
  ]
  const summary = checkout.total
  return (
    <section className="card min-w-0 space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-lg">Воронка продаж</h2>
        <span className="font-semibold text-emerald-800">Оплачено заказов — {report.paid} · {money(report.revenue)}</span>
      </div>
      <p className="text-sm text-gray-600">
        Заказы по дате создания, включая доставку. Оплата подтверждена в базе.
        Связано с визитами {total.paidOrders} из {report.paid}. Даты по Москве.
      </p>
      {!!report.robots && <details>
        <summary className="cursor-pointer text-sm">Исключено визитов роботов по User-Agent · {report.robots}</summary>
        <Table columns={['Канал входа', 'Визиты роботов']} rows={[...report.robotSources]} />
      </details>}
      {report.first ? <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {stages.map(([title, count], index) => {
            const prev = stages[index - 1]?.[1]
            return (
              <div key={title} className="rounded-xl bg-slate-50 p-4">
                <div className="text-sm text-gray-600">{title}</div>
                <div className="text-2xl font-semibold my-2">{count}</div>
                <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                  <div className="h-full bg-emerald-600" style={{ width: (100 * count / total.visits) + '%' }} />
                </div>
                <div className="mt-2 text-xs text-gray-600">{index
                  ? <>Прошли {percent(count, prev)} · не дошли {prev - count}</>
                  : <>С оплатой {percent(total.paid, total.visits)}</>}</div>
              </div>
            )
          })}
        </div>
        <p className="text-sm text-gray-600">
          Связанные визиты с {report.first.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} в выбранном периоде, история до 90 дней.
          Новый визит после 30 минут бездействия. Вверху шаги идут по порядку. В таблицах каждое действие
          считается один раз за визит, включая покупку из сохранённой корзины и добавление из каталога.
        </p>
        <Segments title="Канал входа" data={report.sources} />
        <Segments title="Устройство" data={report.platforms} />
      </> : <p className="rounded-lg bg-slate-50 p-3 text-sm">Связанных визитов за эти даты пока нет. По старым событиям нельзя достоверно восстановить канал покупки.</p>}
      <div className="space-y-3">
        <h3 className="font-semibold">Где прерывается оформление</h3>
        <p className="text-sm">Начали {summary.count} · отправили заказ {summary.submitted} · оплатили {summary.paid} · брошено {summary.abandoned}</p>
        {checkout.stops.size > 0 && <div className="flex gap-2 flex-wrap">
          {[...checkout.stops].sort((a, b) => b[1] - a[1]).map(([step, n]) => (
            <span key={step} className="rounded-md bg-amber-50 text-amber-900 text-sm px-3 py-1">{step} · {n}</span>
          ))}
        </div>}
        <p className="text-sm text-gray-600">Сессии оформления по дате начала. Одна сессия может охватывать несколько визитов.
          Для брошенных указан последний шаг. Ошибки и ожидание могут встречаться и у тех, кто в итоге оплатил.</p>
        {!!checkout.screens.size && <Diagnostics title="Ширина экрана" data={checkout.screens} />}
        {!!checkout.methods.size && <Diagnostics title="Последний способ" data={checkout.methods} />}
        {!!checkout.latency.length && <details>
          <summary className="cursor-pointer py-2 text-sm font-medium">Время ответа доставки с учётом ошибок</summary>
          <Table columns={['Этап', 'Замеры', 'Медиана, мс', '95-й процентиль, мс']}
            rows={checkout.latency.map(r => [r.stage, r.count, r.median, r.p95])} />
        </details>}
        {!!checkout.observations.size && <details>
          <summary className="cursor-pointer py-2 text-sm font-medium">Карта, выбор ПВЗ, тарифы и ошибки · {checkout.observations.size}</summary>
          <Diagnostics title="Событие в сессии" data={checkout.observations} />
        </details>}
      </div>
      {!!report.products.length && <details className="border-t border-gray-200 pt-4">
        <summary className="cursor-pointer font-semibold">Воронка по товарам · {report.products.length}</summary>
        <p className="text-sm text-gray-600 my-3">Цена и наличие на момент просмотра. Первые шаги по визитам, последний столбец по всем оплаченным заказам за период без подарков. Один заказ может содержать несколько товаров.</p>
        <Table columns={['Товар', 'Цена', 'Карточка', 'Из карточки в корзину', 'Нет в наличии', 'Предзаказ', 'Добавили', 'Оформление', 'Оплачено заказов']}
          rows={report.products.map(p => [p.title, !Number.isFinite(p.min) ? '—' : p.min === p.max ? money(p.min) : money(p.min) + '–' + money(p.max),
            report.first ? p.views : '—', percent(p.converted, p.views), ...[p.unavailable, p.preorder, p.carts, p.checkouts].map(value => report.first ? value : '—'), p.orders])} />
      </details>}
    </section>
  )
}
