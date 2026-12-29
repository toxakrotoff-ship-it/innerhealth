import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transitionOrderToPaid } from './order-payment-flow'

const mocks = vi.hoisted(() => ({
  findOrder: vi.fn(), transition: vi.fn(), brand: vi.fn(), shipping: vi.fn(),
  paidNotifications: vi.fn(), after: vi.fn(), telegramReview: vi.fn(), maxReview: vi.fn(), userStatus: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({ after: mocks.after }))
vi.mock('@/services/onec-exchange.service', () => ({ markOrderPaidWithOnecEvent: mocks.transition }))
vi.mock('@/services/order.service', () => ({
  findOrderForWebhook: mocks.findOrder, findOrderBrandIdForNotify: mocks.brand, findOrderWithShipping: mocks.shipping,
}))
vi.mock('@/lib/cdek', () => ({ createCdekOrder: vi.fn() }))
vi.mock('@/lib/ozon-delivery/shipment', () => ({ createOzonShipmentAfterPayment: vi.fn() }))
vi.mock('@/lib/cdek-track-email', () => ({ sendCdekTrackEmailsForOrder: vi.fn() }))
vi.mock('@/lib/telegram-notify', () => ({ notifyTelegramOrderStatusForUser: mocks.userStatus, notifyTelegramCdekTrackForUser: vi.fn(), notifyTelegramPaymentError: mocks.telegramReview }))
vi.mock('@/lib/max-notify', () => ({ notifyMaxOrderStatusForUser: vi.fn(), notifyMaxCdekTrackForUser: vi.fn(), notifyMaxPaymentError: mocks.maxReview }))
vi.mock('@/lib/analytics/order-created-analytics', () => ({ recordOrderCreatedAnalyticsEvent: vi.fn() }))
vi.mock('@/lib/order-paid-notifications', () => ({ scheduleNotifyAllChannelsAfterOrderPaid: mocks.paidNotifications }))

describe('paid order flow with durable 1C event', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.findOrder.mockResolvedValue({ id: 'order-1', status: 'pending', userId: null })
    mocks.brand.mockResolvedValue('inner')
    mocks.shipping.mockResolvedValue(null)
    mocks.transition.mockResolvedValue({ changed: true, previousStatus: 'pending', status: 'paid' })
    mocks.maxReview.mockResolvedValue(undefined)
  })

  it('starts existing shipment and notification actions only after the event transaction commits', async () => {
    expect(await transitionOrderToPaid('order-1', 'webhook')).toMatchObject({ changed: true, status: 'paid' })
    expect(mocks.transition).toHaveBeenCalledExactlyOnceWith('order-1', undefined, undefined)
    expect(mocks.paidNotifications).toHaveBeenCalledExactlyOnceWith('order-1')
    expect(mocks.after).toHaveBeenCalledTimes(2)
    expect(mocks.transition.mock.invocationCallOrder[0]).toBeLessThan(mocks.shipping.mock.invocationCallOrder[0])
  })

  it('does not repeat downstream actions when another callback won the payment transition', async () => {
    mocks.transition.mockResolvedValue({ changed: false, previousStatus: 'paid', status: 'paid' })
    expect((await transitionOrderToPaid('order-1', 'cron-poll')).changed).toBe(false)
    expect(mocks.shipping).not.toHaveBeenCalled()
    expect(mocks.paidNotifications).not.toHaveBeenCalled()
    expect(mocks.after).not.toHaveBeenCalled()
  })

  it('propagates persistence failure for callback retry without starting shipment actions', async () => {
    mocks.transition.mockRejectedValue(new Error('outbox unavailable'))
    await expect(transitionOrderToPaid('order-1', 'webhook')).rejects.toThrow('outbox unavailable')
    expect(mocks.shipping).not.toHaveBeenCalled()
    expect(mocks.paidNotifications).not.toHaveBeenCalled()
  })

  it('alerts staff with the payment reference and amount without paid notices or shipment on stock review', async () => {
    mocks.findOrder.mockResolvedValue({ id: 'order-1', status: 'canceled', userId: 'customer-1' })
    mocks.transition.mockResolvedValue({ changed: true, previousStatus: 'canceled', status: 'payment_review', reviewDetails: { total: 260, paymentId: 'verified-payment-id' } })
    expect(await transitionOrderToPaid('order-1', 'webhook')).toMatchObject({ changed: true, status: 'payment_review' })
    expect(mocks.telegramReview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      orderId: 'order-1', total: 260, brandId: 'inner', context: 'reconciliation',
      errorMessage: expect.stringContaining('verified-payment-id'),
    }))
    expect(mocks.shipping).not.toHaveBeenCalled()
    expect(mocks.paidNotifications).not.toHaveBeenCalled()
    expect(mocks.userStatus).not.toHaveBeenCalled()
    expect(mocks.after).toHaveBeenCalledTimes(1)
    await mocks.after.mock.calls[0][0]()
    expect(mocks.maxReview).toHaveBeenCalledExactlyOnceWith(mocks.telegramReview.mock.calls[0][0])
  })

  it('leaves a repeated confirmed payment under review without repeated alerts', async () => {
    mocks.findOrder.mockResolvedValue({ id: 'order-1', status: 'payment_review', userId: 'customer-1' })
    mocks.transition.mockResolvedValue({ changed: false, previousStatus: 'payment_review', status: 'payment_review' })
    expect(await transitionOrderToPaid('order-1', 'admin-sync')).toMatchObject({ changed: false, status: 'payment_review' })
    expect(mocks.telegramReview).not.toHaveBeenCalled()
    expect(mocks.after).not.toHaveBeenCalled()
    expect(mocks.shipping).not.toHaveBeenCalled()
    expect(mocks.paidNotifications).not.toHaveBeenCalled()
  })

  it('keeps existing duplicate and missing-order short circuits', async () => {
    mocks.findOrder.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'paid' })
    expect((await transitionOrderToPaid('missing', 'webhook')).status).toBe('unknown')
    expect((await transitionOrderToPaid('paid', 'webhook')).changed).toBe(false)
    expect(mocks.transition).not.toHaveBeenCalled()
  })
})
