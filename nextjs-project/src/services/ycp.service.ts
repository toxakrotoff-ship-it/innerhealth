import 'server-only'
import { createHash } from 'node:crypto'
import { Prisma, type YcpCheckout } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { YcpConfig } from '@/lib/ycp/config'
import { isYcpProductEligible } from '@/lib/ycp/config'
import { YcpError } from '@/lib/ycp/errors'
import type { BasketInput, CheckoutInput, PlacedInput, DeliveredInput } from '@/lib/ycp/validation'
import { productBelongsToBrandScope, SPRINT_POWER_PRODUCT_BRAND } from '@/lib/brand/brand-scope'
import { getBrandSiteUrl } from '@/lib/brand/site-branding'
import { parseProductGalleryPhotos } from '@/lib/product-gallery'
import { markOrderPaidWithOnecEvent, recordYcpOrderChangeWithOnecEvent } from '@/services/onec-exchange.service'

const productSelect = {
  id: true, title: true, brand: true, slug: true, isDraft: true,
  price: true, priceOld: true, quantity: true, photo: true, photos: true,
  weight: true, width: true, height: true, length: true,
} as const

type Product = Prisma.ProductGetPayload<{ select: typeof productSelect }>
type ReservedItem = { id: string; quantity: number; price: number; regularPrice: number; released: number }
type DeliveryEvent = { status: string; timestamp: number }
const asJson = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
const cents = (value: number): number => Math.round(value * 100)

/** Canonical ordering makes repeated requests insensitive to object key and item order. */
export function ycpRequestHash(value: unknown): string {
  function normalize(item: unknown): unknown {
    if (Array.isArray(item)) return item.map(normalize)
    if (item && typeof item === 'object') {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)).map(([key, val]) => [key, normalize(val)]))
    }
    return item
  }
  return createHash('sha256').update(JSON.stringify(normalize(value))).digest('hex')
}
function checkoutHash(input: CheckoutInput): string {
  return ycpRequestHash({ ...input, items: [...input.items].sort((a, b) => a.id.localeCompare(b.id)), promocodes: input.promocodes ?? [] })
}
function regularPrice(product: Product): number {
  return product.priceOld != null && Number.isFinite(product.priceOld) && product.priceOld > product.price ? product.priceOld : product.price
}
function eligible(product: Product, config: YcpConfig): boolean {
  return !product.isDraft && productBelongsToBrandScope(product.brand, config.brandId)
    && !!product.title.trim() && !!product.slug && Number.isFinite(product.price) && product.price > 0
    && isYcpProductEligible(product) && parseProductGalleryPhotos(product.photos, product.photo).length > 0
}
function productData(product: Product, config: YcpConfig) {
  const base = getBrandSiteUrl(config.brandId)
  const regular = regularPrice(product)
  const photo = parseProductGalleryPhotos(product.photos, product.photo)[0]
  return {
    id: product.id, name: product.title,
    regular_price: Math.floor(regular), decimal_regular_price: regular.toFixed(2),
    final_price: Math.floor(product.price), decimal_final_price: product.price.toFixed(2),
    vat: config.vat,
    ...(photo ? { img: new URL(photo.url, base).href } : {}),
    url: new URL(`/product/${encodeURIComponent(product.slug ?? '')}`, base).href,
    warehouses: [{ id: config.warehouse.id, available_quantity: Math.max(0, product.quantity ?? 0) }],
    dimensions: { width: product.width, height: product.height, depth: product.length, weight: product.weight },
    characteristics: [], variations: [],
  }
}
function brandWhere(config: YcpConfig): Prisma.ProductWhereInput {
  return config.brandId === 'sprint-power'
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] }
}

export async function checkBasket(config: YcpConfig, input: BasketInput) {
  const products = await prisma.product.findMany({
    where: { id: { in: input.items.map(item => item.id) }, isDraft: false, ...brandWhere(config) },
    select: productSelect,
  })
  return { items: products.filter(product => eligible(product, config)).map(product => productData(product, config)) }
}

