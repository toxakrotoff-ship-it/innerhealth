import 'server-only'
import type { Prisma } from '@prisma/client'
import type { BrandId } from '@/lib/brand/brand'
import type { AnalyticsEventInput } from './analytics-event-schema'
import { channels } from './visit'
import { prisma } from '@/lib/prisma'

export function salesTouches(event: AnalyticsEventInput, brand: BrandId, now: Date): Prisma.SalesTouchCreateManyInput[] {
  const { type, meta, sessionId } = event
  if (!sessionId || !/^v1-[a-f0-9-]{36}$/.test(sessionId) || !meta) return []
  const step = type === 'CLICK' && meta.kind === 'cart_drawer' ? meta.cartAction : type
  if (type === 'CLICK') {
    if (step !== 'CART_DRAWER_OPEN' && step !== 'CART_DRAWER_CLOSE' && step !== 'CART_DRAWER_CHECKOUT') return []
  } else if (!['PAGE_VIEW', 'CART_ADD', 'PRODUCT_VIEW', 'CHECKOUT_START'].includes(type)) return []
  const channel = typeof meta.channel === 'string' && Object.hasOwn(channels, meta.channel) ? meta.channel : 'unknown'
  const device = typeof meta.deviceType === 'string' && ['desktop', 'mobile', 'tablet'].includes(meta.deviceType) ? meta.deviceType : 'unknown'
  const occurredAt = Math.abs(event.occurredAt.getTime() - now.getTime()) < 600_000 ? event.occurredAt : now
  const base = { brand, visit: sessionId, channel, device, occurredAt, step: String(step) }
  if (type === 'PAGE_VIEW' || type === 'CLICK') return [base]
  const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
  if (type === 'CHECKOUT_START') {
    const ids = Array.isArray(meta.productIds) ? meta.productIds.slice(0, 50).filter(validId) : []
    return ids.length ? [...new Set(ids)].map(productId => ({ ...base, productId })) : [base]
  }
  if (!validId(meta.productId)) return []
  const price = typeof meta.price === 'number' && Number.isFinite(meta.price) && meta.price >= 0 ? meta.price : null
  const availability = typeof meta.availability === 'string' && ['available', 'preorder', 'unavailable'].includes(meta.availability)
    ? meta.availability : null
  return [{ ...base, productId: meta.productId, price, availability }]
}

let nextExpiryCheck = 0

export async function recordSalesTouches(events: AnalyticsEventInput[], brand: BrandId, isBot = false) {
  const now = new Date()
  const data = events.flatMap(event => salesTouches(event, brand, now))
  if (!data.length) return
  await prisma.salesTouch.createMany({ data: data.map(row => ({ ...row, isBot })) })
  // The aggregate job is optional. Keep the same limit on sites without it.
  if (now.getTime() >= nextExpiryCheck) {
    nextExpiryCheck = now.getTime() + 86400000
    await prisma.salesTouch.deleteMany({ where: { occurredAt: { lt: new Date(now.getTime() - 90 * 86400000) } } })
      .catch(() => { nextExpiryCheck = now.getTime() + 3600000 })
  }
}
