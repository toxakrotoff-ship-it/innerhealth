import 'server-only'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { normalizeBrandId, type BrandId } from '@/lib/brand/brand'
import { productBelongsToBrandScope } from '@/lib/brand/brand-scope'
import { recordConfirmedPurchase } from '@/lib/analytics/purchase-server'
import { onecDatabaseNow } from '@/lib/onec-db-clock'

export class OnecExchangeError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'OnecExchangeError'
  }
}

const paidOrderSelect = {
  id: true,
  orderNumber: true,
  brand: true,
  status: true,
  createdAt: true,
  total: true,
  deliverySum: true,
  promoDiscountAmount: true,
  yookassaPaymentId: true,
  ycpCheckout: { select: { externalOrderId: true, acquiringId: true, paymentMethod: true } },
  items: {
    orderBy: { id: 'asc' as const },
    select: {
      id: true, productId: true, quantity: true, price: true, isGift: true,
      product: { select: { title: true, sku: true } },
    },
  },
} satisfies Prisma.OrderSelect

/** Local source snapshot, versioned independently of any 1C document format. No customer PII. */
function paidOrderPayload(order: Prisma.OrderGetPayload<{ select: typeof paidOrderSelect }>) {
  return {
    schemaVersion: 1,
    orderId: order.id,
    orderNumber: order.orderNumber,
    brand: order.brand,
    orderStatus: order.status,
    createdAt: order.createdAt.toISOString(),
    currency: 'RUB',
    total: order.total.toFixed(2),
    deliverySum: order.deliverySum == null ? null : order.deliverySum.toFixed(2),
    promoDiscountAmount: order.promoDiscountAmount == null ? null : order.promoDiscountAmount.toFixed(2),
    paymentProvider: order.ycpCheckout ? 'ycp' : 'yookassa',
    paymentId: order.ycpCheckout?.acquiringId ?? order.yookassaPaymentId,
    // Prices are the source order prices, before order-level discount allocation.
    items: order.items.map(item => ({
      orderItemId: item.id,
      productId: item.productId,
      sku: item.product.sku,
      title: item.product.title,
      quantity: item.quantity,
      unitPrice: item.price.toFixed(2),
      isGift: item.isGift,
    })),
  }
}

