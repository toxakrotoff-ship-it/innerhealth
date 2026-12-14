import { beforeEach, describe, expect, it, vi } from 'vitest'
import { publishNotice, scanNotices, waitMs } from './unf-notices'

const mock = vi.hoisted(() => ({
  settings: vi.fn(), create: vi.fn(), update: vi.fn(), orders: vi.fn(), errors: vi.fn(), existing: vi.fn(),
  telegram: vi.fn(), max: vi.fn(), snapshot: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  unfControl: { findUnique: mock.settings }, unfNotice: { createMany: mock.create, update: mock.update, findMany: mock.existing },
  $queryRaw: mock.orders, unfTestEvent: { findMany: mock.errors },
} }))
vi.mock('@/lib/telegram-notify', () => ({ sendPackingTelegram: mock.telegram }))
vi.mock('@/lib/max-notify', () => ({ sendPackingMax: mock.max }))
vi.mock('./unf-stock.service', () => ({ readUnfSnapshot: mock.snapshot }))
const item = { id: 'new:demo', time: new Date(), text: 'Учебная проверка' }
const flags = { packing: true, onec: true, alerts: true, alertsSince: new Date(0), createdAt: new Date(0) }
beforeEach(() => {
  vi.resetAllMocks()
  mock.settings.mockResolvedValue(flags)
  mock.create.mockResolvedValue({ count: 1 })
  mock.telegram.mockResolvedValue(2)
  mock.max.mockResolvedValue(1)
})
describe('packing alerts', () => {
  it('does not send previews, old events, duplicates or practice events', async () => {
    mock.settings.mockResolvedValueOnce({ ...flags, alerts: false })
    await publishNotice(item)
    await publishNotice({ ...item, practice: true })
    mock.settings.mockResolvedValueOnce({ ...flags, alertsSince: new Date(item.time.getTime() + 1) })
    await publishNotice(item)
    mock.create.mockResolvedValueOnce({ count: 0 })
    await publishNotice(item)
    expect(mock.telegram).not.toHaveBeenCalled()
    expect(mock.max).not.toHaveBeenCalled()
  })
  it('records independent results without retrying a successful channel', async () => {
    mock.telegram.mockRejectedValueOnce(new Error('timeout'))
    await publishNotice(item)
    expect(mock.max).toHaveBeenCalledTimes(1)
    expect(mock.update).toHaveBeenCalledWith({ where: { id: item.id }, data: { status: 'Telegram ошибка · MAX 1 доставлено' } })
  })
  it('covers new paid orders, waiting, failures and fresh unlinked cards without exposing codes', async () => {
    mock.settings.mockResolvedValue({ ...flags, alerts: false })
    mock.orders.mockResolvedValue([{ id: 'a', number: 42, paid: new Date(Date.now() - waitMs - 1) }])
    mock.errors.mockResolvedValue([{ orderId: 'a', version: 3, failure: 'Код отклонён', order: { source: { orderNumber: 42 } } }])
    mock.snapshot.mockResolvedValue({ rows: [{ title: 'Проба', guid: 'b', first_seen: true, site: null }] })
    mock.existing.mockResolvedValue([])
    expect(await scanNotices()).toEqual({ created: 4 })
    expect(mock.create.mock.calls.map(([arg]) => arg.data[0].id)).toEqual(['new:a','late:a','error:a:3','product:b'])
    expect(mock.telegram).not.toHaveBeenCalled()
    expect(mock.max).not.toHaveBeenCalled()
  })
})