/** Serialize one YCP session across processes; retry database serialization/deadlock conflicts. */
async function transaction<T>(config: YcpConfig, sessionId: string, run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${config.brandId}:ycp:${sessionId}`}, 0))::text`
        return run(tx)
      }, { maxWait: 500, timeout: 1000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034' && attempt < 2) continue
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new YcpError(409, 'External order is already linked to another session')
      throw error
    }
  }
}
function snapshot(checkout: YcpCheckout): ReservedItem[] {
  return checkout.reservedItems as unknown as ReservedItem[]
}
function events(checkout: YcpCheckout): DeliveryEvent[] {
  return checkout.deliveryStatuses as unknown as DeliveryEvent[]
}
function withEvent(checkout: YcpCheckout, status: string): DeliveryEvent[] {
  const history = events(checkout)
  return history.at(-1)?.status === status ? history : [...history, { status, timestamp: Math.floor(Date.now() / 1000) }]
}
async function findSession(tx: Prisma.TransactionClient, config: YcpConfig, sessionId: string): Promise<YcpCheckout> {
  const checkout = await tx.ycpCheckout.findUnique({ where: { brand_sessionId: { brand: config.brandId, sessionId } } })
  if (!checkout) throw new YcpError(404, 'Checkout session not found')
  return checkout
}
async function forOrder<T>(config: YcpConfig, orderId: string, run: (tx: Prisma.TransactionClient, checkout: YcpCheckout) => Promise<T>): Promise<T> {
  const checkout = await prisma.ycpCheckout.findUnique({ where: { brand_externalOrderId: { brand: config.brandId, externalOrderId: orderId } } })
  if (!checkout) throw new YcpError(404, 'Order not found')
  return transaction(config, checkout.sessionId, async tx => run(tx, await findSession(tx, config, checkout.sessionId)))
}

export async function createCheckout(config: YcpConfig, input: CheckoutInput) {
  if (input.warehouse_id !== config.warehouse.id) throw new YcpError(400, 'Unknown warehouse')
  // Carrier quotes and payment are controlled by Yandex; do not accept unimplemented merchant logistics.
  if (['merchant_ship', 'self_pickup', 'ycp'].includes(input.delivery.service_type) || input.delivery.delivery_method === 'self_pickup') {
    throw new YcpError(400, 'Only Yandex-managed delivery is configured')
  }
  if (input.promocodes?.length) throw new YcpError(422, 'Promocodes are not supported in this channel', {
    invalid_promocodes: input.promocodes, reason: 'NOT_FOUND',
  })
  const hash = checkoutHash(input)
  return transaction(config, input.session_id, async tx => {
    const existing = await tx.ycpCheckout.findUnique({ where: { brand_sessionId: { brand: config.brandId, sessionId: input.session_id } } })
    if (existing) {
      if (existing.state === 'cancelled') throw new YcpError(409, 'Checkout was cancelled', { checkout_canceled: true })
      if (existing.requestHash !== hash) throw new YcpError(409, 'Checkout session already has different data')
      const order = await tx.order.findUniqueOrThrow({ where: { id: existing.orderId }, select: { orderNumber: true } })
      return { order_number: String(order.orderNumber) }
    }
    const products = await tx.product.findMany({ where: { id: { in: input.items.map(item => item.id) }, ...brandWhere(config) }, select: productSelect })
    const byId = new Map(products.map(product => [product.id, product]))
    const reserved: ReservedItem[] = []
    for (const item of input.items) {
      const product = byId.get(item.id)
      if (!product || !eligible(product, config) || (product.quantity ?? 0) < item.quantity
        || cents(Number(item.decimal_final_price)) !== cents(product.price)
        || cents(Number(item.decimal_regular_price)) !== cents(regularPrice(product))) {
        throw new YcpError(409, 'Prices or stock changed', {
          actual_inventory: { items: products.filter(p => eligible(p, config)).map(p => productData(p, config)) },
        })
      }
      // Include published status and price in the reservation predicate to reject concurrent catalog changes.
      const result = await tx.product.updateMany({
        where: { id: product.id, isDraft: false, price: product.price, quantity: { gte: item.quantity }, ...brandWhere(config) },
        data: { quantity: { decrement: item.quantity } },
      })
      if (result.count !== 1) throw new YcpError(409, 'Prices or stock changed')
      reserved.push({ id: product.id, quantity: item.quantity, price: product.price, regularPrice: regularPrice(product), released: 0 })
    }
    const totalCents = reserved.reduce((sum, item) => sum + cents(item.price) * item.quantity, 0) + cents(input.delivery.price)
    const address = input.delivery.address
    const order = await tx.order.create({ data: {
      brand: config.brandId,
      status: 'ycp_reserved', total: totalCents / 100, deliverySum: input.delivery.price,
      items: { create: reserved.map(item => ({ productId: item.id, quantity: item.quantity, price: item.price })) },
      shippingInfo: { create: {
        fullName: input.customer.full_name, phone: input.customer.phone, email: input.customer.email ?? '',
        address: address.address ?? `Пункт выдачи: ${address.pickup_point_id ?? ''}`,
        city: address.locality ?? '', zipCode: '', country: 'Россия',
        // Distinct method prevents local CDEK automation from creating a duplicate shipment.
        deliveryMethod: `ycp_${input.delivery.delivery_method}`,
        apartment: address.apartment, entrance: address.entrance, floor: address.floor, intercom: address.intercom,
      } },
    }, select: { id: true, orderNumber: true } })
    await tx.ycpCheckout.create({ data: {
      brand: config.brandId, sessionId: input.session_id, requestHash: hash, orderId: order.id,
      reservedItems: asJson(reserved), delivery: asJson(input.delivery),
      deliveryStatuses: [{ status: 'new', timestamp: Math.floor(Date.now() / 1000) }],
    } })
    return { order_number: String(order.orderNumber) }
  })
}

