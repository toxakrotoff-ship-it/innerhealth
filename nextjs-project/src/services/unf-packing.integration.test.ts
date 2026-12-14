import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import type { CheckResult, UnfAction, UnfRow } from '@/lib/unf-types'
import type { Control, Switches, WorkCommand, WorkDetail, WorkHistory, WorkQueue } from '@/lib/unf-work'
import type * as Packing from './unf-packing.service'
import type * as Stock from './unf-stock.service'

const session = vi.hoisted(() => vi.fn())
vi.mock('server-only', () => ({}))
vi.mock('next-auth', () => ({ getServerSession: session }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))

const url = process.env.UNF_TEST_DATABASE_URL
describe.runIf(!!url)('UNF test packing on PostgreSQL', () => {
  let db: PrismaClient, dir: string, pack: typeof Packing.unfPacking, report: typeof Stock.getUnfReport
  let queue: typeof import('@/app/api/packing/route')
  let details: typeof import('@/app/api/packing/[id]/route')
  let history: typeof import('@/app/api/packing/history/route')
  let control: typeof import('@/app/api/admin/integrations/onec/control/route')
  const prefix = 'ih-unf-it-'
  const adminId = prefix + 'admin', staffId = prefix + 'staff'
  const a = prefix + 'a', b = prefix + 'b', productId = prefix + 'p'
  const itemId = a + '-item'
  const guid = randomUUID()
  const gtin = '04006381333931'
  const code = '01' + gtin + '215ABCxyz12345693ABCD'
  const another = code.replace('123456', '654321')
  const row = { guid, gtin, marking: 'НеМаркируется', title: 'Тест', sku: 'ABC', flags: [],
    physical: 21, allocated: 1, estimated: 20, difference: 0, site: {
      id: productId, title: 'Тест', sku: null, quantity: 20, reserved: 0, aged: 0, legacy: 5, trashed: 0, unexported: 0, review: 0,
    } }
  const marked = { ...row, marking: 'Бакалея' }
  async function snapshot(rows: UnfRow[] = [row], status = 'OK', stamp = new Date().toISOString()) {
    await writeFile(join(dir, 'latest.json'), JSON.stringify({ source: 'УНФ ИП · OData', warehouse: 'Тест', time: stamp, rows }))
    await writeFile(join(dir, 'status.json'), JSON.stringify({ status, time: stamp }))
  }
  async function act(order: string, action: UnfAction, version?: number) {
    const current = version ?? (await pack(order)).version
    return pack(order, { adminId, action: { ...action, version: current } })
  }
  function login(id = adminId, role = 'ADMIN') {
    session.mockResolvedValue({ user: { id, role, sessionVersion: 0 } })
  }
  const workPath = '/api/packing'
  const controlPath = '/api/admin/integrations/onec/control?brand=inner'
  const request = (path: string, body?: unknown) => new Request('https://localhost' + path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  const context = (id: string) => ({ params: Promise.resolve({ id }) })
  const getDetail = (id: string) => details.GET(request(workPath + '/' + id), context(id))
  const postDetail = (id: string, body: unknown) => details.POST(request(workPath + '/' + id, body), context(id))
  const postHistory = (value: string) => history.POST(request(workPath + '/history', { code: value }))
  const changeControl = (body: Partial<Switches>) => control.POST(request(controlPath, body))
  async function success<T>(response: Response): Promise<T> {
    const body = await response.json()
    expect(response.status, JSON.stringify(body.error)).toBe(200)
    return body
  }
  const detail = async (id: string) => success<WorkDetail>(await getDetail(id))
  const list = async () => success<WorkQueue>(await queue.GET(request(workPath)))
  async function command(id: string, action: WorkCommand | UnfAction) {
    const { version } = await detail(id)
    return success<WorkDetail>(await postDetail(id, { ...action, version }))
  }
  const scan = (order: string, value = code, scenario: CheckResult = 'success', version?: number) =>
    act(order, { action: 'scan', itemId: order + '-item', code: value, scenario }, version)
  const finish = () => act(a, { action: 'finish' })
  const ordinary = (id = itemId) => act(a, { action: 'ordinary', itemId: id, enabled: true })
  async function businessData() {
    const id = { startsWith: prefix }
    return {
      orders: await db.order.findMany({ where: { id }, orderBy: { id: 'asc' } }),
      items: await db.orderItem.findMany({ where: { orderId: id }, orderBy: { id: 'asc' } }),
      quantities: await db.product.findMany({ where: { id }, orderBy: { id: 'asc' }, select: { id: true, quantity: true } }),
      outbox: await db.onecOutboxEvent.findMany({ where: { sourceId: id }, orderBy: { id: 'asc' } }),
    }
  }
  async function clean() {
    await db.unfNotice.deleteMany()
    await db.unfControl.deleteMany()
    await db.unfWork.deleteMany({ where: { practice: true } })
    await db.onecOutboxEvent.deleteMany({ where: { sourceId: { startsWith: prefix } } })
    await db.ycpCheckout.deleteMany({ where: { orderId: { startsWith: prefix } } })
    await db.orderItem.deleteMany({ where: { orderId: { startsWith: prefix } } })
    await db.order.deleteMany({ where: { id: { startsWith: prefix } } })
    await db.product.deleteMany({ where: { id: { startsWith: prefix } } })
    await db.user.deleteMany({ where: { id: { in: [adminId, staffId] } } })
  }
  beforeAll(async () => {
    const target = new URL(url!)
    if (!['localhost', '127.0.0.1'].includes(target.hostname) || target.pathname !== '/innerhealth_unf_test') throw Error('Local test database required')
    dir = await mkdtemp(join(tmpdir(), 'unf-reports-'))
    vi.stubEnv('UNF_SNAPSHOT_DIR', dir)
    vi.stubEnv('DATABASE_URL', url!)
    db = (await import('@/lib/prisma')).prisma
    pack = (await import('./unf-packing.service')).unfPacking
    report = (await import('./unf-stock.service')).getUnfReport
    queue = await import('@/app/api/packing/route')
    details = await import('@/app/api/packing/[id]/route')
    history = await import('@/app/api/packing/history/route')
    control = await import('@/app/api/admin/integrations/onec/control/route')
  })
  beforeEach(async () => {
    await clean()
    await snapshot()
    login()
    await db.user.createMany({ data: [
      { id: adminId, role: 'ADMIN', name: 'Администратор', email: adminId + '@example.invalid', password: 'disabled' },
      { id: staffId, role: 'PACKER', name: 'Сборщик', email: staffId + '@example.invalid', password: 'disabled' },
    ] })
    await db.product.create({ data: { id: productId, tildaUid: productId, title: 'Тест', brand: 'inner', price: 1, quantity: 20 } })
    await db.onecProductLink.create({ data: { brand: 'inner', productId, externalId: guid } })
    for (const id of [a, b]) await db.order.create({ data: { id, total: 1, brand: 'inner', status: 'paid',
      items: { create: { id: id + '-item', productId, price: 1, quantity: 1 } } } })
    for (const id of [a, b]) await command(id, { action: 'claim' })
  })
  afterAll(async () => {
    if (db) { await clean(); await db.$disconnect() }
    if (dir) await rm(dir, { recursive: true })
    vi.unstubAllEnvs()
  })

  it('serializes concurrent scans at one version and isolates corrections by order', async () => {
    const before = await businessData()
    await expect(finish()).rejects.toMatchObject({ status: 409 })
    const { version } = await pack(a)
    const runs = await Promise.allSettled([scan(a, code, 'success', version), scan(a, another, 'success', version)])
    expect(runs.map(x => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    const state = await finish()
    expect(state).toMatchObject({ stage: 'packed', finished: true, canSell: true })
    expect(JSON.stringify(state)).not.toContain('ABCxyz')
    const remove = { action: 'remove', scanId: state.items[0].scans[0].id } as const
    await expect(act(a, remove)).rejects.toMatchObject({ status: 409 })
    await act(a, { action: 'reopen' })
    await expect(act(b, remove)).rejects.toMatchObject({ status: 404 })
    expect((await act(a, remove)).items[0].scans).toEqual([])
    expect(await businessData()).toEqual(before)
  })

  it('accepts one simultaneous use of the same serial across orders', async () => {
    const results = await Promise.allSettled([scan(a), scan(b, ']d2' + code.replace('93ABCD', '93xxxx'))])
    expect(results.map(x => x.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await db.unfTestScan.count({ where: { itemId: { startsWith: prefix } } })).toBe(1)
  })

  it('blocks foreign lines, wrong GTIN, duplicates in catalog, deleted, pending and foreign orders', async () => {
    await expect(act(a, { action: 'scan', itemId: b + '-item', code, scenario: 'success' })).rejects.toMatchObject({ status: 404 })
    await expect(scan(a, code.replace(gtin, '04623955947143'))).rejects.toMatchObject({ status: 409 })
    await snapshot([row, { ...row, guid: randomUUID() }])
    await expect(scan(a)).rejects.toMatchObject({ status: 409 })
    for (const data of [{ status: 'pending' }, { status: 'paid', brand: 'sprint-power' }, { brand: 'inner', deletedAt: new Date() }]) {
      await db.order.update({ where: { id: a }, data })
      await expect(scan(a, code, 'success', 0)).rejects.toMatchObject({ status: 404 })
    }
  })

  it('shows live missing mappings and refuses stale or broken reports', async () => {
    await db.onecProductLink.deleteMany({ where: { productId } })
    await db.onecOutboxEvent.create({ data: { brand: 'inner', sourceId: a, idempotencyKey: a, eventType: 'ORDER_PAID', payload: {} } })
    expect((await report()).missing).toContainEqual({ productId, title: 'Тест', orders: 1, units: 1, sku: null })
    await expect(scan(a)).rejects.toMatchObject({ status: 409 })
    await expect(ordinary()).rejects.toMatchObject({ status: 409 })
    await db.onecProductLink.create({ data: { productId, brand: 'inner', externalId: guid } })
    await snapshot([row], 'ERROR')
    await expect(scan(a)).rejects.toMatchObject({ status: 409 })
    await snapshot([marked], 'OK', '2020-01-01T00:00:00+00:00')
    const stale = await report()
    expect(stale.stale).toBe(true)
    expect(stale.readiness.map(window => window.ready)).toEqual([0, 0])
    await writeFile(join(dir, 'latest.json'), '{')
    await expect(pack(a)).rejects.toMatchObject({ status: 503 })
  })

  it('requires an authenticated session, inner stock, versioned JSON and a known action', async () => {
    const stock = await import('@/app/api/admin/integrations/onec/stock/route')
    const path = '/api/admin/integrations/onec/stock?brand='
    expect((await stock.GET(request(path + 'inner'))).status).toBe(200)
    expect((await stock.GET(request(path + 'sprint-power'))).status).toBe(404)
    const { version } = await detail(a)
    const valid = { action: 'scan', itemId, code, scenario: 'success', version }
    for (const body of [{ action: 'cancel' }, { action: 'refund', version }, { ...valid, scenario: 'real' }, { ...valid, send: true }]) {
      expect((await postDetail(a, body)).status).toBe(400)
    }
    expect((await postDetail(a, valid)).status).toBe(200)
    expect((await postDetail(a, valid)).status).toBe(409)
    session.mockResolvedValueOnce(null)
    expect((await getDetail(a)).status).toBe(401)
  })

  it('checks packing rights in the database on every request, including already open sessions', async () => {
    expect(await list()).toMatchObject({ admin: true, me: { id: adminId } })
    const { version } = await command(a, { action: 'release' })
    const where = { id: staffId }
    async function forbidden() {
      expect((await queue.GET(request(workPath))).status).toBe(403)
      expect((await getDetail(a)).status).toBe(403)
      expect((await postDetail(a, { action: 'claim', version })).status).toBe(403)
      expect((await postHistory(code)).status).toBe(403)
    }
    for (const role of ['USER', 'PARTNER', 'WRITER'] as const) {
      await db.user.update({ where, data: { role, canPack: false } })
      login(staffId, role)
      await forbidden()
    }
    await db.user.update({ where, data: { canPack: true } })
    expect(await list()).toMatchObject({ admin: false, me: { id: staffId } })
    expect((await getDetail(a)).status).toBe(200)
    expect((await control.GET(request(controlPath))).status).toBe(403)
    await db.user.update({ where, data: { canPack: false } })
    await forbidden()
    await db.user.update({ where, data: { role: 'PACKER' } })
    login(staffId, 'PACKER')
    expect(await list()).toMatchObject({ admin: false, me: { id: staffId } })
    expect((await changeControl({ packing: false })).status).toBe(403)
    await db.user.update({ where, data: { role: 'USER' } })
    await forbidden()
    await db.user.update({ where, data: { role: 'PACKER', sessionVersion: 1 } })
    await forbidden()
    login()
    expect((await detail(a)).owner).toBeNull()
    await db.user.update({ where: { id: adminId }, data: { sessionVersion: 1 } })
    expect((await control.GET(request(controlPath))).status).toBe(403)
  })

  it('serializes claims and blocks edits from a previous owner, including an administrator', async () => {
    const before = await businessData()
    const released = await command(a, { action: 'release' })
    expect(released.owner).toBeNull()
    expect((await postDetail(a, { action: 'scan', itemId, code, scenario: 'success', version: released.version })).status).toBe(409)
    const claim = { action: 'claim', version: released.version }
    const competing = await Promise.all([postDetail(a, claim), postDetail(a, claim)])
    expect(competing.map(r => r.status).sort()).toEqual([200, 409])
    const owner = await detail(a)
    expect(owner.owner?.id).toBe(adminId)
    const moved = await command(a, { action: 'transfer', userId: staffId })
    expect(moved.owner?.id).toBe(staffId)
    const edit = { action: 'scan', itemId, code, scenario: 'success' }
    expect((await postDetail(a, { ...edit, version: owner.version })).status).toBe(409)
    expect((await postDetail(a, { ...edit, version: moved.version })).status).toBe(409)
    login(staffId, 'PACKER')
    expect((await list()).rows.find(r => r.id === a)?.owner?.id).toBe(staffId)
    expect((await postDetail(a, { ...edit, version: moved.version })).status).toBe(200)
    const transferred = await command(a, { action: 'transfer', userId: adminId })
    expect(transferred.owner?.id).toBe(adminId)
    expect((await postDetail(a, { action: 'finish', version: transferred.version })).status).toBe(409)
    login()
    expect((await command(a, { action: 'finish' })).stage).toBe('packed')
    expect(await businessData()).toEqual(before)
  })

  it('records damaged and unreadable items and requires a fix before completion', async () => {
    await scan(a)
    for (const kind of ['damaged', 'unreadable'] as const) {
      const blocked = await command(a, { action: 'problem', itemId, kind })
      expect(blocked.problem).toEqual({ itemId, kind })
      expect((await list()).rows.find(r => r.id === a)).toMatchObject({ status: 'problem', problem: { kind, itemId } })
      expect((await postDetail(a, { action: 'finish', version: blocked.version })).status).toBe(409)
      expect((await command(a, { action: 'fix' })).problem).toBeNull()
    }
    expect((await command(a, { action: 'finish' })).stage).toBe('packed')
    const blocked = await command(a, { action: 'problem', itemId, kind: 'damaged' })
    expect((await postDetail(a, { action: 'sell', scenario: 'success', version: blocked.version })).status).toBe(409)
    await command(a, { action: 'fix' })
    expect((await command(a, { action: 'sell', scenario: 'success' })).stage).toBe('sold')
  })

  it('searches by complete unit identity without exposing the raw code or a matching suffix from another order', async () => {
    const first = await scan(a)
    const second = await scan(b, code.replace('ABCxyz', 'ABCXYZ'))
    expect((await postHistory('3456')).status).toBe(400)
    expect((await postHistory(gtin)).status).toBe(400)
    const result = await success<WorkHistory>(await postHistory(']d2' + code.replace('93ABCD', '93zzzz')))
    expect(result.events).toContainEqual(expect.objectContaining({ orderNumber: first.orderNumber, practice: false, tail: '3456' }))
    expect(result.events.some(e => e.orderNumber === second.orderNumber)).toBe(false)
    expect(JSON.stringify(result)).not.toContain('ABCxyz')
    expect(JSON.stringify(result)).not.toContain('@example.invalid')
  })

  it('creates a separate exercise with repeated items without creating even a temporary customer order', async () => {
    const before = await businessData()
    const counts = async () => Promise.all([db.order.count(), db.orderItem.count(), db.onecOutboxEvent.count()])
    const initial = await counts()
    const create = (productIds: string[]) => queue.POST(request(workPath, { productIds }))
    expect((await create([])).status).toBe(400)
    expect((await create(Array(6).fill(productId))).status).toBe(400)
    expect((await create([productId, prefix + 'unknown'])).status).toBe(409)
    const { id } = await success<{ id: string }>(await create([productId, productId]))
    expect(await counts()).toEqual(initial)
    expect((await list()).rows.find(r => r.id === id)).toMatchObject({ practice: true, owner: null, total: 2 })
    const exercise = await command(id, { action: 'claim' })
    expect(exercise).toMatchObject({ practice: true, owner: { id: adminId }, items: [{ quantity: 2 }] })
    const line = exercise.items[0].id
    await command(id, { action: 'scan', itemId: line, code, scenario: 'success' })
    expect((await command(id, { action: 'scan', itemId: line, code: another, scenario: 'success' })).canFinish).toBe(true)
    expect((await command(id, { action: 'finish' })).stage).toBe('packed')
    const result = await success<WorkHistory>(await postHistory(code))
    expect(result.events).toContainEqual(expect.objectContaining({ orderNumber: exercise.orderNumber, practice: true, tail: '3456' }))
    expect(await counts()).toEqual(initial)
    expect(await businessData()).toEqual(before)
  })

  it('enforces administrative switches server-side and restores them without enabling notifications', async () => {
    const before = await businessData()
    const current = async () => success<Control>(await control.GET(request(controlPath)))
    expect(await current()).toMatchObject({ packing: true, onec: true, checking: true, fiscal: true, alerts: false })
    expect((await control.GET(request(controlPath.split('?')[0]))).status).toBe(404)
    expect((await control.GET(request(controlPath.replace('inner', 'sprint-power')))).status).toBe(404)
    async function disabled(key: Exclude<keyof Switches, 'alerts'>, check: () => Promise<void>) {
      try {
        expect((await changeControl({ [key]: false })).status).toBe(200)
        expect((await current())[key]).toBe(false)
        await check()
      } finally {
        expect((await changeControl({ [key]: true })).status).toBe(200)
      }
    }
    const state = await detail(a)
    const attempt = { action: 'scan', itemId, code, scenario: 'success', version: state.version }
    await disabled('packing', async () => {
      expect((await queue.GET(request(workPath))).status).toBe(503)
      expect((await getDetail(a)).status).toBe(503)
      expect((await postDetail(a, attempt)).status).toBe(503)
      expect((await postHistory(code)).status).toBe(503)
    })
    await disabled('onec', async () => {
      const stock = await import('@/app/api/admin/integrations/onec/stock/route')
      expect((await stock.GET(request('/api/admin/integrations/onec/stock?brand=inner'))).status).toBe(503)
      expect((await postDetail(a, attempt)).status).toBe(503)
    })
    await disabled('checking', async () => {
      expect((await postDetail(a, attempt)).status).toBe(503)
    })
    expect((await detail(a)).version).toBe(state.version)
    const scanId = (await scan(a)).items[0].scans[0].id
    const packed = await finish()
    await disabled('fiscal', async () => {
      expect((await postDetail(a, { action: 'sell', scenario: 'success', version: packed.version })).status).toBe(503)
    })
    const sold = await command(a, { action: 'sell', scenario: 'success' })
    await disabled('fiscal', async () => {
      expect((await postDetail(a, { action: 'return', itemId, scanId, version: sold.version })).status).toBe(503)
    })
    expect((await detail(a)).stage).toBe('sold')
    expect((await current()).alerts).toBe(false)
    expect(await businessData()).toEqual(before)
  })

  it('keeps unconfirmed markings blocked and rechecks the catalog before a sale', async () => {
    for (const marking of [null, 'НеизвестнаяГруппа']) {
      await snapshot([{ ...row, marking }])
      expect((await pack(a)).items[0].mode).toBe('blocked')
      await expect(ordinary()).rejects.toMatchObject({ status: 409 })
      await expect(scan(a)).rejects.toMatchObject({ status: 409 })
    }
    await snapshot([marked])
    expect((await pack(a)).items[0].mode).toBe('marked')
    await expect(ordinary()).rejects.toMatchObject({ status: 409 })
    await scan(a)
    await finish()
    await snapshot([{ ...marked, gtin: '04623955947143' }])
    expect((await pack(a)).canSell).toBe(false)
    await expect(act(a, { action: 'sell', scenario: 'success' })).rejects.toMatchObject({ status: 409 })
    await act(a, { action: 'reopen' })
    await expect(finish()).rejects.toMatchObject({ status: 409 })
  })

  it('preserves the original scan on failed replacement and never packs rejected codes', async () => {
    const first = await scan(a, code, 'invalid')
    const scanId = first.items[0].scans[0].id
    expect(first.canFinish).toBe(false)
    await expect(finish()).rejects.toMatchObject({ status: 409 })
    await expect(ordinary()).rejects.toMatchObject({ status: 409 })
    await scan(b, another)
    const replace = (value: string, scenario: CheckResult) => act(a, { action: 'replace', scanId, code: value, scenario })
    await expect(replace(another, 'success')).rejects.toMatchObject({ status: 409 })
    await expect(replace('short', 'success')).rejects.toMatchObject({ status: 400 })
    expect(await pack(a)).toEqual(first)
    const rejected = await replace(code.replace('123456', '000011'), 'sold')
    expect(rejected.items[0].scans[0].result).toBe('sold')
    await expect(finish()).rejects.toMatchObject({ status: 409 })
    const corrected = await act(a, { action: 'replace', scanId: rejected.items[0].scans[0].id,
      code: code.replace('123456', '000022'), scenario: 'success' })
    expect(corrected.canFinish).toBe(true)
    expect(corrected.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId, tail: '3456' }), expect.objectContaining({ itemId, tail: '0022' }),
    ]))
    expect(JSON.stringify(corrected.history)).not.toContain('ABCxyz')
  })

  it('distinguishes an offline check from an accepted check with a lost response', async () => {
    const offline = await scan(a, code, 'offline')
    const scanId = offline.items[0].scans[0].id
    expect(offline.canFinish).toBe(false)
    await expect(act(a, { action: 'reconcile', scanId })).rejects.toMatchObject({ status: 409 })
    const retried = await act(a, { action: 'retry', scanId })
    expect(retried.items[0].scans).toMatchObject([{ id: scanId, result: 'success' }])
    expect(retried.canFinish).toBe(true)
    const timeout = await scan(b, another, 'timeout')
    const pending = timeout.items[0].scans[0].id
    expect(timeout.canFinish).toBe(false)
    await expect(act(b, { action: 'retry', scanId: pending })).rejects.toMatchObject({ status: 409 })
    await expect(act(b, { action: 'remove', scanId: pending })).rejects.toMatchObject({ status: 409 })
    await expect(act(b, { action: 'cancel' })).rejects.toMatchObject({ status: 409 })
    const resolved = await act(b, { action: 'reconcile', scanId: pending })
    expect(resolved.items[0].scans).toMatchObject([{ id: pending, result: 'success' }])
    expect(resolved.canFinish).toBe(true)
    expect((await report()).readiness.every(window => window.failures.length > 0)).toBe(true)
  })

  it('reconciles one accepted sale and prevents duplicate sends even from another tab', async () => {
    const before = await businessData()
    await scan(a)
    await finish()
    expect((await act(a, { action: 'sell', scenario: 'offline' })).stage).toBe('packed')
    const pending = await act(a, { action: 'sell', scenario: 'timeout' })
    expect(pending).toMatchObject({ stage: 'pending', canSell: false })
    const accepted = await db.unfTestCompletion.findUniqueOrThrow({ where: { orderId: a } })
    expect(accepted.saleId).toBeTruthy()
    expect(accepted.acceptedAt).toBeInstanceOf(Date)
    await expect(act(a, { action: 'sell', scenario: 'success' })).rejects.toMatchObject({ status: 409 })
    await expect(act(a, { action: 'reopen' })).rejects.toMatchObject({ status: 409 })
    await expect(act(a, { action: 'cancel' })).rejects.toMatchObject({ status: 409 })
    const sold = await act(a, { action: 'resolve' }, pending.version)
    expect(sold.stage).toBe('sold')
    await expect(act(a, { action: 'resolve' }, pending.version)).rejects.toMatchObject({ status: 409 })
    await expect(act(a, { action: 'sell', scenario: 'success' })).rejects.toMatchObject({ status: 409 })
    expect(await db.unfTestCompletion.findUniqueOrThrow({ where: { orderId: a } })).toMatchObject({
      saleId: accepted.saleId, acceptedAt: accepted.acceptedAt,
    })
    expect(await businessData()).toEqual(before)
  })

  it('packs gifts by quantity after manual review and returns one unit per fresh action', async () => {
    const gift = prefix + 'gift'
    const giftItem = prefix + 'gift-item'
    const giftGuid = randomUUID()
    await db.product.create({ data: { id: gift, tildaUid: gift, title: 'Подарок', brand: 'inner', price: 1, quantity: 8 } })
    await db.orderItem.create({ data: { id: giftItem, orderId: a, productId: gift, price: 0, isGift: true, quantity: 2 } })
    await snapshot([marked])
    const mixed = await scan(a)
    const scanId = mixed.items.find(i => i.id === itemId)!.scans[0].id
    expect(mixed.canFinish).toBe(false)
    await expect(ordinary(giftItem)).rejects.toMatchObject({ status: 409 })
    await db.onecProductLink.create({ data: { productId: gift, brand: 'inner', externalId: giftGuid } })
    await expect(ordinary(giftItem)).rejects.toMatchObject({ status: 409 })
    await snapshot([marked, { ...row, guid: giftGuid, gtin: '04623955947143', site: { ...row.site, id: gift } }])
    const before = await businessData()
    expect((await pack(a)).items.find(i => i.id === giftItem)).toMatchObject({ mode: 'review', isGift: true })
    const pick = (quantity: number) => act(a, { action: 'pick', itemId: giftItem, quantity })
    await expect(pick(1)).rejects.toMatchObject({ status: 409 })
    await ordinary(giftItem)
    await expect(pick(3)).rejects.toMatchObject({ status: 409 })
    expect((await pick(1)).canFinish).toBe(false)
    expect((await pick(2)).canFinish).toBe(true)
    await finish()
    const giveBack = { action: 'return', itemId: giftItem } as const
    await expect(act(a, giveBack)).rejects.toMatchObject({ status: 409 })
    const sold = await act(a, { action: 'sell', scenario: 'success' })
    expect(sold.stage).toBe('sold')
    const partial = await act(a, giveBack, sold.version)
    expect(partial.stage).toBe('partial')
    expect(partial.items.find(i => i.id === giftItem)?.returned).toBe(1)
    await expect(act(a, giveBack, sold.version)).rejects.toMatchObject({ status: 409 })
    const returnScan = { action: 'return', itemId, scanId } as const
    expect((await act(a, returnScan)).stage).toBe('partial')
    await expect(act(a, returnScan)).rejects.toMatchObject({ status: 409 })
    expect((await act(a, giveBack)).stage).toBe('returned')
    await expect(act(a, giveBack)).rejects.toMatchObject({ status: 409 })
    await expect(scan(b)).rejects.toMatchObject({ status: 409 })
    expect(await businessData()).toEqual(before)
  })

  it('releases the code on simulated cancellation before sale only', async () => {
    const before = await businessData()
    await scan(a)
    await finish()
    const cancelled = await act(a, { action: 'cancel' })
    expect(cancelled.stage).toBe('cancelled')
    await expect(act(a, { action: 'sell', scenario: 'success' })).rejects.toMatchObject({ status: 409 })
    expect((await scan(b)).canFinish).toBe(true)
    expect(await businessData()).toEqual(before)
  })

  it('counts complete orders, one gift per order and the incremental gain of a mapping pair without an outbox event', async () => {
    await snapshot([marked])
    const [initial30, initial90] = (await report()).readiness
    const x = prefix + 'x', y = prefix + 'y'
    await db.product.createMany({ data: [x, y].map(id => ({ id, tildaUid: id, title: id, price: 1, brand: 'inner' })) })
    await db.orderItem.createMany({ data: [
      { orderId: a, productId: x, quantity: 2, isGift: true, price: 0 },
      { orderId: a, productId: x, quantity: 1, isGift: true, price: 0 },
      { orderId: b, productId: x, quantity: 1, isGift: false, price: 1 },
      { orderId: b, productId: y, quantity: 1, isGift: false, price: 1 },
    ] })
    await db.order.update({ where: { id: b }, data: { createdAt: new Date(Date.now() - 45 * 86400_000) } })
    for (const id of [prefix + 'unlinked', prefix + 'ycp']) {
      await db.order.create({ data: {
        id, total: 1, brand: 'inner', status: 'paid',
        items: { create: { productId: id.endsWith('ycp') ? productId : x, price: 1, quantity: 1 } },
      } })
    }
    const ycp = prefix + 'ycp'
    await db.ycpCheckout.create({ data: {
      orderId: ycp, brand: 'inner', sessionId: ycp, requestHash: ycp, reservedItems: [], delivery: {}, deliveryStatuses: [],
    } })
    await expect(pack(ycp)).rejects.toMatchObject({ status: 404 })
    const [recent, full] = (await report()).readiness
    expect(recent).toMatchObject({
      days: 30, total: initial30.total, pilot: initial30.pilot - 1, gifts: initial30.gifts + 1,
      linked: initial30.linked - 2, ready: initial30.ready - 2,
    })
    expect(full).toMatchObject({
      days: 90, total: initial90.total + 1, pilot: initial90.pilot, gifts: initial90.gifts + 1,
      linked: initial90.linked - 2, ready: initial90.ready - 2,
    })
    expect(full.blockers).toContainEqual(expect.objectContaining({ title: x, orders: 2 }))
    expect(recent.gains).toContainEqual({ titles: [x], extraOrders: 1 })
    expect(full.gains).toContainEqual({ titles: [x, y], extraOrders: 2 })
  })
})
