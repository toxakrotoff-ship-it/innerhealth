import 'server-only'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import type { UnfReport, UnfRow } from '@/lib/unf-types'
import { readiness, type PilotLine } from './unf-catalog'

export class UnfError extends Error {
  constructor(message: string, public readonly status = 409) { super(message) }
}

const count = z.number().int().nonnegative()
const optionalText = z.string().nullish().transform(value => value ?? null)
const rowSchema = z.object({
  guid: z.uuid(), title: optionalText, sku: optionalText, gtin: optionalText, marking: optionalText,
  physical: count.nullable(), allocated: count, estimated: z.number().int().nullable(),
  difference: z.number().int().nullable(), flags: z.array(z.string()), first_seen: z.boolean().optional(),
  site: z.object({
    id: z.string().min(1), title: z.string(), sku: z.string().nullable(), quantity: z.number().int().nullable(),
    reserved: count, aged: count, legacy: count, trashed: count, unexported: count, review: count,
  }).nullable(),
})
const snapshotSchema = z.object({
  time: z.iso.datetime({ offset: true }), source: z.literal('УНФ ИП · OData'),
  warehouse: z.string(), rows: z.array(rowSchema).min(1),
})
const statusSchema = z.object({ status: z.string(), time: z.string() })

export async function readUnfSnapshot(): Promise<Omit<UnfReport, 'missing' | 'readiness'>> {
  const dir = process.env.UNF_SNAPSHOT_DIR || '/app/unf-reports'
  try {
    const [report, last] = await Promise.all([
      readFile(join(dir, 'latest.json'), 'utf8').then(data => snapshotSchema.parse(JSON.parse(data))),
      readFile(join(dir, 'status.json'), 'utf8').then(data => statusSchema.parse(JSON.parse(data))).catch(() => null),
    ])
    const age = Date.now() - Date.parse(report.time)
    const status = last?.time === report.time && last.status === 'OK' ? 'OK' : 'ERROR'
    const stale = status !== 'OK' || age > 2 * 3600_000 || age < -60_000
    return { time: report.time, warehouse: report.warehouse, rows: report.rows as UnfRow[], status, stale }
  } catch {
    throw new UnfError('Нет корректного отчёта УНФ. Проверьте серверную сверку и подключение каталога отчётов.', 503)
  }
}

export async function getUnfReport(): Promise<UnfReport> {
  const snapshot = await readUnfSnapshot()
  const missing = await prisma.$queryRaw<UnfReport['missing']>`
    SELECT p.id AS "productId", p.sku, p.title, count(DISTINCT o.id)::int AS orders, sum(i.quantity)::int AS units
    FROM "Order" o JOIN "OrderItem" i ON i."orderId" = o.id
    JOIN "Product" p ON p.id = i."productId" AND (p.brand = 'inner' OR p.brand IS NULL)
    WHERE o.brand = 'inner' AND o.status = 'paid' AND o."deletedAt" IS NULL
      AND EXISTS (SELECT 1 FROM "OnecOutboxEvent" e WHERE e.brand = o.brand AND e."sourceId" = o.id
        AND e."eventType" = 'ORDER_PAID' AND e.status <> 'SUCCEEDED')
      AND NOT EXISTS (SELECT 1 FROM "OnecProductLink" l WHERE l.brand = o.brand AND l."productId" = p.id)
    GROUP BY p.id, p.sku, p.title ORDER BY orders DESC, units DESC, p.id`
  const lines = await prisma.$queryRaw<PilotLine[]>`
    SELECT o.id, i."productId", p.title, p.sku, i.quantity, i."isGift" AS gift, l."externalId" AS guid,
           o."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '30 days' AS recent
    FROM "Order" o JOIN "OrderItem" i ON i."orderId" = o.id JOIN "Product" p ON p.id = i."productId"
    LEFT JOIN "OnecProductLink" l ON l.brand = o.brand AND l."productId" = p.id
    WHERE o.brand = 'inner' AND o.status = 'paid' AND o."deletedAt" IS NULL
      AND o."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '90 days'
      AND NOT EXISTS (SELECT 1 FROM "YcpCheckout" y WHERE y."orderId" = o.id)
      AND NOT EXISTS (SELECT 1 FROM "OrderItem" x JOIN "Product" f ON f.id = x."productId"
                      WHERE x."orderId" = o.id AND f.brand <> 'inner')`
  const failures = await prisma.$queryRaw<{ reason: string; recent: boolean; count: number }[]>`
    SELECT e.failure AS reason, e."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '30 days' AS recent,
           count(*)::int AS count
    FROM "UnfTestEvent" e JOIN "UnfWork" w ON w.id = e."orderId" LEFT JOIN "Order" o ON o.id = w."sourceId"
    WHERE (w.practice OR o.brand = 'inner') AND e.failure IS NOT NULL
      AND e."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '90 days'
    GROUP BY 1, 2`
  return { ...snapshot, missing, readiness: readiness(lines, snapshot.rows, snapshot.stale, failures) }
}