export async function placeCheckout(config: YcpConfig, input: PlacedInput) {
  return transaction(config, input.session_id, async tx => {
    const checkout = await findSession(tx, config, input.session_id)
    const canonicalPayload = { ...input, order_items: [...input.order_items].sort((a, b) => a.order_item_id.localeCompare(b.order_item_id)) }
    if (checkout.placedPayload) {
      if (ycpRequestHash(checkout.placedPayload) !== ycpRequestHash(canonicalPayload)) throw new YcpError(409, 'Order placement data changed')
      // Late retries acknowledge an already applied placement without reopening a cancelled/delivered order.
      return { changed: false, orderId: checkout.orderId }
    }
    if (checkout.state !== 'reserved') throw new YcpError(409, 'Checkout was cancelled')
    // YCP assigns a separate order_item_id to each physical unit, so product IDs repeat.
    const counts = new Map<string, number>()
    for (const item of input.order_items) counts.set(item.id, (counts.get(item.id) ?? 0) + 1)
    const reserved = snapshot(checkout)
    if (counts.size !== reserved.length || reserved.some(item => counts.get(item.id) !== item.quantity)) {
      throw new YcpError(400, 'Order items do not match the reservation')
    }
    await tx.ycpCheckout.update({ where: { id: checkout.id }, data: {
      state: 'placed', externalOrderId: input.order_id, externalOrderNumber: input.order_number,
      paymentMethod: input.payment_method, acquiringId: input.acquiring_id,
      placedPayload: asJson(canonicalPayload), deliveryStatuses: asJson(withEvent(checkout, 'processing')),
    } })
    if (input.payment_method === 'online') await markOrderPaidWithOnecEvent(checkout.orderId, tx)
    else await tx.order.update({ where: { id: checkout.orderId }, data: { status: 'ycp_on_delivery' } })
    return { changed: true, orderId: checkout.orderId }
  })
}

