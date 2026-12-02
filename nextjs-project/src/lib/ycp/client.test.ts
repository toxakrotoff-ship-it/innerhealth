import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
import { callYcpApi } from '@/lib/ycp/client'

const fetchMock = vi.fn()

describe('YCP outgoing API client', () => {
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('YCP_INNER_API_TOKEN', 'inner-outgoing-api-token')
    vi.stubEnv('YCP_SPRINT_POWER_API_TOKEN', 'sprint-outgoing-api-token')
    vi.stubEnv('YCP_INNER_TOKEN', 'incoming-webhook-secret')
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  it.each([['inner', 'inner-outgoing-api-token'], ['sprint-power', 'sprint-outgoing-api-token']] as const)(
    'uses the distinct outgoing token for %s', async (brand, token) => {
      await callYcpApi(brand, 'external-order-1', 'cancel')
      expect(fetchMock).toHaveBeenCalledWith('https://api.ycp.yandex.net/v1/orders/external-order-1/cancel', expect.objectContaining({
        method: 'POST', redirect: 'error', cache: 'no-store', headers: { Authorization: `Bearer ${token}` }, signal: expect.any(AbortSignal),
      }))
    },
  )

  it('encodes external ids as a single path segment on the fixed Yandex origin', async () => {
    await callYcpApi('inner', 'https://elsewhere.example/a?token=1#x', 'cancel')
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.ycp.yandex.net/v1/orders/https%3A%2F%2Felsewhere.example%2Fa%3Ftoken%3D1%23x/cancel')
  })

  it('sends unit marking codes as JSON including a deliberately absent code', async () => {
    const payload = { items: [{ order_item_id: 'unit-1', marking_code: null }, { order_item_id: 'unit-2', marking_code: 'code-2' }] }
    await callYcpApi('inner', 'external-order-1', 'marking-codes', payload)
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: 'Bearer inner-outgoing-api-token', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  })

  it('never substitutes a webhook or another storefront token for a missing API token', async () => {
    vi.stubEnv('YCP_INNER_API_TOKEN', '')
    await expect(callYcpApi('inner', 'external-order-1', 'cancel')).rejects.toMatchObject({ status: 503 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([200, 401, 409, 500])('requires the documented 204 acknowledgement, rejects HTTP %s', async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status }))
    await expect(callYcpApi('inner', 'external-order-1', 'cancel')).rejects.toMatchObject({ status: 502 })
  })

  it('reports an ambiguous network failure without automatically retrying a mutation', async () => {
    fetchMock.mockRejectedValue(new TypeError('network failed'))
    await expect(callYcpApi('inner', 'external-order-1', 'cancel')).rejects.toMatchObject({ status: 502 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
