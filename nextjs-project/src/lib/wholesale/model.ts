import { z } from 'zod'
import { maxQuantity } from './order'

export const groups = ['Натуральные бульоны', 'Коллаген и пептиды', 'Грибная коллекция', 'Другие продукты']
export const originalDeck = '/wholesale/v37/INNER_HEALTH_01-21_v78.pdf'
const identifier = z.string().regex(/^[a-z0-9-]{1,64}$/)
const price = z.number().int().positive().max(1_000_000)
const title = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]+$/)

export const itemSchema = z.strictObject({
  id: identifier,
  photo: z.number().int().min(0).max(19).nullable(),
  image: z
    .string()
    .regex(/^\/uploads\/documents\/inner-[\w.-]+\.(jpg|png|webp)$/)
    .nullable(),
  group: z
    .number()
    .int()
    .min(0)
    .max(groups.length - 1),
  family: identifier,
  label: title(100),
  heading: z.string().trim().max(100),
  format: title(64),
  option: z.string().trim().max(64),
  aliases: z.string().trim().max(300),
  description: z.string().trim().max(1500),
  facts: z.array(z.tuple([title(24), title(60)]).transform(([v, k]): [string, string] => [v, k])).max(3),
  price,
  retail: price,
  enabled: z.boolean(),
  inStock: z.boolean(),
  stock: z.number().int().nonnegative().max(1_000_000_000).nullable(),
})
export type Item = z.infer<typeof itemSchema>
export type PriceTarget = 'price' | 'retail' | 'both'
export type CatalogState = { version: number; items: Item[]; presentation: string | null }
export const stockLimit = (p: Item) =>
  p.enabled && p.inStock ? Math.min(maxQuantity, p.stock ?? maxQuantity) : 0
export const itemTitle = (p: Item) => p.label + ' · ' + p.format

export function adjustedPrice(value: number, percent: number) {
  // Percentages have two decimal places. Round to whole rubles only once.
  return Math.round((value * (10000 + Math.round(percent * 100))) / 10000)
}

export function changePrices(item: Item, target: PriceTarget, percent: number) {
  return {
    ...item,
    price: target === 'retail' ? item.price : adjustedPrice(item.price, percent),
    retail: target === 'price' ? item.retail : adjustedPrice(item.retail, percent),
  }
}
