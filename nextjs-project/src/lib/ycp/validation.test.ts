import { describe, expect, it } from 'vitest'
import { basketSchema, checkoutSchema, deliveredSchema, placedSchema, trackingSchema } from '@/lib/ycp/validation'

const checkout = {
  session_id: 'session-1',
  warehouse_id: 'warehouse-1',
  items: [{ id: 'product-1', quantity: 2, regular_price: 1999, final_price: 1799, decimal_regular_price: '1999.00', decimal_final_price: '1799.50' }],
  customer: { full_name: 'Иван Иванов', phone: '+79991234567' },
  delivery: {
    delivery_method: 'courier',
    service_type: 'yandex_delivery',
    price: 100,
    address: { locality: 'Москва', address: 'Тестовая улица, 1' },
    delivery_date_interval: { start_interval: { date: '2026-12-04' }, end_interval: { date: '2026-12-05' }, time_zone: 3 },
  },
}

describe('YCP wire requests', () => {
  it('accepts the documented checkout shape with decimal prices and optional email', () => {
    expect(checkoutSchema.safeParse(checkout).success).toBe(true)
  })

  it('requires a pickup point id when the delivery method is pickup_point', () => {
    expect(checkoutSchema.safeParse({ ...checkout, delivery: { ...checkout.delivery, delivery_method: 'pickup_point' } }).success).toBe(false)
    expect(checkoutSchema.safeParse({ ...checkout, delivery: { ...checkout.delivery, delivery_method: 'pickup_point', address: { pickup_point_id: 'pvz-1' } } }).success).toBe(true)
  })

  it('rejects duplicate lines before stock can be reserved twice', () => {
    expect(checkoutSchema.safeParse({ ...checkout, items: [checkout.items[0], checkout.items[0]] }).success).toBe(false)
    expect(basketSchema.safeParse({ items: [{ id: 'p1', quantity: 1 }, { id: 'p1', quantity: 2 }], locality: 'Москва', offers_id_from_merchant_center: true, is_health_check: false }).success).toBe(false)
  })

  it('rejects more units than the subsequent per-unit placement callback can accept', () => {
    expect(checkoutSchema.safeParse({ ...checkout, items: [{ ...checkout.items[0], quantity: 100 }] }).success).toBe(true)
    expect(checkoutSchema.safeParse({ ...checkout, items: [{ ...checkout.items[0], quantity: 101 }] }).success).toBe(false)
    expect(checkoutSchema.safeParse({ ...checkout, items: [
      { ...checkout.items[0], quantity: 51 }, { ...checkout.items[0], id: 'product-2', quantity: 50 },
    ] }).success).toBe(false)
  })

  it.each(['-100.00', '1e3', '10,50', '0.001'])('rejects malformed decimal money %s', (price) => {
    expect(checkoutSchema.safeParse({ ...checkout, items: [{ ...checkout.items[0], decimal_final_price: price }] }).success).toBe(false)
  })

  it('accepts an empty purchased list for a completely refused delivery', () => {
    expect(deliveredSchema.safeParse({ purchased_items: [] }).success).toBe(true)
  })

  it('rejects duplicate purchased lines and external order item ids', () => {
    expect(deliveredSchema.safeParse({ purchased_items: [{ id: 'p1', quantity: 1 }, { id: 'p1', quantity: 1 }] }).success).toBe(false)
    expect(placedSchema.safeParse({ session_id: 's1', order_id: 'o1', order_number: 1, payment_method: 'online', order_items: [{ order_item_id: 'line-1', id: 'p1' }, { order_item_id: 'line-1', id: 'p2' }] }).success).toBe(false)
  })

  it('accepts repeated product IDs for separately identified units in the same order', () => {
    expect(placedSchema.safeParse({ session_id: 's1', order_id: 'o1', order_number: 1, payment_method: 'online', order_items: [{ order_item_id: 'line-1', id: 'p1' }, { order_item_id: 'line-2', id: 'p1' }] }).success).toBe(true)
  })

  it('permits tracking fields to arrive later as empty strings', () => {
    expect(trackingSchema.safeParse({ barcode_url: '', tracking_url: '' }).success).toBe(true)
    expect(trackingSchema.safeParse({ barcode_url: '', tracking_url: 'javascript:alert(1)' }).success).toBe(false)
  })
})
