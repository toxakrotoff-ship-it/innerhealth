import { describe, expect, it, vi } from 'vitest'
import { publishedProducts, initialCatalog, quoteWholesaleOrder } from '@/lib/wholesale/catalog'
import { orderTotal } from '@/lib/wholesale/order'
import { searchProducts } from './products'
import { makePDF } from './order-pdf'

vi.mock('server-only', () => ({}))

const catalog = publishedProducts(initialCatalog)

describe('Inner Health wholesale catalog v37', () => {
  it('keeps all 20 variants and maps the stop list by photo', () => {
    expect(new Set(catalog.map((p) => p.id)).size).toBe(20)
    expect(catalog.filter((p) => !p.available).map((p) => p.id)).toEqual([
      'sticks-30',
      'maca-250',
      'lions-mane-100',
      'duo-100',
      'duo-90',
      'reishi-100',
    ])
  })

  it.each([
    ['говядина 105г', ['beef-105']],
    ['капучино', ['cappuccino-90']],
    ['лимон лайм', ['lemon-90']],
    ['ежовик капсулы', ['lions-mane-90', 'duo-90']],
    ['рейиш', ['reishi-100', 'reishi-90']],
  ])('finds %s', (query, ids) => {
    expect(searchProducts(catalog, query).map((p) => p.id)).toEqual(ids)
  })

  it('quotes all available products and creates a PDF with a valid final cross-reference', async () => {
    const lines = catalog
      .filter((p) => p.available)
      .map(({ id, price, title }) => ({ id, price, title, quantity: 9999 }))
    const quote = quoteWholesaleOrder(lines, initialCatalog)!
    expect(quote.orderItems).toHaveLength(14)
    expect(quote.orderTotal).toBe(orderTotal(quote.orderItems))
    const pdf = makePDF(quote.orderItems)
    expect(pdf.type).toBe('application/pdf')
    const bytes = new Uint8Array(await pdf.arrayBuffer())
    const end = new TextDecoder().decode(bytes.slice(-96))
    const offset = Number(/startxref\s+(\d+)\s+%%EOF/.exec(end)?.[1])
    expect(new TextDecoder().decode(bytes.slice(offset, offset + 4))).toBe('xref')
  })
})
