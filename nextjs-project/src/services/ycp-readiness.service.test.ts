import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('server-only', () => ({}))
const mocks = vi.hoisted(() => ({ query: vi.fn(), configuration: vi.fn(), feed: vi.fn() }))
vi.mock('@/lib/prisma', () => ({ prisma: { $queryRaw: mocks.query } }))
vi.mock('@/lib/ycp/config', () => ({ getYcpConfigurationStatus: mocks.configuration }))
vi.mock('@/services/yandex-feed.service', () => ({ getYandexFeed: mocks.feed }))
import { getYcpReadiness } from './ycp-readiness.service'

describe('YCP launch readiness', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.unstubAllEnvs()
    mocks.query.mockResolvedValue([{ ready: true }])
    mocks.configuration.mockReturnValue({ enabled: true, configurationReady: true, issues: [] })
    mocks.feed.mockResolvedValue({ offerCount: 5, checkoutEligibleCount: 3 })
  })
  it('checks both storefront feeds independently and returns only public URLs and status', async () => {
    const result = await getYcpReadiness()
    expect(result.readyForCabinetTest).toBe(true)
    expect(result.storefronts.map(s => [s.brandId, s.feedUrl])).toEqual([
      ['inner', 'https://innerhealth.ru/yandex-market.xml'], ['sprint-power', 'https://sprintpower.ru/yandex-market.xml'],
    ])
    expect(mocks.feed).toHaveBeenCalledWith('inner')
    expect(mocks.feed).toHaveBeenCalledWith('sprint-power')
  })
  it('does not claim disabled checkout is ready for a real cabinet connection test', async () => {
    mocks.configuration.mockReturnValue({ enabled: false, configurationReady: true, issues: [] })
    const result = await getYcpReadiness()
    expect(result.readyForCabinetTest).toBe(false)
    expect(result.storefronts.every(s => s.issues.includes('YCP_CHECKOUT_DISABLED'))).toBe(true)
  })
  it('holds launch if migrations or checkout-eligible products are absent', async () => {
    mocks.query.mockResolvedValue([{ ready: false }])
    mocks.feed.mockResolvedValue({ offerCount: 5, checkoutEligibleCount: 0 })
    const result = await getYcpReadiness()
    expect(result.readyForCabinetTest).toBe(false)
    expect(result.storefronts[0].issues).toEqual(expect.arrayContaining(['DATABASE_MIGRATIONS', 'FEED_HAS_NO_CHECKOUT_ELIGIBLE_OFFERS']))
  })
  it('never prints database failure details or credentials in malformed site URLs', async () => {
    mocks.query.mockRejectedValue(new Error('private-database-secret'))
    vi.stubEnv('NEXT_PUBLIC_INNER_SITE_URL', 'https://user:private-password@innerhealth.ru/wrong-path?token=private-query')
    const result = await getYcpReadiness()
    const text = JSON.stringify(result)
    expect(text).not.toContain('private-')
    expect(result.storefronts[0].issues).toContain('HTTPS_SITE_URL')
    expect(result.migrationsReady).toBe(false)
    vi.unstubAllEnvs()
  })
  it('does not treat two storefronts on the same domain as an isolated launch', async () => {
    vi.stubEnv('NEXT_PUBLIC_SPRINT_POWER_SITE_URL', 'https://innerhealth.ru')
    const result = await getYcpReadiness()
    expect(result.readyForCabinetTest).toBe(false)
    expect(result.storefronts.every(s => s.issues.includes('STOREFRONT_DOMAIN'))).toBe(true)
    vi.unstubAllEnvs()
  })
})
