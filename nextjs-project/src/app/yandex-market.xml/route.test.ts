import { beforeEach, describe, expect, it, vi } from 'vitest'

const getFeed = vi.hoisted(() => vi.fn())
vi.mock('@/services/yandex-feed.service', () => ({ getYandexFeed: getFeed }))
import { GET } from './route'

describe('public Yandex feed route', () => {
  beforeEach(() => vi.clearAllMocks())

  it('returns XML and locks brand to the actual storefront domain', async () => {
    getFeed.mockResolvedValue({ xml: '<yml_catalog/>', offerCount: 1, skippedCount: 0 })
    const response = await GET(new Request('https://sprintpower.ru/yandex-market.xml?brand=inner', {
      headers: { host: 'sprintpower.ru', 'x-brand': 'inner' },
    }))
    expect(getFeed).toHaveBeenCalledWith('sprint-power')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('<yml_catalog/>')
  })

  it('signals temporary failure instead of a successful empty catalogue', async () => {
    getFeed.mockRejectedValue(new Error('database unavailable'))
    const response = await GET(new Request('https://innerhealth.ru/yandex-market.xml'))
    expect(response.status).toBe(503)
    expect(response.headers.get('retry-after')).toBe('60')
  })
})
