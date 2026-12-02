import { z } from 'zod'

const id = z.string().trim().min(1).max(200)
const money = z.number().finite().nonnegative().max(100_000_000)
const decimalMoney = z.string().regex(/^\d{1,9}(\.\d{1,2})?$/)
const line = z.object({ id, quantity: z.number().int().positive().max(10000) })
const lines = z.array(line).min(1).max(100).refine(items => new Set(items.map(i => i.id)).size === items.length, 'Duplicate product IDs')
const datePoint = z.object({ date: z.iso.date(), time: z.iso.time().optional() })
const address = z.object({
  locality: z.string().trim().max(300).optional(),
  address: z.string().trim().max(1000).optional(),
  apartment: z.string().max(100).optional(), entrance: z.string().max(100).optional(),
  floor: z.string().max(100).optional(), intercom: z.string().max(100).optional(),
  pickup_point_id: id.optional(),
  coordinates: z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }).optional(),
})
export const basketSchema = z.object({
  items: lines,
  offers_id_from_merchant_center: z.boolean(),
  locality: z.string().max(300),
  is_health_check: z.boolean(),
})
export const checkoutSchema = z.object({
  session_id: id,
  warehouse_id: id,
  items: z.array(line.extend({
    regular_price: money.int(), final_price: money.int(),
    decimal_regular_price: decimalMoney, decimal_final_price: decimalMoney,
  })).min(1).max(100)
    .refine(items => new Set(items.map(i => i.id)).size === items.length, 'Duplicate product IDs')
    .refine(items => items.reduce((count, item) => count + item.quantity, 0) <= 100, 'At most 100 physical units per checkout'),
  customer: z.object({
    full_name: z.string().trim().min(1).max(300),
    phone: z.string().regex(/^\+?[\d ()-]{7,30}$/),
    email: z.email().max(320).optional(),
  }),
  delivery: z.object({
    delivery_method: z.enum(['courier', 'pickup_point', 'self_pickup']),
    service_type: z.enum(['yandex_delivery', 'cdek', 'pecom', 'russian_post', 'dalli', 'self_pickup', 'merchant_ship', 'ycp']),
    service_display_name: z.string().max(200).optional(),
    price: money,
    address,
    delivery_date_interval: z.object({ start_interval: datePoint, end_interval: datePoint, time_zone: z.number().int().min(-12).max(14) }),
    ycp_delivery_option_id: id.optional(),
    delivery_notes: z.string().max(1000).optional(),
  }).superRefine((delivery, ctx) => {
    const valid = delivery.delivery_method === 'pickup_point'
      ? !!delivery.address.pickup_point_id
      : !!delivery.address.locality && !!delivery.address.address
    if (!valid) ctx.addIssue({ code: 'custom', message: 'Delivery address is incomplete' })
  }),
  promocodes: z.array(z.string().min(1).max(100)).max(10).optional(),
})
export const placedSchema = z.object({
  session_id: id, order_id: id, order_number: z.number().int().positive(),
  payment_method: z.enum(['online', 'on_delivery']),
  online_payment_method: z.enum(['card', 'sbp', 'split', 'split_sbp']).optional(),
  acquiring_id: id.optional(),
  order_items: z.array(z.object({ order_item_id: id, id })).min(1).max(10000)
    .refine(items => new Set(items.map(i => i.order_item_id)).size === items.length, 'Duplicate order item IDs'),
})
export const deliveredSchema = z.object({ purchased_items: z.array(line).max(100)
  .refine(items => new Set(items.map(i => i.id)).size === items.length, 'Duplicate product IDs') })
export const deliveryStatusSchema = z.object({ status: z.enum(['NEW', 'IN_PROGRESS', 'DELIVERED', 'RETURNED', 'CANCELLED']) })
const trackingUrl = z.union([z.literal(''), z.url().max(2048).refine(value => /^https?:\/\//.test(value))])
export const trackingSchema = z.object({ barcode_url: trackingUrl, tracking_url: trackingUrl })
export type BasketInput = z.infer<typeof basketSchema>
export type CheckoutInput = z.infer<typeof checkoutSchema>
export type PlacedInput = z.infer<typeof placedSchema>
export type DeliveredInput = z.infer<typeof deliveredSchema>
