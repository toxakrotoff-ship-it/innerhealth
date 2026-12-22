import 'server-only'
import { z } from 'zod'
import { maxQuantity, orderTotal, type WholesaleLine } from './order'
import { changePrices, itemSchema, itemTitle, stockLimit, type CatalogState, type Item } from './model'
import initialItems from './v37.json'

export const initialCatalog = z.array(itemSchema).parse(initialItems)

export function publishedProducts(items: Item[]) {
  return items
    .filter((item) => item.enabled)
    .map((item) => ({
      ...item,
      available: stockLimit(item) > 0,
      title: itemTitle(item),
    }))
}
export type WholesaleProduct = ReturnType<typeof publishedProducts>[number]

const version = z.number().int().nonnegative()
export const catalogChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), version, item: itemSchema, create: z.boolean() }),
  z.strictObject({
    action: z.literal('prices'),
    version,
    ids: z.array(z.string().min(1).max(64)).min(1),
    target: z.enum(['price', 'retail', 'both']),
    percent: z
      .number()
      .min(-99.99)
      .max(1000)
      .multipleOf(0.01)
      .refine((n) => n !== 0),
  }),
  z.strictObject({
    action: z.literal('presentation'),
    version,
    url: z
      .string()
      .regex(/^\/uploads\/documents\/inner-[\w.-]+\.pdf$/)
      .nullable(),
  }),
])
export type CatalogChange = z.infer<typeof catalogChange>

export function applyChange(current: CatalogState, change: CatalogChange): CatalogState | null {
  let { items, presentation } = current
  if (change.action === 'save') {
    const item = change.item
    const previous = items.find((p) => p.id === item.id)
    if (change.create === Boolean(previous) || item.photo !== (previous?.photo ?? null)) return null
    if (
      !z.uuid().safeParse(item.family).success &&
      !items.some((p) => p.family === item.family && p.group === item.group)
    )
      return null
    items = previous ? items.map((p) => (p.id === item.id ? item : p)) : [...items, item]
    if (items.some((p) => p.family === item.family && p.group !== item.group)) return null
  } else if (change.action === 'prices') {
    const ids = new Set(change.ids)
    if (ids.size !== change.ids.length || items.filter((item) => ids.has(item.id)).length !== ids.size)
      return null
    items = items.map((item) => (ids.has(item.id) ? changePrices(item, change.target, change.percent) : item))
    if (!z.array(itemSchema).safeParse(items).success) return null
  } else {
    presentation = change.url
  }
  return { version: current.version + 1, items, presentation }
}

const selection = z
  .array(
    z.strictObject({
      id: z.string().max(64),
      quantity: z.number().int().min(1).max(maxQuantity),
      price: z.number().int().positive(),
      title: z.string().max(170),
    }),
  )
  .min(1)

export function quoteWholesaleOrder(input: unknown, items: Item[]) {
  if (!Array.isArray(input) || input.length > items.length) return null
  const parsed = selection.safeParse(input)
  if (!parsed.success) return null
  const index = new Map(items.map((p) => [p.id, p]))
  const orderItems: WholesaleLine[] = []
  for (const { id, quantity, price, title } of parsed.data) {
    const item = index.get(id)
    if (!item || price !== item.price || title !== itemTitle(item) || quantity > stockLimit(item)) return null
    index.delete(id)
    orderItems.push({ id, title: itemTitle(item), quantity, price: item.price, retail: item.retail })
  }
  const total = orderTotal(orderItems)
  if (total > 2147483647) return null
  return { orderItems, orderTotal: total }
}
