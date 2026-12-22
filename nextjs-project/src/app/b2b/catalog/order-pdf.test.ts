import { describe, expect, it } from 'vitest'
import type { WholesaleLine } from '@/lib/wholesale/order'
import { makePDF } from './order-pdf'
import template from './template.json'

function positions(count: number): WholesaleLine[] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i),
    title: `Товар №${i + 1} · 90 капсул`,
    price: 825,
    retail: 1600,
    quantity: 2,
  }))
}

// Read the added ASCII streams using the template's embedded character map.
async function readPages(rows: WholesaleLine[]) {
  const pdf = Buffer.from(await makePDF(rows).arrayBuffer()).toString('latin1')
  const update = pdf.slice(pdf.indexOf('%%EOF') + 5)
  const chars = new Map(Object.entries(template.glyphs).map(([ch, [id]]) => [id, ch]))
  const pages = Array.from(update.matchAll(/\nstream\n([\s\S]*?)endstream/g), ([, stream]) =>
    Array.from(stream.matchAll(/<([0-9a-f]+)> Tj/g), ([, text]) =>
      text.replace(/.{4}/g, (code) => chars.get(parseInt(code, 16)) ?? '?'),
    ),
  )
  expect(update).toContain(`/Count ${pages.length} /Kids`)
  const xrefOffset = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(pdf)?.[1])
  const xref = pdf.slice(xrefOffset)
  expect(xref).toMatch(/^xref\n2 1\n/)
  const offsets = Array.from(xref.matchAll(/^(\d+) 00000 n /gm), (m) => Number(m[1]))
  expect(offsets).toHaveLength(1 + 2 * pages.length)
  offsets.forEach((offset, i) =>
    expect(pdf.slice(offset)).toMatch(new RegExp(`^${i === 0 ? 2 : 20 + i} 0 obj`)),
  )
  return pages
}

describe('wholesale order PDF', () => {
  it.each([
    [20, 1],
    [21, 2],
    [42, 3],
  ])('prints all %i items in order across %i pages', async (count, expected) => {
    const rows = positions(count)
    const pages = await readPages(rows)
    expect(pages).toHaveLength(expected)
    expect(pages.flat().filter((text) => text.startsWith('Товар №'))).toEqual(rows.map((row) => row.title))
    pages.forEach((texts, index) => {
      expect(texts).toContain('Продукт и фасовка')
      if (expected > 1) expect(texts).toContain(`Стр. ${index + 1} из ${expected}`)
      expect(texts.includes('Сумма по РРЦ')).toBe(index === expected - 1)
    })
    const lastPage = pages[expected - 1]
    const total = lastPage.indexOf(`Итого по оптовым ценам · ${count * 2} шт.`)
    expect(total).toBeGreaterThan(0)
    expect(lastPage[total + 1]).toBe((count * 1650).toLocaleString('ru-RU').replace(/\s/g, ' ') + ' ₽')
  })

  it('renders common punctuation missing from the v37 font', async () => {
    const rows = positions(1)
    rows[0].title = 'Коллаген «Лимон» · 10‑20 г'
    expect((await readPages(rows))[0]).toContain('Коллаген "Лимон" · 10-20 г')
  })

  it('moves an entire long SKU and its packaging to the next page', async () => {
    const rows = positions(20)
    const sku = 'Я'.repeat(120)
    rows[19].title = sku + ' · 30 г'
    const pages = await readPages(rows)
    expect(pages).toHaveLength(2)
    expect(pages[0].join('')).not.toContain('ЯЯ')
    expect(pages[1].join('')).toContain(sku)
    expect(pages[1].join('')).toContain('· 30 г')
  })
})
