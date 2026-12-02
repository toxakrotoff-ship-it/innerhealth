import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { GET as events } from './events/route'
import { GET as attempts } from './events/[id]/attempts/route'
import { GET as detail } from './events/[id]/route'
import { POST as retry } from './events/[id]/retry/route'
import { GET as suggest } from './products/suggest/route'
import { GET as products, POST as link } from './products/route'
import { OnecExchangeError } from '@/services/onec-exchange.service'

const mocks = vi.hoisted(() => ({ admin: vi.fn(), events: vi.fn(), products: vi.fn(), link: vi.fn(), attempts: vi.fn(), detail: vi.fn(), retry: vi.fn(), suggest: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/require-admin', () => ({ requireAdminSession: mocks.admin }))
vi.mock('@/services/onec-worker.service', () => ({ listOnecAttempts: mocks.attempts }))
vi.mock('@/services/onec-exchange.service', () => ({
  listOnecEvents: mocks.events, listOnecProductLinks: mocks.products, createOnecProductLink: mocks.link,
  getOnecEvent: mocks.detail, retryOnecEvent: mocks.retry, suggestOnecProducts: mocks.suggest,
  OnecExchangeError: class extends Error { constructor(message: string, readonly status: number) { super(message) } },
}))

function request(query = '', body?: unknown) {
  return new Request(`http://localhost/api/admin/integrations/onec/products${query}`, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
}

describe('1C admin foundation API', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.admin.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } })
    mocks.events.mockResolvedValue({ items: [], total: 0 })
    mocks.products.mockResolvedValue({ items: [], total: 0 })
    mocks.link.mockResolvedValue({ id: 'link-1' })
    mocks.attempts.mockResolvedValue({ items: [], total: 0 })
    mocks.detail.mockResolvedValue({ id: 'event-1' })
    mocks.retry.mockResolvedValue({ id: 'event-1', status: 'PENDING' })
    mocks.suggest.mockResolvedValue([])
  })

  it.each([401, 403])('requires an administrator for every endpoint (%s)', async status => {
    mocks.admin.mockResolvedValue(NextResponse.json({ error: 'Denied' }, { status }))
    expect((await events(request())).status).toBe(status)
    expect((await products(request())).status).toBe(status)
    expect((await attempts(request(), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(status)
    expect((await link(request('', { productId: 'p1', externalId: 'e1' }))).status).toBe(status)
    expect((await detail(request(), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(status)
    expect((await retry(request('', { expectedAttemptCount: 5 }), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(status)
    expect((await suggest(request('?q=SKU'))).status).toBe(status)
    expect(mocks.events).not.toHaveBeenCalled()
    expect(mocks.products).not.toHaveBeenCalled()
    expect(mocks.link).not.toHaveBeenCalled()
    expect(mocks.attempts).not.toHaveBeenCalled()
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(mocks.retry).not.toHaveBeenCalled()
    expect(mocks.suggest).not.toHaveBeenCalled()
  })

  it('passes the selected storefront and bounded pagination to the journal and product queries', async () => {
    expect((await events(request('?brand=sprint-power&page=2&pageSize=10'))).headers.get('cache-control')).toBe('no-store')
    expect(mocks.events).toHaveBeenCalledWith('sprint-power', 2, 10, { status: undefined, orderNumber: undefined })
    expect((await products(request('?brand=inner'))).status).toBe(200)
    expect(mocks.products).toHaveBeenCalledWith('inner', 1, 30)
  })

  it.each(['?brand=unknown', '?page=-1', '?pageSize=101', '?page=abc'])('rejects invalid scope or pagination %s', async query => {
    expect((await events(request(query))).status).toBe(400)
    expect((await products(request(query))).status).toBe(400)
    expect((await attempts(request(query), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(400)
    expect((await link(request(query, { productId: 'p1', externalId: 'e1' }))).status).toBe(400)
    expect(mocks.events).not.toHaveBeenCalled()
    expect(mocks.link).not.toHaveBeenCalled()
    expect(mocks.attempts).not.toHaveBeenCalled()
  })

  it('creates only an explicit product mapping in the selected storefront', async () => {
    expect((await link(request('?brand=sprint-power', { productId: ' p1 ', externalId: ' e1 ' }))).status).toBe(200)
    expect(mocks.link).toHaveBeenCalledWith('sprint-power', 'p1', 'e1')
  })

  it.each([{}, { productId: '', externalId: 'e1' }, { productId: 'p1', externalId: 'e1', brand: 'inner' }])('rejects an invalid mapping body', async body => {
    expect((await link(request('', body))).status).toBe(400)
    expect(mocks.link).not.toHaveBeenCalled()
  })

  it('rejects malformed JSON', async () => {
    expect((await link(new Request('http://localhost/products', { method: 'POST', body: '{' }))).status).toBe(400)
  })

  it.each([404, 409])('returns domain errors without changing their status (%s)', async status => {
    mocks.link.mockRejectedValue(new OnecExchangeError('Mapping rejected', status))
    expect((await link(request('', { productId: 'p1', externalId: 'e1' }))).status).toBe(status)
  })

  it('reports conflicting external IDs', async () => {
    mocks.link.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Conflict', { code: 'P2002', clientVersion: 'test' }))
    expect((await link(request('', { productId: 'p1', externalId: 'e1' }))).status).toBe(409)
  })

  it('does not expose database details in failures', async () => {
    mocks.events.mockRejectedValue(new Error('private connection details'))
    mocks.products.mockRejectedValue(new Error('private connection details'))
    mocks.link.mockRejectedValue(new Error('private connection details'))
    mocks.attempts.mockRejectedValue(new Error('private connection details'))
    const responses = [await events(request()), await products(request()), await link(request('', { productId: 'p1', externalId: 'e1' })),
      await attempts(request(), { params: Promise.resolve({ id: 'event-1' }) })]
    for (const response of responses) {
      expect(response.status).toBe(500)
      expect(await response.text()).not.toContain('private')
    }
  })

  it('returns scoped and paginated attempt history without caching', async () => {
    const response = await attempts(request('?brand=sprint-power&page=2&pageSize=10'), { params: Promise.resolve({ id: 'event-1' }) })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.attempts).toHaveBeenCalledExactlyOnceWith('sprint-power', 'event-1', 2, 10)
  })

  it('returns 404 for an absent event or an event outside the selected storefront', async () => {
    mocks.attempts.mockRejectedValue(new OnecExchangeError('Not found', 404))
    expect((await attempts(request(), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(404)
  })

  it('validates event filters and passes the selected order and status', async () => {
    expect((await events(request('?brand=inner&status=FAILED&orderNumber=123'))).status).toBe(200)
    expect(mocks.events).toHaveBeenCalledWith('inner', 1, 30, { status: 'FAILED', orderNumber: 123 })
    for (const query of ['?status=unknown', '?orderNumber=abc', '?orderNumber=0']) expect((await events(request(query))).status).toBe(400)
  })

  it('returns event detail only in the selected storefront', async () => {
    const response = await detail(request('?brand=sprint-power'), { params: Promise.resolve({ id: 'event-1' }) })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.detail).toHaveBeenCalledWith('sprint-power', 'event-1')
    mocks.detail.mockRejectedValue(new OnecExchangeError('Not found', 404))
    expect((await detail(request(), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(404)
  })

  it('takes the retry actor from the session and uses the observed attempt count', async () => {
    expect((await retry(request('?brand=sprint-power', { expectedAttemptCount: 5 }), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(200)
    expect(mocks.retry).toHaveBeenCalledWith('sprint-power', 'event-1', 'admin-1', 5)
    mocks.retry.mockRejectedValue(new OnecExchangeError('Changed', 409))
    expect((await retry(request('', { expectedAttemptCount: 5 }), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(409)
  })

  it.each([{}, { expectedAttemptCount: -1 }, { expectedAttemptCount: '5' }, { expectedAttemptCount: 5, actorId: 'another-admin' }])('rejects invalid or forged retry input', async body => {
    expect((await retry(request('', body), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(400)
    expect(mocks.retry).not.toHaveBeenCalled()
  })

  it('requires an actor ID and valid scope before requeuing', async () => {
    expect((await retry(request('?brand=unknown', { expectedAttemptCount: 5 }), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(400)
    mocks.admin.mockResolvedValue({ user: { role: 'ADMIN' } })
    expect((await retry(request('', { expectedAttemptCount: 5 }), { params: Promise.resolve({ id: 'event-1' }) })).status).toBe(401)
    expect(mocks.retry).not.toHaveBeenCalled()
  })

  it('searches products within a validated storefront and bounds the search input', async () => {
    expect((await suggest(request('?brand=sprint-power&q=SKU'))).status).toBe(200)
    expect(mocks.suggest).toHaveBeenCalledWith('sprint-power', 'SKU')
    expect((await suggest(request('?q=x'))).status).toBe(400)
    expect((await suggest(request('?brand=unknown&q=SKU'))).status).toBe(400)
  })
})
