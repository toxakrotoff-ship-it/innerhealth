import { beforeEach, describe, expect, it, vi } from 'vitest'

const { headers, category, product, giftPromotion } = vi.hoisted(() => ({
  headers: vi.fn(),
  category: { findMany: vi.fn(), findUnique: vi.fn() },
  product: { findMany: vi.fn(), count: vi.fn() },
  giftPromotion: { count: vi.fn() },
}))

vi.mock('server-only', () => ({}))
vi.mock('next/headers', () => ({ headers }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    category, product, giftPromotion, post: { findMany: async () => [] }, seoHub: { findMany: async () => [] },
  },
}))

import sitemap from './sitemap'
import { generateMetadata as categoryMeta } from './(site)/catalog/[categorySlug]/page'
import { generateMetadata as catalogMeta } from './(site)/catalog/page'

const counts = { products: 0, children: 0 }
const categoryRecord = { title: 'Раздел', seoTitle: 'Заголовок редактора', isPublished: true, _count: counts }
const categoryPage = (categorySlug: string) => categoryMeta({ params: Promise.resolve({ categorySlug }) })

describe('storefront search metadata', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    headers.mockResolvedValue(new Headers({ host: 'innerhealth.ru' }))
    category.findUnique.mockResolvedValue(categoryRecord)
    category.findMany.mockResolvedValue([])
    product.findMany.mockResolvedValue([])
    product.count.mockResolvedValue(22)
    giftPromotion.count.mockResolvedValue(0)
  })

  it('uses identical canonical and Open Graph URLs without display or tracking parameters', async () => {
    const params = { view: 'list', sort: 'price_asc', yclid: 'example' }
    const metadata = await catalogMeta({ searchParams: Promise.resolve(params) })
    expect(metadata.alternates?.canonical).toBe('/catalog')
    expect(metadata.openGraph?.url).toBe('/catalog')
    expect(metadata.title).toContain('бульонов')
  })

  it('excludes empty leaves but preserves editor metadata, parents and products without stock', async () => {
    const result = await categoryPage('novinki')
    expect(result.title).toBe(categoryRecord.seoTitle)
    expect(result.robots).toEqual({ index: false, follow: true })
    const countSelect = category.findUnique.mock.calls[0][0].select._count.select
    expect(countSelect.children.where).toEqual({ isPublished: true, brand: 'inner' })
    expect(countSelect.products.where.product).toEqual({
      isDraft: false, slug: { not: null }, OR: [{ brand: null }, { brand: { not: 'sprint-power' } }],
    })
    for (const _count of [{ products: 1, children: 0 }, { products: 0, children: 1 }]) {
      category.findUnique.mockResolvedValueOnce({ ...categoryRecord, _count })
      expect((await categoryPage('novinki')).robots).toBeUndefined()
    }
  })

  it('keeps live promotions indexable even without manual product assignments', async () => {
    expect((await categoryPage('aktsii')).robots).toEqual({ index: false, follow: true })
    product.findMany.mockResolvedValueOnce([{ priceOld: 200, price: 100 }])
    expect((await categoryPage('aktsii')).robots).toBeUndefined()
    category.findUnique.mockResolvedValueOnce(null)
    giftPromotion.count.mockResolvedValueOnce(1)
    expect((await categoryPage('aktsii')).robots).toBeUndefined()
  })

  it('excludes empty categories in the sitemap and lists only the public B2B page for Inner', async () => {
    category.findMany.mockResolvedValueOnce([
      { slug: 'novinki', _count: counts },
      { slug: 'bulony', _count: { ...counts, products: 2 } },
      { slug: 'aktsii', _count: counts },
    ])
    giftPromotion.count.mockResolvedValueOnce(1)
    const paths = (await sitemap()).map(row => new URL(row.url).pathname)
    expect(paths.filter(path => path.startsWith('/b2b'))).toEqual(['/b2b'])
    expect(paths.filter(path => path.startsWith('/catalog/'))).toEqual(['/catalog/bulony', '/catalog/aktsii'])
    expect(category.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { isPublished: true, brand: 'inner' },
    }))

    headers.mockResolvedValueOnce(new Headers({ host: 'sprintpower.ru' }))
    const sprintPaths = (await sitemap()).map(row => new URL(row.url).pathname)
    expect(sprintPaths).not.toContain('/b2b')
  })
})
