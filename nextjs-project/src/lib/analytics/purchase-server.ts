import 'server-only'
import type { Prisma } from '@prisma/client'
import { fetch as mpFetch } from 'undici'
import { prisma } from '@/lib/prisma'
import { METRIKA_COUNTER_ID_BY_BRAND } from './metrika-config'

const HOUR = 3_600_000
const mpToken = () => process.env.METRIKA_MP_ENABLED === '1' && process.env.METRIKA_MP_TOKEN?.trim()

// Called under the Order row lock, after a verified payment and successful stock reservation.
// A second callback, including one after a manual status reset, cannot re-arm a purchase.
export async function recordConfirmedPurchase(
  tx: Prisma.TransactionClient, orderId: string, total: number, capturedAt?: Date
) {
  const confirmedAt = new Date()
  const capture = capturedAt && Number.isFinite(capturedAt.getTime()) && capturedAt <= confirmedAt
    ? capturedAt : null
  const serverReady = Boolean(mpToken() && capture && capture.getTime() > confirmedAt.getTime() - 12 * HOUR)
  await tx.$executeRaw`
    INSERT INTO "StorePurchase" ("orderId", "confirmedAt", "capturedAt", "total", "state")
    VALUES (${orderId}, ${confirmedAt}, ${capture}, ${total}, 'browser')
    ON CONFLICT ("orderId") DO UPDATE SET
      "confirmedAt" = EXCLUDED."confirmedAt", "capturedAt" = EXCLUDED."capturedAt", "total" = EXCLUDED."total",
      "state" = CASE WHEN ${serverReady} AND "StorePurchase"."clientId" IS NOT NULL THEN 'queued' ELSE 'browser' END
    WHERE "StorePurchase"."state" = 'waiting' AND "StorePurchase"."confirmedAt" IS NULL
  `
}

// The status endpoint has verified the browser's payment proof before reaching this function.
// Legacy orders created before the migration have no row. A stale browser is not allowed to
// re-issue historical purchases, and an already queued event can never take the browser path.
export async function claimBrowserPurchase(orderId: string): Promise<boolean> {
  const since = new Date(Date.now() - 86400000)
  const result = await prisma.$executeRaw`
    INSERT INTO "StorePurchase" ("orderId", "state", "claimedAt")
    SELECT o.id, 'browser_claimed', CURRENT_TIMESTAMP FROM "Order" o
    WHERE o.id = ${orderId} AND o.brand = 'inner' AND o."yookassaPaymentId" IS NOT NULL
      AND o."deletedAt" IS NULL AND o.status IN ('paid','completed')
      AND NOT EXISTS (SELECT 1 FROM "YcpCheckout" y WHERE y."orderId" = o.id)
      AND (o."createdAt" >= ${since} OR EXISTS (
        SELECT 1 FROM "StorePurchase" p WHERE p."orderId" = o.id AND p."confirmedAt" >= ${since}
      ))
    ON CONFLICT ("orderId") DO UPDATE SET
      "state" = 'browser_claimed', "claimedAt" = EXCLUDED."claimedAt"
    WHERE "StorePurchase"."state" = 'browser' AND "StorePurchase"."claimedAt" IS NULL
  `
  return result === 1
}

type Purchase = {
  orderId: string; clientId: string | null; capturedAt: Date | null; total: number | null
  order: { items: { productId: string; price: number; quantity: number }[] }
}

export function purchaseBatch(purchase: Purchase, now: number) {
  const { clientId, capturedAt, total, order, orderId } = purchase
  if (!clientId || !/^\d{1,20}$/.test(clientId) || !capturedAt || !Number.isFinite(capturedAt.getTime())
    || now - capturedAt.getTime() >= 12 * HOUR || capturedAt.getTime() > now
    || total == null || !Number.isFinite(total) || total <= 0 || !order.items.length) return null
  const event = {
    dl: 'https://innerhealth.ru/cart', cid: clientId, et: String(Math.floor(capturedAt.getTime() / 1000)),
    t: 'event',
  }
  // Mirror the browser goal and ecommerce transaction in one exclusive attempt.
  // MP requires separate lines for ea and pa. Only the transaction carries revenue.
  const goal = new URLSearchParams({
    ...event, ea: 'purchase', params: JSON.stringify({ orderId }),
  })
  const ecommerce = new URLSearchParams({
    ...event, pa: 'purchase', ti: orderId, tr: total.toFixed(2), cu: 'RUB',
  })
  order.items.forEach((item, index) => {
    const key = 'pr' + (index + 1)
    ecommerce.set(key + 'id', item.productId)
    ecommerce.set(key + 'pr', item.price.toFixed(2))
    ecommerce.set(key + 'qt', String(item.quantity))
  })
  // A trailing newline would add an empty hit and invalidate the entire batch.
  return [goal, ecommerce].join('\n')
}

export async function dispatchPurchases() {
  const token = mpToken()
  const now = Date.now()
  // The counter identifier has no value beyond the event window. Do not retain it on dead carts.
  await prisma.storePurchase.updateMany({
    where: { clientId: { not: null }, OR: [
      { confirmedAt: { lt: new Date(now - 12 * HOUR) } },
      { confirmedAt: null, createdAt: { lt: new Date(now - 24 * HOUR) } },
    ] }, data: { clientId: null },
  })
  if (!token) return { enabled: false, checked: 0 }

  const rows = await prisma.storePurchase.findMany({
    where: {
      state: 'queued',
      order: { brand: 'inner', status: { in: ['paid', 'completed'] }, deletedAt: null, ycpCheckout: null, yookassaPaymentId: { not: null } },
    },
    orderBy: { confirmedAt: 'asc' }, take: 3,
    select: {
      orderId: true, clientId: true, capturedAt: true, total: true,
      order: { select: { items: { where: { isGift: false }, select: { productId: true, price: true, quantity: true } } } },
    },
  })
  for (const row of rows) {
    const batch = purchaseBatch(row, Date.now())
    const claimed = await prisma.storePurchase.updateMany({
      where: { orderId: row.orderId, state: 'queued', claimedAt: null },
      data: { state: batch ? 'sending' : 'expired', claimedAt: new Date() },
    })
    if (!batch || !claimed.count) continue
    // Never replay ambiguous timeouts. A successful HTTP response still requires reconciliation.
    let state = 'uncertain'
    try {
      const common = new URLSearchParams({ tid: String(METRIKA_COUNTER_ID_BY_BRAND.inner), ms: token })
      // MP requires ms in the query. Keep the URL out of the Next.js fetch tracer.
      const response = await mpFetch('https://mc.yandex.ru/collect/?' + common, {
        method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: batch,
        signal: AbortSignal.timeout(3500), redirect: 'error', cache: 'no-store',
      })
      if (response.status === 200) {
        if ((await response.text()).trim() === '<!-- OK -->') state = 'accepted'
      } else {
        if (response.status === 400) state = 'rejected'
        await response.body?.cancel()
      }
    } catch { /* No token, full URL or third-party error body in the log. */ }
    await prisma.storePurchase.updateMany({
      where: { orderId: row.orderId, state: 'sending' }, data: { state, clientId: null },
    })
  }
  return { enabled: true, checked: rows.length }
}
