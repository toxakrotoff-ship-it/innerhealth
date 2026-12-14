import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { parseUnfCode } from '@/lib/unf-code'
import type { CheckResult, UnfAction, UnfPacking } from '@/lib/unf-types'
import type { WorkCommand, WorkDetail } from '@/lib/unf-work'
import { personSelect, staff, staffFilter } from '@/lib/packing-access'
import { eligibleOrder, lineSelect, practiceLines, issue } from './unf-work'
import { checkWork } from './unf-control'
import { trainingCatalog } from './unf-catalog'
import { readUnfSnapshot, UnfError } from './unf-stock.service'

const version = z.number().int().nonnegative()
const itemId = z.string().min(1).max(200)
const scanId = z.uuid()
const code = z.string().min(1).max(256)
const scenario = z.enum(['success', 'invalid', 'sold', 'offline', 'timeout'])
export const packingAction = z.discriminatedUnion('action', [
  z.strictObject({ version, action: z.enum(['claim','release','fix']) }),
  z.strictObject({ version, action: z.literal('transfer'), userId: z.string().min(1).max(200) }),
  z.strictObject({ version, action: z.literal('problem'), itemId, kind: z.enum(['damaged','unreadable']) }),
  z.strictObject({ version, action: z.literal('scan'), itemId, code, scenario }),
  z.strictObject({ version, action: z.literal('replace'), scanId, code, scenario }),
  z.strictObject({ version, action: z.enum(['remove', 'retry', 'reconcile']), scanId }),
  z.strictObject({ version, action: z.literal('ordinary'), itemId, enabled: z.boolean() }),
  z.strictObject({ version, action: z.literal('pick'), itemId, quantity: z.number().int().nonnegative() }),
  z.strictObject({ version, action: z.enum(['finish', 'reopen', 'cancel', 'resolve']) }),
  z.strictObject({ version, action: z.literal('sell'), scenario: z.enum(['success', 'offline', 'timeout']) }),
  z.strictObject({ version, action: z.literal('return'), itemId, scanId: scanId.optional() }),
])

type Change = { adminId: string; action: UnfAction & { version: number } }
type Tx = Prisma.TransactionClient
type Stage = UnfPacking['stage']
type Line = UnfPacking['items'][number]
type Scan = Line['scans'][number]
type RequestChange = { adminId: string; action: (UnfAction | WorkCommand) & { version: number } }

