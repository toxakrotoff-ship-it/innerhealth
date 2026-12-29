import { describe, expect, it, vi } from 'vitest'
import { sanitizeCartActivityData } from '@/lib/cart-activity'
import { OzonDeliveryError } from './client'
import { ozonErrorResponse } from './http'
import { OzonCheckoutError } from './parcel'

vi.mock('server-only', () => ({}))
vi.mock('./config', () => ({}))
vi.mock('@/lib/rate-limit', () => ({}))

describe('Ozon delivery diagnostics', () => {
  it.each(['network', 'invalid_response', 'timeout'] as const)('reports %s without the provider message', async failure => {
    const error = new OzonDeliveryError(504, failure)
    error.message = 'private data'
    const response = ozonErrorResponse(error)
    expect(response.status).toBe(502)
    expect(response.headers.get('X-Delivery-Reason')).toBe(failure)
    expect(await response.json()).toEqual({ error: 'Доставка Ozon временно недоступна. Попробуйте позже.' })
  })

  it('allows a closed set of checkout reasons and preserves the public message', async () => {
    const response = ozonErrorResponse(new OzonCheckoutError('Сообщение', 400, 'recipient_unavailable'))
    expect(response.status).toBe(400)
    const reason = response.headers.get('X-Delivery-Reason')
    expect(sanitizeCartActivityData({ reason, phone: 'private' })).toEqual({ reason: 'recipient_unavailable' })
    expect(await response.json()).toEqual({ error: 'Сообщение' })
    expect(ozonErrorResponse(new Error('private')).headers.get('X-Delivery-Reason')).toBe('http')
  })
})
