import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { prisma } from '@/lib/prisma'
import { POST } from '@/app/api/analytics/events/route'
import { SalesFunnel } from '@/app/admin/components/SalesFunnel'
import { salesFunnel } from './sales-funnel'

vi.mock('server-only', () => ({}))

describe.skipIf(!process.env.DATABASE_URL?.startsWith('postgresql://localhost/ih_sales_test?host=/private/tmp/'))('sales funnel against disposable PostgreSQL', () => {
  it('links only server-paid orders, deduplicates sessions and preserves skipped steps', async () => {
    const visit = () => 'v1-' + crypto.randomUUID()
    const a = visit(), b = visit()
    const product = await prisma.product.create({ data: {
      title: 'Бульон', brand: 'inner', price: 42, tildaUid: crypto.randomUUID(),
    } })
    const productId = product.id
    const event = (sessionId: string, type: string, offset: number) => ({
      sessionId, type, brand: 'sprint-power', path: '/cart', occurredAt: new Date(Date.now() - 10000 + offset),
      meta: { productId, productIds: [productId, productId], price: 24, availability: 'unavailable', deviceType: 'mobile', channel: 'yandex' },
    })
    const result = await POST(new Request('https://innerhealth.ru/api/analytics/events', {
      method: 'POST', headers: { host: 'innerhealth.ru' },
      body: JSON.stringify([
        event(a, 'PAGE_VIEW', 1), event(a, 'CART_ADD', 3), event(a, 'PRODUCT_VIEW', 2),
        event(a, 'CART_ADD', 4), event(a, 'CHECKOUT_START', 5), event(b, 'CHECKOUT_START', 1),
        event(b, 'CART_ADD', 2), event(b, 'ORDER_CREATED', 3),
      ]),
    }))
    expect(result.status).toBe(200)
    const bot = visit()
    for (const batch of [[event(bot, 'PAGE_VIEW', 1)], [event(bot, 'PRODUCT_VIEW', 2), event(bot, 'CART_ADD', 3)]]) {
      const response = await POST(new Request('https://innerhealth.ru/api/analytics/events', {
        method: 'POST', headers: { host: 'innerhealth.ru', 'user-agent': 'Mozilla/5.0 HeadlessChrome/135' },
        body: JSON.stringify(batch),
      }))
      expect(response.status).toBe(200)
    }
    expect(await prisma.analyticsEvent.count({ where: { sessionId: bot, isBot: true } })).toBe(3)
    const order = await prisma.order.create({ data: {
      total: 24, brand: 'inner', analyticsVisitId: a, status: 'pending',
      items: { create: [{ productId, quantity: 2, price: 12 }] },
    } })
    await prisma.order.createMany({ data: [
      { brand: 'inner', status: 'paid', total: 12, analyticsVisitId: a, deletedAt: new Date() },
      { brand: 'sprint-power', status: 'paid', total: 50, analyticsVisitId: a },
      { brand: 'inner', status: 'paid', total: 40 },
    ] })
    expect((await salesFunnel('inner')).total.paid).toBe(0)
    await prisma.order.update({ where: { id: order.id }, data: { status: 'paid' } })
    const report = await salesFunnel('inner')
    expect(report).toMatchObject({ robots: 1, paid: 2, revenue: 64, afterCart: 1, paidAfterCart: 1,
      total: { visits: 2, views: 1, carts: 2, checkouts: 2, paid: 1, paidOrders: 1, revenue: 24 },
      products: [{ orders: 1, views: 1, converted: 1, unavailable: 1, min: 24, max: 24, checkouts: 2 }],
    })
    expect(report.sources.get('Яндекс · поиск')?.paid).toBe(1)
    expect(report.platforms.get('Телефон')?.visits).toBe(2)
    expect((await salesFunnel('sprint-power')).total.visits).toBe(0)
    expect((await salesFunnel('inner', new Date(Date.now() + 60000))).paid).toBe(0)
    const markup = renderToStaticMarkup(<SalesFunnel report={report} />)
    expect(markup).toContain('Воронка продаж')
    expect(markup).toContain('Бульон')
    expect(markup).not.toContain(a)
  })
})
