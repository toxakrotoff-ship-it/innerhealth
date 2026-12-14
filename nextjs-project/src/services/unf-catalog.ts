import { validGtin } from '@/lib/unf-code'
import type { UnfReadiness, UnfRow } from '@/lib/unf-types'

const blockingFlags = new Set([
  'ИЗМЕНИЛСЯ GTIN', 'ПРОВЕРИТЬ GTIN', 'НЕТ В КАТАЛОГЕ УНФ', 'ПРОВЕРИТЬ ШТРИХКОД',
  'РАСХОЖДЕНИЕ РЕГИСТРОВ ИЛИ НЕЦЕЛЫЙ ОСТАТОК', 'ПРОВЕРИТЬ ЕДИНИЦЫ И ХАРАКТЕРИСТИКИ',
])

// Keep packing and the report on the same conservative training rules.
export function trainingCatalog(rows: UnfRow[]) {
  const catalog = new Map(rows.map(row => [row.guid.toLowerCase(), row]))
  const counts = new Map<string, number>()
  for (const { gtin } of rows) if (gtin) counts.set(gtin, (counts.get(gtin) ?? 0) + 1)

  return (productId: string, guid?: string | null) => {
    const row = guid ? catalog.get(guid.toLowerCase()) : undefined
    const gtin = row?.gtin ?? null
    const marking = row?.marking ?? null
    let issue = null
    if (!guid) issue = 'Нет привязки к 1С'
    else if (!row || row.site?.id !== productId) issue = 'Проверьте привязку и дождитесь сверки'
    else if (!gtin || !validGtin(gtin)) issue = 'Нет корректного GTIN в УНФ'
    else if (counts.get(gtin) !== 1) issue = 'GTIN совпадает у нескольких товаров'
    else if (row.flags.some(flag => blockingFlags.has(flag))) issue = 'Проверьте карточку товара в УНФ'
    else if (!marking || !['НеМаркируется', 'Бакалея', 'БакалейнаяПродукция'].includes(marking)) {
      issue = 'Вид маркировки не определён или не поддерживается. Проверьте в УНФ'
    }
    const mode = issue ? 'blocked' as const : marking === 'НеМаркируется' ? 'review' as const : 'marked' as const
    return { gtin, marking, mode, issue }
  }
}

export interface PilotLine {
  id: string
  productId: string
  title: string
  sku: string | null
  guid: string | null
  gift: boolean
  recent: boolean
  quantity: number
}

type Gains = UnfReadiness['gains']

function opportunities(groups: Map<string, number>, titles: Map<string, string>): Gains {
  const singles = new Map<string, number>()
  const pairs = new Map<string, string[]>()
  for (const [key, count] of groups) {
    const ids: string[] = JSON.parse(key)
    if (ids.length === 1) singles.set(ids[0], count)
    else pairs.set(key, ids)
  }
  // A pair covers orders missing either member alone as well as those missing both.
  // Among pairs never seen together, only the two strongest singles can be optimal.
  const top = [...singles].sort((a,b) => b[1] - a[1]).slice(0, 2).map(([id]) => id).sort()
  if (top.length === 2) pairs.set(JSON.stringify(top), top)
  const options = [...singles].map(([id, extraOrders]) => ({ titles: [titles.get(id)!], extraOrders }))
  for (const [key, ids] of pairs) options.push({
    titles: ids.map(id => titles.get(id)!),
    extraOrders: ids.reduce((sum, id) => sum + (singles.get(id) ?? 0), groups.get(key) ?? 0),
  })
  return options.sort((a,b) => b.extraOrders - a.extraOrders || a.titles.length - b.titles.length).slice(0,10)
}

export function readiness(lines: PilotLine[], rows: UnfRow[], stale: boolean,
  failures: { reason: string; recent: boolean; count: number }[]): UnfReadiness[] {
  const classify = trainingCatalog(rows)
  return [30, 90].map(days => {
    const orders = new Map<string, PilotLine[]>()
    for (const line of lines) {
      if (days === 30 && !line.recent) continue
      const items = orders.get(line.id) ?? []
      items.push(line)
      orders.set(line.id, items)
    }
    const titles = new Map<string, string>()
    const blockers = new Map<string, UnfReadiness['blockers'][number]>()
    const missingGroups = new Map<string, number>()
    let pilot = 0, linked = 0, ready = 0, gifts = 0
    for (const items of orders.values()) {
      if (!items.some(i => i.guid)) continue
      pilot++
      if (items.some(i => i.gift)) gifts++
      const missing = new Set<string>()
      const reasons = new Set<string>()
      for (const { productId, guid, title, sku, quantity } of items) {
        if (!guid) {
          missing.add(productId)
          titles.set(productId, title)
        }
        const card = classify(productId, guid)
        const reason = quantity <= 0 ? 'Проверьте количество' :
          card.issue ?? (card.mode === 'review' ? 'Подтвердите вид маркировки' : null)
        if (!reason) continue
        const key = JSON.stringify([productId, reason])
        if (reasons.has(key)) continue
        reasons.add(key)
        const entry = blockers.get(key) ?? { title, sku, reason, orders: 0 }
        entry.orders++
        blockers.set(key, entry)
      }
      if (!missing.size) linked++
      else if (missing.size <= 2) {
        const key = JSON.stringify([...missing].sort())
        missingGroups.set(key, (missingGroups.get(key) ?? 0) + 1)
      }
      if (!reasons.size && !stale) ready++
    }
    const errors = new Map<string, number>()
    for (const { reason, recent, count } of failures) {
      if (days === 90 || recent) errors.set(reason, (errors.get(reason) ?? 0) + count)
    }
    return { days, total: orders.size, pilot, linked, ready, gifts,
      blockers: [...blockers.values()].sort((a,b) => b.orders - a.orders).slice(0,20),
      gains: opportunities(missingGroups, titles),
      failures: [...errors].map(([reason, count]) => ({ reason, count })),
    }
  })
}
