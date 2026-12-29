import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const findMany = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: { product: { findMany } } }))

import { countCatalogProducts, getCatalogProducts, suggestProducts } from './product.service'
import { GET } from '@/app/api/catalog/suggest/route'

const rows = [
  { id: 'sold', title: 'Куриный бульон', slug: 'sticks', price: 2400, sku: null, quantity: 0 },
  { id: 'beef', title: 'Бульон говяжий', slug: 'beef', price: 1400, sku: null, quantity: 1 },
  { id: 'ready', title: 'Бульон куриный сухой', slug: 'chicken', price: 1300, sku: null, quantity: 5 },
]

describe('catalog search service', () => {
  beforeEach(() => {
    findMany.mockReset().mockImplementation(async ({ where }) =>
      rows.filter(row => !where.id || where.id.in.includes(row.id)))
  })

  it('counts, suggests and fetches the same matches in stock order before pagination', async () => {
    const q = 'куриный бульон'
    expect(await countCatalogProducts({ q, brandId: 'inner' })).toBe(2)
    const suggestions = await suggestProducts(q, 8, 'inner')
    expect(suggestions.map(row => [row.id, row.available])).toEqual([['ready', true], ['sold', false]])
    expect(suggestions[0]).not.toHaveProperty('quantity')
    const opts = { q, brandId: 'inner', page: 1, pageSize: 1, sort: 'newest' } as const
    expect(await getCatalogProducts(opts)).toMatchObject({ items: [{ id: 'ready' }], total: 2, hasNextPage: true })
    expect(await getCatalogProducts({ ...opts, page: 2 })).toMatchObject({ items: [{ id: 'sold' }], hasNextPage: false })
    expect((await getCatalogProducts({ ...opts, pageSize: 2 })).items.map(row => row.id)).toEqual(['ready', 'sold'])
    for (const [args] of findMany.mock.calls) {
      expect(args.where).toMatchObject({ isDraft: false, AND: [{ OR: [{ brand: null }, { brand: { not: 'sprint-power' } }] }] })
    }
  })

  it('keeps filters and explicit sort on both suggestions and listing, even with conflicting brand input', async () => {
    const req = new NextRequest('https://innerhealth.ru/api/catalog/suggest?q=бульон&brandFilter=inner&brand=sprint-power&limit=1&promo=1&minPrice=1200&maxPrice=2500&sort=price_desc',
      { headers: { host: 'innerhealth.ru' } })
    const response = await GET(req)
    expect(await response.json()).toMatchObject([{ id: 'sold' }])
    const result = await getCatalogProducts({
      q: 'бульон', page: 1, pageSize: 2, sort: 'price_desc', brands: ['inner'], minPrice: 1200, maxPrice: 2500,
      promoOnly: true, brandId: 'inner',
    })
    expect(result.items.map(row => row.id)).toEqual(['sold', 'beef'])
    expect(findMany.mock.calls[0][0]).toEqual(findMany.mock.calls[1][0])
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: { isDraft: false, AND: [
        { OR: [{ brand: null }, { brand: { not: 'sprint-power' } }] }, { brand: { in: ['inner'] } },
        { price: { gte: 1200, lte: 2500 } }, { priceOld: { not: null } },
      ] },
      orderBy: [{ price: 'desc' }, { createdAt: 'desc' }],
    })
  })

  it('preserves Sprint Power category links and scopes both lookups', async () => {
    const item = { ...rows[0], title: 'Протеин ваниль', sku: 'SP–WHEY-90', categories: [{ category: { slug: 'sp-whey' } }] }
    findMany.mockResolvedValue([item])
    const result = await getCatalogProducts({ q: 'SP-WHEY-90', page: 1, pageSize: 5, brandId: 'sprint-power' })
    expect(result.items[0]).toMatchObject({ primaryCategorySlug: 'sp-whey' })
    expect(findMany).toHaveBeenCalledTimes(2)
    for (const [args] of findMany.mock.calls) {
      expect(args.where).toMatchObject({ isDraft: false, AND: [{ brand: 'sprint-power' }] })
    }
  })
})