async function load(tx: Tx, orderId: string, classify: ReturnType<typeof trainingCatalog>, stale: boolean,
  switches: WorkDetail['switches']) {
  const work = await tx.unfWork.findUnique({ where: { id: orderId }, include: {
    completion: true, events: { orderBy: { version: 'desc' } }, lines: true, scans: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  } })
  const order: { orderNumber: number; items: Prisma.OrderItemGetPayload<{ select: typeof lineSelect }>[] } | null = work?.practice
    ? { orderNumber: work.number, items: practiceLines.parse(work.practiceItems).map(i => ({ ...i, product: { ...i.product, sku: i.product.sku ?? null } })) }
    : await tx.order.findFirst({
        where: { ...eligibleOrder, id: orderId },
        select: { orderNumber: true, items: { orderBy: { id: 'asc' }, select: lineSelect } },
      })
  if (!order) throw new UnfError('Оплаченный заказ Inner Health не найден', 404)
  const owner = work?.ownerId ? await tx.user.findFirst({
    where: { ...staffFilter, id: work.ownerId, mustChangePassword: false }, select: personSelect,
  }) : null
  const problem = issue(work)
  const fingerprints = new Map(work?.scans.map(s => [s.id, s.fingerprint]))
  const links = await tx.onecProductLink.findMany({
    where: { brand: 'inner', productId: { in: order.items.map(i => i.productId) } },
    select: { productId: true, externalId: true },
  })
  const codes = new Map(links.map(l => [l.productId, l.externalId.toLowerCase()]))
  const guids = new Map(order.items.map(i => [i.id, codes.get(i.productId)]))
  const items = order.items.map<Line>(({ id, quantity, productId, product, isGift }) => {
    const manual = work?.lines.find(l => l.itemId === id)
    const unfTestScans = work?.scans.filter(s => s.itemId === id) ?? []
    if (product.brand && product.brand !== 'inner') throw new UnfError('Проверьте витрину товара')
    const guid = guids.get(id)
    const card = classify(productId, guid)
    let issue = card.issue
    if (manual && (card.mode !== 'review' || manual.guid !== guid || manual.gtin !== card.gtin)) {
      issue = 'Карточка изменилась. Снимите ручное подтверждение'
    }
    if (unfTestScans.some(s => s.gtin !== card.gtin)) issue = 'GTIN изменился. Снимите прежние коды'
    const picked = manual?.picked ?? unfTestScans.length
    if (quantity <= 0 || picked > quantity || (manual && unfTestScans.length)) issue = 'Проверьте количество'
    const scans = unfTestScans.map(({ id, tail, result, returned }) => ({ id, tail, result: scenario.parse(result), returned }))
    return { ...card, id, quantity, title: product.title, sku: product.sku, isGift, issue, scans,
      mode: manual ? 'ordinary' : card.mode, picked, returned: manual?.returned ?? scans.filter(s => s.returned).length }
  })
  const completion = work?.completion
  const latest = work?.events[0]
  const stage = (latest?.stage ?? (completion ? 'packed' : 'open')) as Stage
  const ready = !problem && !stale && items.length > 0 && items.every(i => !i.issue && i.picked === i.quantity &&
    i.scans.every(s => s.result === 'success') && !i.returned)
  const contents = createHash('sha256').update(JSON.stringify(items.map(i => [
    i.id, guids.get(i.id), i.quantity, i.isGift, i.gtin, i.marking, i.mode, i.scans.map(s => s.id),
  ]))).digest('hex')
  const state: WorkDetail = {
    switches, owner: owner ? staff(owner) : null, practice: !!work?.practice, problem,
    orderNumber: order.orderNumber, version: latest?.version ?? 0, stage, finished: stage !== 'open', stale, items,
    canFinish: stage === 'open' && ready,
    canSell: stage === 'packed' && ready && completion?.contents === contents,
    history: (work?.events ?? []).map(({ actor, version, createdAt, label, itemId, scanId, tail, operationId }) =>
      ({ actor: actor ?? undefined, version, time: createdAt.toISOString(), label, itemId, scanId, tail, operationId })),
  }
  return { state, guids, contents, completion, fingerprints }
}

const errors: Record<Exclude<CheckResult, 'success'>, string> = {
  invalid: 'Код отклонён', sold: 'Код уже продан', offline: 'Сервис недоступен', timeout: 'Ответ потерян',
}

type Detail = { item?: Line; scan?: Pick<Scan, 'id' | 'tail'>; operationId?: string; failure?: string }
function journal(tx: Tx, orderId: string, adminId: string, actor: string, data: Loaded) {
  const { state, fingerprints } = data
  let sequence = state.version
  const events: Prisma.UnfTestEventCreateManyInput[] = []
  function log(stage: Stage, label: string, detail: Detail = {}) {
    events.push({ orderId, adminId, actor, title: detail.item?.title,
      fingerprint: detail.scan ? fingerprints.get(detail.scan.id) : undefined, version: ++sequence, stage, label, itemId: detail.item?.id,
      scanId: detail.scan?.id, tail: detail.scan?.tail, operationId: detail.operationId, failure: detail.failure })
  }
  function batch(stage: Stage, label: string, operationId?: string) {
    for (const item of state.items) {
      for (const scan of item.scans) log(stage, label, { item, scan, operationId })
      if (item.mode === 'ordinary') log(stage, label + ' · ' + item.picked + ' шт.', { item, operationId })
    }
    if (!events.length) log(stage, label, { operationId })
  }
  return { log, batch, save: () => tx.unfTestEvent.createMany({ data: events }) }
}

