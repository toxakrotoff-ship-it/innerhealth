import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ products: vi.fn(), categories: vi.fn(), settings: vi.fn(), legal: vi.fn() }))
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
  })

  it('queries only published Sprint products/categories with brand-scoped legal information', async () => {
    const feed = await getYandexFeed('sprint-power')
    expect(mocks.products).toHaveBeenCalledWith(expect.objectContaining({
      where: { isDraft: false, slug: { not: null }, brand: 'sprint-power' },
    }))
    expect(mocks.categories).toHaveBeenCalledWith(expect.objectContaining({ where: { brand: 'sprint-power', isPublished: true } }))
    expect(mocks.settings).toHaveBeenCalledWith(['schema_org_legal_name'], { brandId: 'sprint-power' })
    expect(mocks.legal).toHaveBeenCalledWith('footer', 'footer.legal.fullName', 'sprint-power')
    expect(feed.xml).toContain('<company>ИП Из футера</company>')
  })

  it('includes legacy null brands for Inner and prefers configured legal name', async () => {
    mocks.settings.mockResolvedValue({ schema_org_legal_name: 'Юрлицо магазина' })
    const feed = await getYandexFeed('inner')
    expect(mocks.products.mock.calls[0][0].where.OR).toEqual([{ brand: null }, { brand: { not: 'sprint-power' } }])
    expect(feed.xml).toContain('<company>Юрлицо магазина</company>')
  })
})
