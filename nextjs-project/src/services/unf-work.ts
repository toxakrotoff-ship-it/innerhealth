import 'server-only'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { parseUnfCode } from '@/lib/unf-code'
import type { WorkHistory, WorkQueue, WorkRow } from '@/lib/unf-work'
import { personSelect, staff, staffFilter } from '@/lib/packing-access'
import { trainingCatalog } from './unf-catalog'
import { checkWork } from './unf-control'
import { readUnfSnapshot, UnfError } from './unf-stock.service'
import type { Prisma } from '@prisma/client'

export const eligibleOrder = {
  brand: 'inner', status: 'paid', deletedAt: null, ycpCheckout: null,
  items: { none: { product: { brand: { not: 'inner' } } } },
} satisfies Prisma.OrderWhereInput
export const lineSelect = {
  id: true, quantity: true, productId: true, isGift: true,
  product: { select: { title: true, sku: true, brand: true } },
}
export const practiceLines = z.array(z.object({
  id: z.string(), productId: z.string(), quantity: z.number().int().positive(), isGift: z.boolean(),
  product: z.object({ title: z.string(), sku: z.string().nullable(), brand: z.literal('inner') }),
}))
export function issue(work?: { problemItem: string | null; problemKind: string | null } | null) {
  return work?.problemItem && (work.problemKind === 'damaged' || work.problemKind === 'unreadable')
    ? { itemId: work.problemItem, kind: work.problemKind } as const : null
}

async function products() {
  const { rows, stale } = await readUnfSnapshot()
  const classify = trainingCatalog(rows)
  const links = await prisma.onecProductLink.findMany({ where: { brand: 'inner', product: { OR: [{brand:'inner'}, {brand:null}] } },
    select: { productId: true, externalId: true, product: { select: { title: true, sku: true } } } })
  const linked = links.map(l => ({ id: l.productId, ...l.product, ...classify(l.productId, l.externalId) }))
  return { stale, linked }
}

export async function newPractice(body: unknown) {
  await checkWork()
  const data = z.strictObject({ productIds: z.array(z.string().min(1).max(200)).min(1).max(5) }).safeParse(body)
  if (!data.success) throw new UnfError('Выберите от одной до пяти единиц', 400)
  const { stale, linked } = await products()
  if (stale) throw new UnfError('Сверка устарела')
  const ids = data.data.productIds
  const practiceItems = [...new Set(ids)].map(productId => {
    const card = linked.find(p => p.id === productId)
    if (!card || card.issue) throw new UnfError('Проверьте карточку и привязку товара')
    return { id: randomUUID(), productId, quantity: ids.filter(i => i === productId).length, isGift: false,
      product: { title: card.title, sku: card.sku, brand: 'inner' } }
  })
  return prisma.unfWork.create({ data: { id: 'practice-' + randomUUID(), practice: true, practiceItems }, select: { id: true } })
}

const summary = {
  id: true, number: true, createdAt: true, practiceItems: true, ownerId: true, problemItem: true, problemKind: true,
  lines: { select: { picked: true } }, scans: { select: { result: true } },
  events: { select: { stage: true }, orderBy: { version: 'desc' }, take: 1 },
} satisfies Prisma.UnfWorkSelect
type Summary = Prisma.UnfWorkGetPayload<{ select: typeof summary }>

function progress(work: Summary | null, owner: WorkRow['owner']): WorkRow['status'] {
  const stage = work?.events[0]?.stage
  if (stage === 'cancelled' || stage === 'returned') return stage
  if (stage === 'sold' || stage === 'partial') return 'sold'
  if (stage === 'pending' || work?.problemItem || work?.scans.some(s => s.result !== 'success')) return 'problem'
  if (stage === 'packed') return 'packed'
  return owner ? 'packing' : 'waiting'
}

export async function workQueue(userId: string): Promise<WorkQueue> {
  const switches = await checkWork()
  const { linked, stale } = await products()
  const catalog = new Map(linked.map(c => [c.id, c]))
  const people = await prisma.user.findMany({ where: { ...staffFilter, mustChangePassword: false }, select: personSelect })
  const me = people.find(p => p.id === userId)
  if (!me) throw new UnfError('Нет доступа', 403)
  const team = new Map(people.map(p => [p.id, staff(p)]))
  const orders = await prisma.order.findMany({ where: eligibleOrder, orderBy: { createdAt: 'desc' },
    select: { id: true, orderNumber: true, createdAt: true, items: { select: lineSelect }, unfWork: { select: summary } } })
  const practice = await prisma.unfWork.findMany({ where: { practice: true }, orderBy: { createdAt: 'desc' }, select: summary })
  const describe = (work: Summary | null, order?: typeof orders[number]): WorkRow => {
    const items = order?.items ?? practiceLines.parse(work?.practiceItems)
    const owner = team.get(work?.ownerId ?? '') ?? null
    return { id: order?.id ?? work!.id, orderNumber: order?.orderNumber ?? work!.number, practice: !order,
      createdAt: (order?.createdAt ?? work!.createdAt).toISOString(), status: progress(work, owner),
      owner, problem: issue(work), total: items.reduce((n,i) => n + i.quantity, 0),
      picked: work ? work.lines.reduce((n,i) => n + i.picked, work.scans.length) : 0,
      products: items.map(i => ({ title: i.product.title, sku: i.product.sku, gtin: catalog.get(i.productId)?.gtin ?? null })) }
  }
  return { me: staff(me), admin: me.role === 'ADMIN', staff: [...team.values()], switches,
    rows: [...orders.map(o => describe(o.unfWork, o)), ...practice.map(w => describe(w))],
    products: stale ? [] : linked.flatMap(p => !p.issue && p.gtin ? [{ id: p.id, title: p.title, gtin: p.gtin }] : []) }
}

export async function workHistory(body: unknown): Promise<WorkHistory> {
  await checkWork()
  const data = z.strictObject({ code: z.string().max(256) }).safeParse(body)
  const parsed = data.success && parseUnfCode(data.data.code)
  if (!parsed) throw new UnfError('Нужен полный Data Matrix', 400)
  const events = await prisma.unfTestEvent.findMany({
    where: { fingerprint: parsed.fingerprint, order: { OR: [{ practice: true }, { source: eligibleOrder }] } },
    select: { createdAt: true, label: true, actor: true, title: true, tail: true,
      order: { select: { number: true, practice: true, source: { select: { orderNumber: true } } } } },
    orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
  })
  return { events: events.map(e => ({ orderNumber: e.order.source?.orderNumber ?? e.order.number, practice: e.order.practice,
    time: e.createdAt.toISOString(), actor: e.actor ?? 'Сотрудник', label: e.label, title: e.title ?? '', tail: e.tail ?? '' })) }
}
