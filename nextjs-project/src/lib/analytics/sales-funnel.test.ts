import { isRobot } from './robot'
import { describe, expect, it, vi } from 'vitest'
import { checkoutReport } from './sales-funnel'
import { salesTouches } from './sales-touch'
import { channelForEntry } from './visit'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

describe('sales attribution', () => {
  it('recognizes automated traffic without treating a phone model as a crawler', () => {
    for (const ua of ['YandexBot/3', 'Googlebot/2', 'HeadlessChrome/135']) expect(isRobot(ua)).toBe(true)
    for (const ua of [null, 'Android 14 CUBOT/1', 'iPhone Mobile Safari', 'Chrome/135']) expect(isRobot(ua)).toBe(false)
  })
  it('excludes robot checkouts, preserves payments and separates local filtering from network time', () => {
    const sample = { status: 'ACTIVE', currentStep: 'DELIVERY', deliveryMethod: 'ozon_pvz', order: null,
      events: [{ eventType: 'CHECKOUT_STARTED', metadata: { isBot: true } }] }
    const report = checkoutReport([sample, { ...sample, order: { brand: 'inner', status: 'paid', deletedAt: null } },
      { ...sample, events: [
        { metadata: { action: 'ozon_points_loaded', data: { durationMs: 2, local: true } } },
        { metadata: { action: 'ozon_points_failed', data: { durationMs: 8000, reason: 'timeout' } } },
      ] }], 'inner')
    expect(report.total).toMatchObject({ count: 2, paid: 1 })
    expect(report.latency.map(row => row.p95)).toEqual([2, 8000])
    expect(report.observations.get('Ozon · ПВЗ · истекло время ожидания')?.count).toBe(1)
  })

  it('prioritizes campaign tags over referrers and ignores internal navigation', () => {
    const entry = (query: string, ref = 'https://yandex.ru/search?q=test') => channelForEntry(query, ref, 'innerhealth.ru')
    expect(entry('')).toBe('yandex')
    expect(entry('?yclid=1')).toBe('paid')
    expect(entry('?utm_medium=Email')).toBe('email')
    expect(entry('', 'https://innerhealth.ru/product')).toBe('direct')
    expect(entry('', 'https://www.google.com')).toBe('google')
    expect(entry('', 'https://notyandex.ru')).toBe('referral')
  })

  it('projects only a bounded selection of fields without contact data or URLs', () => {
    const now = new Date()
    const event = {
      type: 'CHECKOUT_START' as const, occurredAt: new Date(0), path: '/cart?email=private',
      sessionId: 'v1-' + crypto.randomUUID(), meta: { channel: 'private', productIds: ['p1', 'p1', '+7 123'], phone: 'private' },
    }
    expect(salesTouches(event, 'inner', now)).toEqual([{
      visit: event.sessionId, occurredAt: now, productId: 'p1', brand: 'inner', device: 'unknown', channel: 'unknown', step: 'CHECKOUT_START',
    }])
    expect(salesTouches({ ...event, type: 'ORDER_CREATED' }, 'inner', now)).toEqual([])
  })

  it('counts each issue once per checkout and distinguishes recovery from abandonment', () => {
    const sample = {
      status: 'ABANDONED', currentStep: 'DELIVERY', deliveryMethod: 'ozon_pvz', order: null,
      events: ['ozon_quote_failed', 'ozon_quote_failed', 'ozon_phone_required'].map(action => ({ metadata: { action } })),
    }
    const report = checkoutReport([sample, { ...sample, status: 'COMPLETED', order: { status: 'paid', brand: 'inner', deletedAt: null } }], 'inner')
    expect(report.stops.get('Доставка')).toBe(1)
    expect(report.observations.get('Ozon · ошибка расчёта')).toMatchObject({ count: 2, paid: 1, abandoned: 1 })
  })
})
