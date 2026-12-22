import { NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initialCatalog, publishedProducts, quoteWholesaleOrder } from '@/lib/wholesale/catalog'
import { itemTitle } from '@/lib/wholesale/model'
import { GET, PATCH } from './route'
import { GET as version } from '@/app/api/b2b/catalog/version/route'

const db = vi.hoisted(() => ({ findUniqueOrThrow: vi.fn(), updateMany: vi.fn() }))
const authorize = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: { wholesaleCatalog: db } }))
vi.mock('@/lib/require-admin', () => ({ requireAdminSession: authorize }))

const url = 'http://localhost/api/admin/b2b/catalog'
const item = initialCatalog[1]
const update = { action: 'save', item, create: false, version: 3 }
const prices = { action: 'prices', ids: [item.id], target: 'price', percent: -5.5, version: 3 }
function patch(data: unknown) {
  return PATCH(new Request(url, { method: 'PATCH', body: JSON.stringify(data) }))
}

describe('Wholesale editor', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    authorize.mockResolvedValue({ user: { role: 'ADMIN' } })
    db.findUniqueOrThrow.mockResolvedValue({ version: 3, items: null, presentation: null })
    db.updateMany.mockResolvedValue({ count: 1 })
  })

  it('requires admin access and scopes the catalog to Inner Health', async () => {
    authorize.mockResolvedValueOnce(new NextResponse(null, { status: 403 }))
    expect((await patch(update)).status).toBe(403)
    expect((await GET(new Request(url + '?brand=sprint-power'))).status).toBe(404)
    expect((await version(new Request(url, { headers: { host: 'sprintpower.ru' } }))).status).toBe(404)
    expect(db.findUniqueOrThrow).not.toHaveBeenCalled()
  })

  it('only exposes the revision for public export checks', async () => {
    db.findUniqueOrThrow.mockResolvedValueOnce({ version: 3 })
    const result = await version(new Request('http://localhost/api/b2b/catalog/version'))
    expect(db.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { brand: 'inner' },
      select: { version: true },
    })
    expect(result.headers.get('cache-control')).toContain('no-store')
    expect(await result.json()).toEqual({ version: 3 })
  })

  it('publishes a rounded percentage change only for selected items and prices', async () => {
    const response = await patch(prices)
    expect(response.status).toBe(200)
    const state = await response.json()
    expect(state.version).toBe(4)
    expect(state.items[1]).toEqual({ ...item, price: 1229 })
    expect(state.items[2]).toEqual(initialCatalog[2])
    expect(db.updateMany).toHaveBeenCalledWith({ where: { brand: 'inner', version: 3 }, data: state })
  })

  it('keeps changes from another admin even in a race after reading', async () => {
    expect((await patch({ ...update, version: 2 })).status).toBe(409)
    expect(db.updateMany).not.toHaveBeenCalled()
    db.updateMany.mockResolvedValueOnce({ count: 0 })
    expect((await patch(update)).status).toBe(409)
  })

  it.each([
    { ...prices, ids: [item.id, item.id] },
    { ...prices, ids: ['missing'] },
    { ...prices, percent: -99.99 },
    { ...update, item: { ...item, stock: -1 } },
    { ...update, item: { ...item, image: 'https://example.org/file.jpg' } },
    { ...update, create: true },
    { action: 'presentation', version: 3, url: '/uploads/documents/sprint-power-file.pdf' },
  ])('rejects invalid edits before writing %#', async (data) => {
    expect((await patch(data)).status).toBe(400)
    expect(db.updateMany).not.toHaveBeenCalled()
  })

  it('adds a variant and applies the stock limit on the server without altering previous quotes', async () => {
    const variant = { ...item, photo: null, id: 'new-item', stock: 2, format: '10 г' }
    const state = await (await patch({ ...update, create: true, item: variant })).json()
    expect(state.items.at(-1)).toEqual(variant)
    const line = { id: variant.id, price: item.price, quantity: 2, title: itemTitle(variant) }
    const quote = quoteWholesaleOrder([line], state.items)
    expect(quote?.orderTotal).toBe(2600)
    expect(quoteWholesaleOrder([{ ...line, quantity: 3 }], state.items)).toBeNull()
    for (const change of [
      { price: 1550 },
      { enabled: false },
      { stock: 0 },
      { inStock: false },
      { format: '11 г' },
    ]) {
      expect(quoteWholesaleOrder([line], [{ ...variant, ...change }])).toBeNull()
    }
    expect(publishedProducts([{ ...variant, enabled: false }])).toHaveLength(0)
    expect(quote?.orderItems[0]).toEqual({ ...line, retail: item.retail })
  })
})
