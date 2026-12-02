import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/order-paid-notifications', () => ({ scheduleNotifyAllChannelsAfterOrderPaid: vi.fn() }))
vi.mock('@/lib/ycp/notifications', () => ({ scheduleNotifyYcpOnDeliveryOrder: vi.fn() }))

const service = vi.hoisted(() => ({
  checkBasket: vi.fn(),
  createCheckout: vi.fn(),
  placeCheckout: vi.fn(),
  cancelCheckout: vi.fn(),
  completeDelivery: vi.fn(),
  cancelOrder: vi.fn(),
  updateDeliveryStatus: vi.fn(),
  updateTracking: vi.fn(),
  getOrder: vi.fn(),
}))

vi.mock('@/services/ycp.service', () => service)

import { handleYcpRequest } from '@/lib/ycp/handler'

const innerToken = 'inner-test-token-with-enough-length'
const sprintToken = 'sprint-test-token-with-enough-length'

function request(path: string, options: { token?: string; body?: unknown; host?: string; method?: string } = {}) {
  const host = options.host ?? 'innerhealth.ru'
  const headers = new Headers({ host })
  if (options.token) headers.set('authorization', `Bearer ${options.token}`)
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  return new Request(`https://${host}/api/ycp/v1/${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
}

describe('YCP merchant HTTP boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const [brand, token] of [['INNER', innerToken], ['SPRINT_POWER', sprintToken]]) {
      vi.stubEnv(`YCP_${brand}_ENABLED`, 'true')
      vi.stubEnv(`YCP_${brand}_TOKEN`, token)
      vi.stubEnv(`YCP_${brand}_API_TOKEN`, `${brand}-outgoing-test-api-token`)
      vi.stubEnv(`YCP_${brand}_VAT_PERCENT`, '0')
      vi.stubEnv(`YCP_${brand}_WAREHOUSE_JSON`, JSON.stringify({
        id: `warehouse-${brand}`,
        title: 'Склад',
        address: 'Москва, Тестовая улица, 1',
        phone: '+79991234567',
        self_pickup_options: { enabled: false },
        ycp_delivery_options: { enabled: true },
      }))
    }
  })

  afterEach(() => vi.unstubAllEnvs())

  it.each([undefined, 'wrong-token', sprintToken])('rejects unauthenticated or cross-store token %s', async (token) => {
    const response = await handleYcpRequest(request('checkout/basket/check', {
      token, method: 'POST', body: { items: [{ id: 'product-1', quantity: 1 }] },
    }), ['checkout', 'basket', 'check'])
    expect(response.status).toBe(401)
    expect(service.checkBasket).not.toHaveBeenCalled()
  })

  it('does not let query/header override the real storefront domain', async () => {
    const req = request('endpoints?brand=sprint-power', { token: sprintToken })
    req.headers.set('x-brand', 'sprint-power')
    const response = await handleYcpRequest(req, ['endpoints'])
    expect(response.status).toBe(401)
  })

  it('advertises the required lifecycle endpoints after authentication', async () => {
    const response = await handleYcpRequest(request('endpoints', { token: innerToken }), ['endpoints'])
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(expect.arrayContaining([
      'GET /api/v1/warehouses',
      'POST /api/v1/checkout/basket/check',
      'POST /api/v1/checkout',
      'POST /api/v1/checkout/placed',
      'POST /api/v1/checkout/cancel',
      'POST /api/v1/order/cancel',
      'POST /api/v1/order/delivered',
    ]))
  })

  it('accepts session cancellation query with no request body', async () => {
    service.cancelCheckout.mockResolvedValue(undefined)
    const response = await handleYcpRequest(request('checkout/cancel?session_id=session-1', {
      token: innerToken, method: 'POST',
    }), ['checkout', 'cancel'])
    expect(response.status).toBe(200)
    expect(service.cancelCheckout).toHaveBeenCalledTimes(1)
  })

  it('rejects cancellation without the session id before mutating stock', async () => {
    const response = await handleYcpRequest(request('checkout/cancel', {
      token: innerToken, method: 'POST',
    }), ['checkout', 'cancel'])
    expect(response.status).toBe(400)
    expect(service.cancelCheckout).not.toHaveBeenCalled()
  })

  it.each([0, -1, 1.5])('rejects invalid basket quantity %s', async (quantity) => {
    const response = await handleYcpRequest(request('checkout/basket/check', {
      token: innerToken,
      method: 'POST',
      body: {
        items: [{ id: 'product-1', quantity }],
        offers_id_from_merchant_center: true,
        locality: 'Москва',
        is_health_check: false,
      },
    }), ['checkout', 'basket', 'check'])
    expect(response.status).toBe(400)
    expect(service.checkBasket).not.toHaveBeenCalled()
  })
})