/** Payment state and its durable event commit together; only one concurrent caller wins. */
export async function markOrderPaidWithOnecEvent(orderId: string, transactionClient?: Prisma.TransactionClient, capturedAt?: Date) {
  const applyPayment = async (tx: Prisma.TransactionClient): Promise<{
    changed: boolean; previousStatus: string; status: string;
    reviewDetails?: { total: number; paymentId: string | null };
  }> => {
    const [previous] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE
    `
    if (!previous) return { changed: false, previousStatus: 'unknown', status: 'unknown' }
    if (previous.status === 'paid' || previous.status === 'completed' || previous.status === 'payment_review') {
      return { changed: false, previousStatus: previous.status, status: previous.status }
    }

    if (previous.status === 'canceled' || previous.status === 'cancelled') {
      const source = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: {
        total: true,
        yookassaPaymentId: true,
        ycpCheckout: { select: { id: true } },
        items: { select: { productId: true, quantity: true } },
      } })
      if (source.ycpCheckout) throw new OnecExchangeError('Отменённый заказ Яндекса нельзя повторно оплатить', 409)
      // A verified late payment may arrive after cancellation already released its stock.
      // Both payment and cancellation lock Order before Product, so that stock is claimed once.
      const quantities = new Map<string, number>()
      for (const item of source.items) {
        quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity)
      }
      const sortedQuantities = [...quantities].sort(([a], [b]) => a.localeCompare(b))
      const products = sortedQuantities.length ? await tx.$queryRaw<Array<{ id: string; quantity: number | null; isPreorderEnabled: boolean }>>`
        SELECT "id", "quantity", "isPreorderEnabled" FROM "Product"
        WHERE "id" IN (${Prisma.join(sortedQuantities.map(([id]) => id))})
        ORDER BY "id" FOR UPDATE
      ` : []
      const byId = new Map(products.map(product => [product.id, product]))
      const insufficient = sortedQuantities.some(([id, quantity]) => {
        const product = byId.get(id)
        return !product || (product.quantity != null && !product.isPreorderEnabled && product.quantity < quantity)
      })
      if (insufficient) {
        // Preserve the verified payment as an actionable state, without reserving a partial basket.
        await tx.order.update({ where: { id: orderId }, data: { status: 'payment_review', deletedAt: null } })
        return {
          changed: true, previousStatus: previous.status, status: 'payment_review',
          reviewDetails: { total: source.total, paymentId: source.yookassaPaymentId },
        }
      }
      for (const [productId, quantity] of sortedQuantities) {
        const product = byId.get(productId)!
        if (product.quantity == null || product.isPreorderEnabled) continue
        const reserved = await tx.product.updateMany({ where: { id: productId, quantity: { gte: quantity } }, data: { quantity: { decrement: quantity } } })
        if (reserved.count !== 1) throw new OnecExchangeError('Остаток изменился во время восстановления оплаченного заказа', 409)
      }
    } else if (!['pending', 'ycp_reserved', 'ycp_on_delivery'].includes(previous.status)) {
      throw new OnecExchangeError('Переход заказа в оплату требует ручной сверки', 409)
    }

    const claimed = await tx.order.updateMany({
      where: { id: orderId, status: { not: 'paid' } },
      data: { status: 'paid' },
    })
    if (!claimed.count) return { changed: false, previousStatus: 'paid', status: 'paid' }

    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: paidOrderSelect })
    const brand = normalizeBrandId(order.brand)
    if (!brand) throw new OnecExchangeError('Неизвестная витрина заказа', 409)

    const idempotencyKey = `onec:${brand}:order-paid:${order.id}:v1`
    await tx.onecOutboxEvent.upsert({
      where: { idempotencyKey },
      create: {
        brand, eventType: 'ORDER_PAID', sourceId: order.id, idempotencyKey,
        payload: paidOrderPayload(order),
      },
      // A repeated event must never replace its original snapshot.
      update: {},
    })
    if (brand === 'inner' && order.yookassaPaymentId && !order.ycpCheckout) {
      await recordConfirmedPurchase(tx, order.id, order.total, capturedAt)
    }
    return { changed: true, previousStatus: previous.status, status: 'paid' }
  }
  // YCP placement must commit its reservation, payment and 1C event in one transaction.
  return transactionClient ? applyPayment(transactionClient) : prisma.$transaction(applyPayment)
}

/** A source change is a new immutable operation, ordered after the original payment export. */
export async function recordYcpOrderChangeWithOnecEvent(
  orderId: string,
  eventType: 'ORDER_ADJUSTED' | 'ORDER_CANCELLED',
  tx: Prisma.TransactionClient
) {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: paidOrderSelect })
  const brand = normalizeBrandId(order.brand)
  if (!brand || !order.ycpCheckout) throw new OnecExchangeError('Изменение не относится к заказу Яндекса', 409)
  const paid = await tx.onecOutboxEvent.findUnique({ where: { idempotencyKey: `onec:${brand}:order-paid:${order.id}:v1` } })
  // Unpaid COD cancellations have never been exported, and require no remote accounting reversal.
  if (!paid) return null
  const operation = eventType === 'ORDER_CANCELLED' ? 'order-cancelled' : 'order-adjusted'
  const idempotencyKey = `onec:${brand}:${operation}:${order.id}:v1`
  return tx.onecOutboxEvent.upsert({ where: { idempotencyKey }, create: {
    brand, sourceId: order.id, eventType, idempotencyKey, predecessorId: paid.id,
    payload: {
      schemaVersion: 1, orderId: order.id, orderNumber: order.orderNumber, brand,
      reason: eventType === 'ORDER_CANCELLED' ? 'YCP_ORDER_CANCELLED' : 'YCP_PARTIAL_BUYOUT',
      previousEventId: paid.id, previousIdempotencyKey: paid.idempotencyKey,
      snapshot: paidOrderPayload(order),
    },
  }, update: {} })
}

export async function listOnecEvents(brand: BrandId, page: number, pageSize: number, filters: {
  status?: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED'
  orderNumber?: number
} = {}) {
  const where: Prisma.OnecOutboxEventWhereInput = {
    brand,
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.orderNumber ? { payload: { path: ['orderNumber'], equals: filters.orderNumber } } : {}),
  }
  const [items, total] = await prisma.$transaction([
    prisma.onecOutboxEvent.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize, take: pageSize,
    }),
    prisma.onecOutboxEvent.count({ where }),
  ])
  return { items, total, page, pageSize }
}

export async function getOnecEvent(brand: BrandId, eventId: string) {
  const event = await prisma.onecOutboxEvent.findFirst({
    where: { id: eventId, brand },
    include: { manualRetries: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 } },
  })
  if (!event) throw new OnecExchangeError('Событие 1С не найдено в выбранной витрине', 404)
  return event
}

/** Requeue a failed event atomically without changing its identity, snapshot or uncertain outcome. */
export async function retryOnecEvent(brand: BrandId, eventId: string, actorId: string, expectedAttemptCount: number) {
  if (!actorId?.trim() || !Number.isInteger(expectedAttemptCount) || expectedAttemptCount < 0) {
    throw new OnecExchangeError('Некорректные параметры повтора', 400)
  }
  return prisma.$transaction(async tx => {
    const [event] = await tx.$queryRaw<Array<{ id: string; status: string; attemptCount: number; lastErrorCode: string | null; needsReconciliation: boolean }>>`
      SELECT "id", "status", "attemptCount", "lastErrorCode", "needsReconciliation"
      FROM "OnecOutboxEvent" WHERE "id" = ${eventId} AND "brand" = ${brand} FOR UPDATE
    `
    if (!event) throw new OnecExchangeError('Событие 1С не найдено в выбранной витрине', 404)
    if (event.status !== 'FAILED' || event.attemptCount !== expectedAttemptCount) {
      throw new OnecExchangeError('Состояние события изменилось. Обновите карточку перед повтором', 409)
    }
    await tx.onecManualRetry.create({ data: {
      eventId, actorId, previousAttemptCount: event.attemptCount,
      previousErrorCode: event.lastErrorCode, needsReconciliation: event.needsReconciliation,
    } })
    const now = await onecDatabaseNow(tx)
    return tx.onecOutboxEvent.update({ where: { id: eventId }, data: {
      status: 'PENDING', attemptsInCycle: 0, completedAt: null,
      leaseToken: null, leaseExpiresAt: null, nextAttemptAt: now,
    } })
  })
}

export async function suggestOnecProducts(brand: BrandId, search: string) {
  const scope: Prisma.ProductWhereInput = brand === 'sprint-power'
    ? { brand: 'sprint-power' }
    : { OR: [{ brand: null }, { brand: { not: 'sprint-power' } }] }
  return prisma.product.findMany({
    where: { AND: [scope, { OR: [
      { title: { contains: search, mode: 'insensitive' } },
      { sku: { contains: search, mode: 'insensitive' } },
      { id: search },
    ] }] },
    select: { id: true, title: true, sku: true }, orderBy: [{ title: 'asc' }, { id: 'asc' }], take: 15,
  })
}

export async function listOnecProductLinks(brand: BrandId, page: number, pageSize: number) {
  const where = { brand }
  const [items, total] = await prisma.$transaction([
    prisma.onecProductLink.findMany({
      where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * pageSize, take: pageSize,
      include: { product: { select: { title: true, sku: true } } },
    }),
    prisma.onecProductLink.count({ where }),
  ])
  return { items, total, page, pageSize }
}

/** A link is created once; silent relinking would change the accounting destination. */
export async function createOnecProductLink(brand: BrandId, productId: string, externalId: string) {
  return prisma.$transaction(async tx => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { brand: true } })
    if (!product || !productBelongsToBrandScope(product.brand, brand)) {
      throw new OnecExchangeError('Товар не найден в выбранной витрине', 404)
    }
    const link = await tx.onecProductLink.upsert({
      where: { brand_productId: { brand, productId } },
      create: { brand, productId, externalId },
      update: {},
    })
    if (link.externalId !== externalId) {
      throw new OnecExchangeError('Товар уже связан с другим объектом 1С', 409)
    }
    return link
  })
}