async function release(tx: Prisma.TransactionClient, items: ReservedItem[], purchased: Map<string, number>): Promise<ReservedItem[]> {
  const result: ReservedItem[] = []
  for (const item of items) {
    const released = item.quantity - (purchased.get(item.id) ?? 0)
    const delta = released - item.released
    if (delta < 0) throw new YcpError(409, 'Cannot reserve released stock again')
    if (delta > 0) await tx.product.update({ where: { id: item.id }, data: { quantity: { increment: delta } } })
    result.push({ ...item, released })
  }
  return result
}
async function cancel(tx: Prisma.TransactionClient, checkout: YcpCheckout) {
  if (checkout.state === 'cancelled') return
  if (checkout.state === 'delivered') throw new YcpError(409, 'Delivered orders require a return workflow')
  const reservedItems = await release(tx, snapshot(checkout), new Map())
  await tx.ycpCheckout.update({ where: { id: checkout.id }, data: {
    state: 'cancelled', reservedItems: asJson(reservedItems),
    refundRequired: checkout.paymentMethod === 'online',
    deliveryStatuses: asJson(withEvent(checkout, 'cancelled')),
  } })
  await tx.order.update({ where: { id: checkout.orderId }, data: { status: 'canceled' } })
  await recordYcpOrderChangeWithOnecEvent(checkout.orderId, 'ORDER_CANCELLED', tx)
}
export async function cancelCheckout(config: YcpConfig, sessionId: string) {
  return transaction(config, sessionId, async tx => {
    const checkout = await findSession(tx, config, sessionId)
    if (checkout.state === 'cancelled') return
    if (checkout.state !== 'reserved') throw new YcpError(409, 'Order is already placed; use order cancellation')
    await cancel(tx, checkout)
  })
}
export async function cancelOrder(config: YcpConfig, orderId: string) {
  return forOrder(config, orderId, (tx, checkout) => cancel(tx, checkout))
}
export async function completeDelivery(config: YcpConfig, orderId: string, input: DeliveredInput) {
  return forOrder(config, orderId, async (tx, checkout) => {
    const purchased = new Map(input.purchased_items.map(item => [item.id, item.quantity]))
    const canonical = [...input.purchased_items].sort((a, b) => a.id.localeCompare(b.id))
    if (checkout.purchasedItems) {
      if (ycpRequestHash(checkout.purchasedItems) !== ycpRequestHash(canonical)) throw new YcpError(409, 'Delivery completion data changed')
      return { changed: false, orderId: checkout.orderId }
    }
    if (checkout.state !== 'placed') throw new YcpError(409, 'Order is not active')
    const items = snapshot(checkout)
    for (const [id, quantity] of purchased) {
      const item = items.find(item => item.id === id)
      if (!item || quantity > item.quantity) throw new YcpError(400, 'Purchased quantity exceeds the order')
    }
    const reservedItems = await release(tx, items, purchased)
    const partial = items.some(item => (purchased.get(item.id) ?? 0) < item.quantity)
    const order = await tx.order.findUniqueOrThrow({ where: { id: checkout.orderId }, select: { deliverySum: true } })
    const total = (items.reduce((sum, item) => sum + cents(item.price) * (purchased.get(item.id) ?? 0), 0) + cents(order.deliverySum ?? 0)) / 100
    await tx.ycpCheckout.update({ where: { id: checkout.id }, data: {
      state: 'delivered', purchasedItems: asJson(canonical), reservedItems: asJson(reservedItems),
      refundRequired: partial && checkout.paymentMethod === 'online',
      deliveryStatuses: asJson(withEvent(checkout, 'delivered')),
    } })
    for (const item of items) {
      const quantity = purchased.get(item.id) ?? 0
      if (quantity) await tx.orderItem.updateMany({ where: { orderId: checkout.orderId, productId: item.id }, data: { quantity } })
      else await tx.orderItem.deleteMany({ where: { orderId: checkout.orderId, productId: item.id } })
    }
    // Only /delivered confirms collection of cash-on-delivery payment; status callbacks alone do not.
    await tx.order.update({ where: { id: checkout.orderId }, data: { total } })
    if (purchased.size && checkout.paymentMethod === 'on_delivery') await markOrderPaidWithOnecEvent(checkout.orderId, tx)
    await tx.order.update({ where: { id: checkout.orderId }, data: { status: purchased.size ? 'completed' : 'canceled' } })
    if (checkout.paymentMethod === 'online' && partial) {
      await recordYcpOrderChangeWithOnecEvent(checkout.orderId, purchased.size ? 'ORDER_ADJUSTED' : 'ORDER_CANCELLED', tx)
    }
    return { changed: true, orderId: checkout.orderId, wasOnDelivery: checkout.paymentMethod === 'on_delivery' && purchased.size > 0 }
  })
}
export async function updateDeliveryStatus(config: YcpConfig, orderId: string, status: string) {
  return forOrder(config, orderId, async (tx, checkout) => {
    // These are carrier observations, not settlement/stock instructions. /cancel and /delivered own those transitions.
    if (checkout.state === 'cancelled' || checkout.state === 'delivered') return
    const mapped = { NEW: 'new', IN_PROGRESS: 'in_progress', DELIVERED: 'delivered', RETURNED: 'cancelled', CANCELLED: 'cancelled' }[status]
    if (!mapped) throw new YcpError(400, 'Invalid delivery status')
    const rank: Record<string, number> = { new: 0, processing: 1, in_progress: 2, arrived_to_pickup_point: 3, delivered: 4, cancelled: 4 }
    const previous = events(checkout).at(-1)?.status ?? 'new'
    if ((rank[mapped] ?? 0) < (rank[previous] ?? 0)) return
    await tx.ycpCheckout.update({ where: { id: checkout.id }, data: { deliveryStatuses: asJson(withEvent(checkout, mapped)) } })
  })
}
export async function updateTracking(config: YcpConfig, orderId: string, input: { tracking_url: string; barcode_url: string }) {
  return forOrder(config, orderId, async (tx, checkout) => {
    await tx.ycpCheckout.update({ where: { id: checkout.id }, data: {
      ...(input.tracking_url ? { trackingUrl: input.tracking_url } : {}),
      ...(input.barcode_url ? { barcodeUrl: input.barcode_url } : {}),
    } })
  })
}
export async function getOrder(config: YcpConfig, orderId: string) {
  const checkout = await prisma.ycpCheckout.findUnique({ where: { brand_externalOrderId: { brand: config.brandId, externalOrderId: orderId } } })
  if (!checkout) throw new YcpError(404, 'Order not found')
  return {
    items: snapshot(checkout).map(item => ({ id: item.id, quantity: item.quantity, refused_count: item.released })),
    delivery_statuses: events(checkout),
    ...(checkout.trackingUrl ? { tracking_url: checkout.trackingUrl } : {}),
  }
}
