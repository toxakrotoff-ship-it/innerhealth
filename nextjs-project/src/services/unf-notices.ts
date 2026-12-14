import 'server-only'
import { prisma } from '@/lib/prisma'
import { sendPackingMax } from '@/lib/max-notify'
import { sendPackingTelegram } from '@/lib/telegram-notify'
import { readUnfSnapshot } from './unf-stock.service'

export type Notice = { id: string; text: string; time: Date; practice?: boolean }
export const waitMs = 60 * 60 * 1000

async function candidates(since: Date, now: Date, onec: boolean) {
  const result: Notice[] = []
  const orders = await prisma.$queryRaw<{ id: string; number: number; paid: Date }[]>`
    SELECT o.id, o."orderNumber" AS number, coalesce(p.paid,o."createdAt") AS paid
    FROM "Order" o
    LEFT JOIN LATERAL (
      SELECT min(e."createdAt") AS paid FROM "OnecOutboxEvent" e
      WHERE e.brand='inner' AND e."sourceId"=o.id AND e."eventType"='ORDER_PAID'
    ) p ON TRUE
    WHERE o.brand='inner' AND o.status='paid' AND o."deletedAt" IS NULL
      AND coalesce(p.paid,o."createdAt") >= ${since}
      AND NOT EXISTS (SELECT 1 FROM "YcpCheckout" y WHERE y."orderId"=o.id)
      AND NOT EXISTS (SELECT 1 FROM "UnfWork" w WHERE w."sourceId"=o.id)
      AND NOT EXISTS (SELECT 1 FROM "UnfNotice" n WHERE n.id='late:' || o.id)`
  for (const o of orders) {
    result.push({ id: 'new:' + o.id, time: o.paid, text: 'Новый оплаченный заказ №' + o.number })
    const overdue = new Date(o.paid.getTime() + waitMs)
    if (overdue <= now) result.push({ id: 'late:' + o.id, time: overdue, text: 'Заказ №' + o.number + ' ждёт сборки больше часа' })
  }
  const errors = await prisma.unfTestEvent.findMany({
    where: { createdAt: { gte: since }, failure: { not: null } },
    select: { orderId: true, version: true, failure: true, createdAt: true,
      order: { select: { practice: true, number: true, source: { select: { orderNumber: true } } } } },
  })
  for (const e of errors) {
    result.push({ id: 'error:' + e.orderId + ':' + e.version, time: e.createdAt, practice: e.order.practice,
      text: (e.order.practice ? 'Тренировка №' : 'Заказ №') + (e.order.source?.orderNumber ?? e.order.number) + ' · ' + e.failure })
  }
  if (onec) {
    const report = await readUnfSnapshot().catch(() => null)
    if (report && !report.stale) for (const row of report.rows) {
      if (!row.site && row.first_seen && row.title) result.push({ id: 'product:' + row.guid,
        time: new Date(report.time), text: 'В УНФ новый товар без привязки · ' + row.title.replace(/[\r\n]/g, ' ').slice(0,100) })
    }
  }
  return result
}

// Commit a unique claim before contacting either channel. Lost delivery responses
// stay visible to the administrator and never cause a second automatic delivery.
export async function publishNotice(n: Notice) {
  const flags = await prisma.unfControl.findUnique({ where: { id: 'inner' } })
  const send = !n.practice && flags?.packing && flags.alerts && flags.alertsSince && n.time >= flags.alertsSince
  const text = 'Учебная сборка · ' + n.text
  const claim = await prisma.unfNotice.createMany({ data: [{ id: n.id, text,
    status: send ? 'Отправка начата' : 'Предпросмотр' }], skipDuplicates: true })
  if (!send || !claim.count) return claim.count
  const [tg, max] = await Promise.allSettled([sendPackingTelegram(text), sendPackingMax(text)])
  const status = [tg, max].map((r,i) => (i ? 'MAX ' : 'Telegram ') +
    (r.status === 'fulfilled' ? r.value + ' доставлено' : 'ошибка')).join(' · ')
  await prisma.unfNotice.update({ where: { id: n.id }, data: { status } })
  return 1
}

export async function scanNotices() {
  const config = await prisma.unfControl.findUnique({ where: { id: 'inner' } })
  if (!config?.packing) return { created: 0 }
  const now = new Date()
  const since = new Date(Math.max(config.createdAt.getTime(), now.getTime() - 7 * 86400000))
  const events = await candidates(since, now, config.onec)
  const existing = new Set((await prisma.unfNotice.findMany({
    where: { id: { in: events.map(e => e.id) } }, select: { id: true },
  })).map(n => n.id))
  let created = 0
  for (const event of events) if (!existing.has(event.id)) created += await publishNotice(event)
  return { created }
}
