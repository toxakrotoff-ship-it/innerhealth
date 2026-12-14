import { describe, expect, it } from 'vitest'
import { readiness, type PilotLine } from './unf-catalog'

function order(id: string, ...missing: string[]): PilotLine[] {
  return ['linked', ...missing].map(productId => ({
    id, productId, title: productId, sku: null, guid: productId === 'linked' ? 'linked' : null,
    recent: true, gift: false, quantity: 1,
  }))
}

describe('UNF pilot coverage', () => {
  it('counts missing products once per order and excludes baskets requiring a third link', () => {
    const [period] = readiness([
      ...order('1', 'A', 'A'), ...order('2', 'B'), ...order('3', 'B', 'A'), ...order('4', 'A', 'B', 'C'),
    ], [], false, [])
    expect(period.gains).toEqual([
      { titles: ['A', 'B'], extraOrders: 3 },
      { titles: ['A'], extraOrders: 1 },
      { titles: ['B'], extraOrders: 1 },
    ])
    expect(period.blockers.find(x => x.title === 'A')?.orders).toBe(3)
  })

  it('finds complementary links even when the products never share a basket', () => {
    const [recent, full] = readiness([
      ...order('1', 'A'), ...order('2', 'B').map(line => ({ ...line, recent: false })),
    ], [], false, [{ reason: 'Сбой', recent: true, count: 2 }, { reason: 'Сбой', recent: false, count: 1 }])
    expect(recent.gains).toEqual([{ titles: ['A'], extraOrders: 1 }])
    expect(full.gains[0]).toEqual({ titles: ['A', 'B'], extraOrders: 2 })
    expect(recent.failures[0].count).toBe(2)
    expect(full.failures[0].count).toBe(3)
  })
})
