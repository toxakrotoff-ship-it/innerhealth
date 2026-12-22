import { money as fmt, orderTotal, type WholesaleLine } from '@/lib/wholesale/order'
import template from './template.json'

const { form64, glyphs } = template
const wine = '.4 .114 .196'
const ink = '.195 .15 .126'
const titleWidth = 274
const rowHeight = 25
const lineHeight = 13
const firstRow = 141
// Leave room for all three totals above the notes at y=736.
const lastRowLimit = 650

function glyph(char: string) {
  return glyphs[char as keyof typeof glyphs] ?? glyphs['?']
}

function wrapTitle(title: string) {
  const lines: string[] = []
  let line = ''
  let width = 0
  // v37 embeds only straight quotes, the ASCII hyphen and two dashes.
  const text = title
    .normalize()
    .replace(/[«»„“”]/g, '"')
    .replace(/[’‘]/g, "'")
    .replace(/[‐‑−]/g, '-')
  for (const word of text.trim().split(/\s+/)) {
    const chars = Array.from(word)
    const wordWidth = chars.reduce((sum, char) => sum + glyph(char)[1] * 10, 0)
    if (line && width + glyph(' ')[1] * 10 + wordWidth > titleWidth) {
      lines.push(line)
      line = ''
      width = 0
    }
    if (line) {
      line += ' '
      width += glyph(' ')[1] * 10
    }
    // A long SKU may have no spaces at all.
    for (const char of chars) {
      const advance = glyph(char)[1] * 10
      if (width + advance > titleWidth) {
        lines.push(line)
        line = ''
        width = 0
      }
      line += char
      width += advance
    }
  }
  return [...lines, line]
}

type PrintRow = { row: WholesaleLine; lines: string[]; y: number }

function paginate(rows: WholesaleLine[]) {
  const pages: PrintRow[][] = [[]]
  let y = firstRow
  for (const row of rows) {
    const lines = wrapTitle(row.title)
    const height = rowHeight + (lines.length - 1) * lineHeight
    if (y > firstRow && y + height > lastRowLimit) {
      pages.push([])
      y = firstRow
    }
    pages[pages.length - 1].push({ row, lines, y })
    y += height
  }
  return pages
}

function renderPage(
  page: PrintRow[],
  number: number,
  totalPages: number,
  totals: [string, number, number][],
  date: string,
) {
  let stream = 'q\n'
  function rule(y: number) {
    stream += `.86 .83 .79 RG 0.5 w 34 ${842 - y} m 561 ${842 - y} l S\n`
  }
  function put(
    value: string | number,
    x: number,
    y: number,
    size: number,
    max: number,
    right = false,
    color = ink,
  ) {
    const gs = Array.from(String(value).replace(/\s/g, ' '), glyph)
    const w = gs.reduce((s, g) => s + g[1], 0)
    size = Math.min(size, max / w)
    const left = (right ? x - w * size : x).toFixed(2)
    const encoded = gs.map((g) => g[0].toString(16).padStart(4, '0')).join('')
    stream += `${color} rg BT /M ${size.toFixed(2)} Tf 1 0 0 1 ${left} ${842 - y} Tm <${encoded}> Tj ET\n`
  }
  put(date, 561, 55, 11, 100, true)
  if (totalPages > 1) put(`Стр. ${number} из ${totalPages}`, 561, 74, 10, 120, true)
  const columns = ['Продукт и фасовка', 'Шт.', 'Опт за шт.', 'Сумма']
  columns.forEach((title, i) => put(title, [34, 352, 450, 561][i], 111, 10, 90, !!i, wine))
  rule(122)
  let bottom = firstRow
  for (const { row, lines, y } of page) {
    lines.forEach((line, i) => put(line, 34, y + i * lineHeight, 10, titleWidth))
    put(row.quantity, 352, y, 10, 39, true)
    put(fmt(row.price), 450, y, 10, 91, true)
    put(fmt(row.price * row.quantity), 561, y, 10, 103, true)
    bottom = y + (lines.length - 1) * lineHeight
    rule(bottom + 8)
  }
  if (number === totalPages) {
    let y = bottom + rowHeight + 13
    for (const [label, value, size] of totals) {
      put(label, 34, y, size, 320, false, size === 14 ? wine : ink)
      put(fmt(value), 561, y, size, 185, true, size === 14 ? wine : ink)
      y += 25
    }
  }
  put('РРЦ — рекомендуемая розничная цена.', 34, 736, 10, 525)
  put('Доставка в сумму не включена. Наличие и условия поставки подтвердит менеджер.', 34, 755, 10, 525)
  return stream + 'Q\n'
}

// Incremental update of the v37 template. Its /Pages object is 2, the original
// letterhead is stream 20, and all new objects share the existing fonts and logo.
export function makePDF(rows: WholesaleLine[]) {
  const bytes = Uint8Array.from(atob(form64), (c) => c.charCodeAt(0))
  const prev = Number(/startxref\s+(\d+)/.exec(new TextDecoder().decode(bytes.slice(-128)))![1])
  const pages = paginate(rows)
  const amount = orderTotal(rows)
  const base = rows.reduce((sum, row) => sum + row.retail * row.quantity, 0)
  const count = rows.reduce((sum, row) => sum + row.quantity, 0)
  const totals: [string, number, number][] = [
    ['Сумма по РРЦ', base, 11],
    ['Разница', base - amount, 11],
    [`Итого по оптовым ценам · ${count} шт.`, amount, 14],
  ]
  const date = new Date().toLocaleDateString('ru-RU')
  const kids = pages.map((_, i) => `${21 + 2 * i} 0 R`).join(' ')
  // All text is hex-encoded, so string offsets below are byte offsets.
  let update = '\n'
  const entry = () => String(bytes.length + update.length).padStart(10, '0') + ' 00000 n \n'
  const pagesEntry = entry()
  update += `2 0 obj\n<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>\nendobj\n`
  let entries = ''
  pages.forEach((page, i) => {
    const id = 21 + 2 * i
    const stream = renderPage(page, i + 1, pages.length, totals, date)
    entries += entry()
    update += `${id} 0 obj\n<< /Type /Page /MediaBox [0 0 595 842] /Parent 2 0 R /Resources << /XObject << /fzFrm0 7 0 R >> /Font << /P 14 0 R /M 8 0 R >> >> /Contents [20 0 R ${id + 1} 0 R] >>\nendobj\n`
    entries += entry()
    update += `${id + 1} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}endstream\nendobj\n`
  })
  const xref = bytes.length + update.length
  update += `xref\n2 1\n${pagesEntry}21 ${2 * pages.length}\n${entries}`
  update += `trailer\n<< /Root 1 0 R /Size ${21 + 2 * pages.length} /Prev ${prev} >>\nstartxref\n${xref}\n%%EOF\n`
  return new Blob([bytes, update], { type: 'application/pdf' })
}