function requireFresh(state: UnfPacking) {
  if (state.stale) throw new UnfError('Сверка устарела. Дождитесь нового отчёта УНФ')
}

function findItem(state: UnfPacking, id: string) {
  const item = state.items.find(i => i.id === id)
  if (!item) throw new UnfError('Позиция не найдена в заказе', 404)
  return item
}

type Loaded = Awaited<ReturnType<typeof load>>
type Journal = ReturnType<typeof journal>

async function changePacking(tx: Tx, orderId: string, data: Loaded, { adminId, action }: Change, audit: Journal) {
  const { state, completion, contents, guids } = data
  const { stage, items } = state
  const { log, batch } = audit
  if (action.action === 'resolve') {
    if (stage !== 'pending' || !completion?.saleId || !completion.acceptedAt) throw new UnfError('Нет продажи для сверки')
    batch('sold', 'Продажа подтверждена по номеру операции', completion.saleId)
    return
  }
  if (stage === 'pending') throw new UnfError('Сначала уточните результат продажи')
  if (action.action === 'return') {
    if (!['sold', 'partial'].includes(stage) || !completion?.acceptedAt) throw new UnfError('Возврат доступен после продажи')
    const item = findItem(state, action.itemId)
    if (item.returned >= item.picked) throw new UnfError('Эта позиция уже возвращена')
    const scan = item.scans.find(s => s.id === action.scanId)
    if (item.mode === 'ordinary' && !action.scanId) {
      await tx.unfTestLine.update({ where: { itemId: item.id }, data: { returned: { increment: 1 } } })
    } else {
      if (!scan || scan.returned) throw new UnfError('Выберите невозвращённую упаковку из этой позиции')
      await tx.unfTestScan.update({ where: { id: scan.id }, data: { returned: true } })
    }
    const last = items.reduce((sum, i) => sum + i.picked - i.returned, 0) === 1
    log(last ? 'returned' : 'partial', 'Возвращена 1 шт.', { item, scan, operationId: randomUUID() })
    return
  }
  if (stage !== 'open' && stage !== 'packed') throw new UnfError('Эта учебная операция завершена')
  if (action.action === 'cancel') {
    if (items.some(i => i.scans.some(s => s.result === 'timeout'))) throw new UnfError('Сначала уточните результат проверки')
    const ids = items.map(i => i.id)
    batch('cancelled', 'Учебная сборка отменена')
    await tx.unfTestCompletion.deleteMany({ where: { orderId } })
    await tx.unfTestLine.deleteMany({ where: { itemId: { in: ids } } })
    await tx.unfTestScan.deleteMany({ where: { itemId: { in: ids } } })
    return
  }
  if (action.action === 'sell') {
    requireFresh(state)
    if (!state.canSell || !completion?.saleId || completion.acceptedAt) throw new UnfError('Обновите состав и завершите сборку')
    const operationId = completion.saleId
    if (action.scenario === 'offline') {
      log('packed', 'Продажа не отправлена', { operationId, failure: errors.offline })
      return
    }
    // The simulator accepts once even if the response is lost. Resolve only reads this receipt.
    await tx.unfTestCompletion.update({ where: { orderId }, data: { acceptedAt: new Date() } })
    if (action.scenario === 'timeout') log('pending', 'Ответ о продаже потерян', { operationId, failure: errors.timeout })
    else batch('sold', 'Учебная продажа', operationId)
    return
  }
  if (action.action === 'reopen') {
    if (stage !== 'packed') throw new UnfError('Сборка уже открыта')
    await tx.unfTestCompletion.delete({ where: { orderId } })
    log('open', 'Сборка открыта повторно')
    return
  }
  if (stage !== 'open') throw new UnfError('Откройте сборку заново')
  if (action.action === 'finish') {
    requireFresh(state)
    if (!state.canFinish) throw new UnfError('Не все позиции проверены')
    await tx.unfTestCompletion.create({ data: { orderId, adminId, contents, saleId: randomUUID() } })
    log('packed', 'Сборка завершена')
    return
  }
  if (action.action === 'ordinary' || action.action === 'pick') {
    const item = findItem(state, action.itemId)
    if (action.action === 'ordinary' && !action.enabled) {
      if (item.mode !== 'ordinary') throw new UnfError('Нет ручного подтверждения')
      await tx.unfTestLine.delete({ where: { itemId: item.id } })
      log('open', 'Снято ручное подтверждение, количество сброшено', { item })
      return
    }
    requireFresh(state)
    if (item.issue) throw new UnfError(item.issue)
    if (action.action === 'ordinary') {
      if (item.mode !== 'review' || item.scans.length) throw new UnfError('Проверьте вид маркировки и снимите коды')
      await tx.unfTestLine.create({ data: { workId: orderId, sourceItemId: state.practice ? null : item.id, itemId: item.id, guid: guids.get(item.id)!, gtin: item.gtin! } })
      log('open', 'Вручную выбран обычный товар', { item })
    } else {
      if (item.mode !== 'ordinary' || action.quantity < 0 || action.quantity > item.quantity) throw new UnfError('Проверьте количество')
      await tx.unfTestLine.update({ where: { itemId: item.id }, data: { picked: action.quantity } })
      log('open', 'Собрано ' + action.quantity + ' шт.', { item })
    }
    return
  }
  if (!('scanId' in action || action.action === 'scan')) throw new UnfError('Проверьте действие')
  const item = action.action === 'scan' ? findItem(state, action.itemId) :
    items.find(i => i.scans.some(s => s.id === action.scanId))
  if (!item) throw new UnfError('Код не найден в заказе', 404)
  const old = action.action === 'scan' ? undefined : item.scans.find(s => s.id === action.scanId)
  if (old?.result === 'timeout' && action.action !== 'reconcile') throw new UnfError('Сначала уточните результат проверки')
  if (action.action === 'remove' && old) {
    await tx.unfTestScan.delete({ where: { id: old.id } })
    log('open', 'Код снят', { item, scan: old })
    return
  }
  if (action.action === 'reconcile' && old) {
    if (old.result !== 'timeout') throw new UnfError('Результат уже известен')
    const receipt = await tx.unfTestScan.findUnique({ where: { id: old.id }, select: { acceptedAt: true } })
    if (!receipt?.acceptedAt) throw new UnfError('Результат не подтверждён')
    await tx.unfTestScan.update({ where: { id: old.id }, data: { result: 'success' } })
    log('open', 'Проверка подтверждена по номеру операции', { item, scan: old, operationId: old.id })
    return
  }
  requireFresh(state)
  if (item.issue) throw new UnfError(item.issue)
  if (item.mode === 'ordinary') throw new UnfError('Снимите ручное подтверждение')
  if (action.action === 'retry' && old) {
    if (old.result !== 'offline') throw new UnfError('Повтор недоступен')
    await tx.unfTestScan.update({ where: { id: old.id }, data: { result: 'success', acceptedAt: new Date() } })
    log('open', 'Повторная проверка успешна', { item, scan: old, operationId: old.id })
    return
  }
  if (action.action !== 'scan' && action.action !== 'replace') throw new UnfError('Проверьте действие')
  if (!old && item.scans.length >= item.quantity) throw new UnfError('Количество уже набрано')
  const parsed = parseUnfCode(action.code)
  if (!parsed) throw new UnfError('Ожидается полный Data Matrix бакалеи с корректным GTIN', 400)
  if (parsed.gtin !== item.gtin) throw new UnfError('GTIN другой позиции. Проверьте упаковку')
  const result = action.scenario
  const id = randomUUID()
  const acceptedAt = result === 'success' || result === 'timeout' ? new Date() : null
  const inserted = await tx.unfTestScan.createMany({
    data: [{ id, workId: orderId, sourceItemId: state.practice ? null : item.id, itemId: item.id, adminId, ...parsed, result, acceptedAt }], skipDuplicates: true,
  })
  if (!inserted.count) throw new UnfError('Этот экземпляр уже отсканирован')
  if (old) {
    await tx.unfTestScan.delete({ where: { id: old.id } })
    log('open', 'Упаковка заменена', { item, scan: old, operationId: id })
  }
  data.fingerprints.set(id, parsed.fingerprint)
  const failure = result === 'success' ? undefined : errors[result]
  log('open', failure ?? 'Код проверен', { item, scan: { id, tail: parsed.tail }, operationId: id, failure })
}

