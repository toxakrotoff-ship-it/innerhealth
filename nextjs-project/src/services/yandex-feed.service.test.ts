import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ products: vi.fn(), categories: vi.fn(), settings: vi.fn(), legal: vi.fn(), snapshot: vi.fn() }))
vi.mock('@/services/unf-stock.service', () => ({ readUnfSnapshot: mocks.snapshot }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  product: { findMany: mocks.products }, category: { findMany: mocks.categories },
} }))
vi.mock('@/services/settings.service', () => ({ getSettingsMap: mocks.settings }))
vi.mock('@/services/content-block.service', () => ({ getResolvedBlock: mocks.legal }))
import { getYandexFeed } from './yandex-feed.service'

describe('Yandex feed data source', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.products.mockResolvedValue([])
    mocks.categories.mockResolvedValue([])
    mocks.settings.mockResolvedValue({ schema_org_legal_name: '' })
    mocks.legal.mockResolvedValue({ text: 'ИП Из футера' })
    mocks.snapshot.mockResolvedValue({ stale: true, rows: [] })
  })

  it('queries only published Sprint products/categories with brand-scoped legal information', async () => {
    const feed = await getYandexFeed('sprint-power')
    expect(mocks.snapshot).not.toHaveBeenCalled()
    expect(mocks.products).toHaveBeenCalledWith(expect.objectContaining({
      where: { isDraft: false, slug: { not: null }, brand: 'sprint-power' },
    }))
    expect(mocks.categories).toHaveBeenCalledWith(expect.objectContaining({ where: { brand: 'sprint-power', isPublished: true } }))
    expect(mocks.settings).toHaveBeenCalledWith(['schema_org_legal_name'], { brandId: 'sprint-power' })
    expect(mocks.legal).toHaveBeenCalledWith('footer', 'footer.legal.fullName', 'sprint-power')
    expect(feed.xml).toContain('<company>ИП Из футера</company>')
  })

  it('exports only a matching, current, unique retail barcode and survives missing UNF reports', async () => {
    mocks.categories.mockResolvedValue([{ id: 'c', brand: 'inner', title: 'Каталог', isPublished: true }])
    mocks.products.mockResolvedValue([{
      id: 'p', slug: 'broth', brand: 'inner', title: 'Бульон 105 г', price: 900, quantity: 1,
      description: 'Бульон', photo: '/p.jpg', photos: null, categories: [{ categoryId: 'c' }],
      onecLinks: [{ externalId: 'link' }],
    }])
    const row = { guid: 'link', site: { id: 'p' }, gtin: '04006381333931', flags: [], marking: 'НеМаркируется' }
    mocks.snapshot.mockResolvedValueOnce({ stale: false, rows: [row] })
    expect((await getYandexFeed('inner')).xml).toContain('<barcode>4006381333931</barcode>')
    for (const snapshot of [
      { stale: true, rows: [row] },
      { stale: false, rows: [{ ...row, site: { id: 'other' } }] },
      { stale: false, rows: [{ ...row, guid: 'previous' }] },
      { stale: false, rows: [row, { ...row, guid: 'duplicate' }] },
      { stale: false, rows: [{ ...row, gtin: '04006381333932' }] },
      { stale: false, rows: [{ ...row, flags: ['ПРОВЕРИТЬ GTIN'] }] },
    ]) {
      mocks.snapshot.mockResolvedValueOnce(snapshot)
      expect((await getYandexFeed('inner')).xml).not.toContain('<barcode>')
    }
    mocks.snapshot.mockRejectedValueOnce(new Error('not mounted'))
    const result = await getYandexFeed('inner')
    expect(result.offerCount).toBe(1)
    expect(result.xml).not.toContain('<barcode>')
  })

  it('includes legacy null brands for Inner and prefers configured legal name', async () => {
    mocks.settings.mockResolvedValue({ schema_org_legal_name: 'Юрлицо магазина' })
    const feed = await getYandexFeed('inner')
    expect(mocks.products.mock.calls[0][0].where.OR).toEqual([{ brand: null }, { brand: { not: 'sprint-power' } }])
    expect(feed.xml).toContain('<company>Юрлицо магазина</company>')
  })
})