async function editWork(tx: Tx, orderId: string, data: Loaded, change: RequestChange) {
  const { adminId, action } = change
  const { state } = data
  if (action.version !== state.version) throw new UnfError('Сборка изменилась. Обновите её перед повтором')
  const actor = await tx.user.findFirst({ where: { ...staffFilter, id: adminId, mustChangePassword: false }, select: personSelect })
  if (!actor) throw new UnfError('Доступ отозван', 403)
  const audit = journal(tx, orderId, adminId, staff(actor).name, data)
  const mine = state.owner?.id === adminId
  const where = { id: orderId }
  if (state.stage === 'returned' || state.stage === 'cancelled') throw new UnfError('Сценарий завершён')
  if (action.action === 'claim') {
    if (state.owner) throw new UnfError('Заказ уже взят. Обновите очередь')
    await tx.unfWork.upsert({ where, create: { id: orderId, sourceId: orderId, ownerId: adminId },
      update: { ownerId: adminId } })
    audit.log(state.stage, 'Заказ взят в сборку')
  } else if (action.action === 'transfer' || action.action === 'release') {
    if (!state.owner || (!mine && actor.role !== 'ADMIN')) throw new UnfError('Заказ закреплён за другим сотрудником')
    const next = action.action === 'transfer' ? await tx.user.findFirst({
      where: { id: action.userId, ...staffFilter, mustChangePassword: false }, select: personSelect,
    }) : null
    if (action.action === 'transfer' && (!next || next.id === state.owner.id)) throw new UnfError('Выберите другого сборщика')
    await tx.unfWork.update({ where, data: { ownerId: next?.id ?? null } })
    audit.log(state.stage, next ? 'Сборка передана · ' + staff(next).name : 'Сборка освобождена')
  } else {
    if (!mine) throw new UnfError('Сначала возьмите заказ в сборку')
    if (action.action === 'problem' || action.action === 'fix') {
      if (state.stage !== 'open' && state.stage !== 'packed') throw new UnfError('Сборка закрыта')
      if (action.action === 'problem') {
        if (state.problem) throw new UnfError('Сначала устраните предыдущую проблему')
        const item = findItem(state, action.itemId)
        await tx.unfWork.update({ where, data: { problemItem: item.id, problemKind: action.kind } })
        const label = action.kind === 'damaged' ? 'Повреждена упаковка' : 'Код не читается'
        audit.log(state.stage, label, { item, failure: label })
      } else {
        if (!state.problem) throw new UnfError('Нет открытой проблемы')
        await tx.unfWork.update({ where, data: { problemItem: null, problemKind: null } })
        audit.log(state.stage, 'Проблема устранена', { item: state.items.find(i => i.id === state.problem?.itemId) })
      }
    } else {
      await changePacking(tx, orderId, data, { adminId, action: action as Change['action'] }, audit)
    }
  }
  await audit.save()
}

export async function unfPacking(orderId: string, change?: RequestChange): Promise<WorkDetail> {
  const flags = await checkWork(undefined, change?.action.action)
  const { rows, stale } = await readUnfSnapshot()
  const classify = trainingCatalog(rows)
  return prisma.$transaction(async tx => {
    // Serialize training edits only. A second tab must refresh its version before changing owner or progress.
    if (change) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'unf-test:' + orderId}, 0))`
    const data = await load(tx, orderId, classify, stale, flags)
    if (!change) return data.state
    await checkWork(tx, change.action.action)
    await editWork(tx, orderId, data, change)
    return (await load(tx, orderId, classify, stale, flags)).state
  }, { isolationLevel: change ? 'ReadCommitted' : 'RepeatableRead' })
}
