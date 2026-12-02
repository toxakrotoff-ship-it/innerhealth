import 'server-only'
import { randomUUID } from 'node:crypto'
import type { OnecAttemptStatus, OnecOutboxEvent } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { isBrandId, type BrandId } from '@/lib/brand/brand'
import {
  onecReconcileResultSchema,
  onecSendResultSchema,
  type OnecEventEnvelope,
  type OnecExchangeAdapter,
} from '@/lib/onec-exchange-adapter'
import { OnecExchangeError } from '@/services/onec-exchange.service'
import { onecDatabaseNow as databaseNow } from '@/lib/onec-db-clock'

const LEASE_MS = 60_000
const MAX_ATTEMPTS = 5

interface Lease {
  event: OnecOutboxEvent
  token: string
  kind: 'SEND' | 'RECONCILE'
  number: number
  cycleNumber: number
}

type Claim = { kind: 'claimed'; lease: Lease } | { kind: 'exhausted' } | null

/** The row lock ends before any adapter/network call. SKIP LOCKED lets other workers progress. */
async function claimEvent(brand: BrandId): Promise<Claim> {
  return prisma.$transaction(async tx => {
    const now = await databaseNow(tx)
    const [event] = await tx.$queryRaw<OnecOutboxEvent[]>`
      SELECT event.* FROM "OnecOutboxEvent" AS event
      WHERE event."brand" = ${brand} AND (
        (event."status" = 'PENDING' AND event."nextAttemptAt" <= ${now}) OR
        (event."status" = 'PROCESSING' AND (event."leaseExpiresAt" IS NULL OR event."leaseExpiresAt" <= ${now}))
      ) AND (
        event."predecessorId" IS NULL OR EXISTS (
          SELECT 1 FROM "OnecOutboxEvent" AS predecessor
          WHERE predecessor."id" = event."predecessorId" AND predecessor."brand" = event."brand"
            AND predecessor."sourceId" = event."sourceId" AND predecessor."status" = 'SUCCEEDED'
        )
      )
      ORDER BY event."nextAttemptAt", event."createdAt", event."id"
      LIMIT 1 FOR UPDATE OF event SKIP LOCKED
    `
    if (!event) return null

    const expired = event.status === 'PROCESSING'
    if (expired && event.leaseToken) {
      await tx.onecExchangeAttempt.updateMany({
        where: { id: event.leaseToken, eventId: event.id, status: 'STARTED' },
        data: { status: 'EXPIRED', errorCode: 'LEASE_EXPIRED', finishedAt: now },
      })
    }
    if (event.attemptsInCycle >= MAX_ATTEMPTS) {
      await tx.onecOutboxEvent.update({ where: { id: event.id }, data: {
        status: 'FAILED', leaseToken: null, leaseExpiresAt: null, completedAt: now,
        needsReconciliation: expired || event.needsReconciliation, lastErrorCode: 'ATTEMPT_LIMIT',
      } })
      return { kind: 'exhausted' }
    }

    const kind = expired || event.needsReconciliation ? 'RECONCILE' : 'SEND'
    const token = randomUUID()
    const number = event.attemptCount + 1
    const cycleNumber = event.attemptsInCycle + 1
    await tx.onecOutboxEvent.update({ where: { id: event.id }, data: {
      status: 'PROCESSING', attemptCount: number, attemptsInCycle: cycleNumber, leaseToken: token,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
      // Persist uncertainty before sending: a crash anywhere after this point requires lookup.
      needsReconciliation: true, completedAt: null,
    } })
    await tx.onecExchangeAttempt.create({ data: {
      id: token, eventId: event.id, number, kind, startedAt: now,
    } })
    return { kind: 'claimed', lease: { event, token, kind, number, cycleNumber } }
  })
}

interface Outcome {
  attemptStatus: OnecAttemptStatus
  errorCode: string | null
  needsReconciliation: boolean
  documentId?: string
  terminal?: boolean
}

/** Timeouts abort the adapter and bound the batch even if the adapter ignores cancellation. */
async function callAdapter(lease: Lease, adapter: OnecExchangeAdapter, timeoutMs: number): Promise<Outcome> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  const event: OnecEventEnvelope = {
    id: lease.event.id, brand: lease.event.brand, eventType: lease.event.eventType,
    sourceId: lease.event.sourceId, idempotencyKey: lease.event.idempotencyKey,
    // Do not let a mutable adapter overwrite the source snapshot kept by this attempt.
    payload: structuredClone(lease.event.payload),
  }
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error('adapter timeout'))
      }, timeoutMs)
    })
    const result = await Promise.race([
      Promise.resolve().then<unknown>(() => lease.kind === 'SEND'
        ? adapter.send(event, controller.signal)
        : adapter.reconcile(event, controller.signal)),
      timeout,
    ])

    if (lease.kind === 'RECONCILE') {
      const parsed = onecReconcileResultSchema.safeParse(result)
      if (!parsed.success) return { attemptStatus: 'UNKNOWN', errorCode: 'INVALID_RESPONSE', needsReconciliation: true }
      const response = parsed.data
      if (response.outcome === 'confirmed') return { attemptStatus: 'SUCCEEDED', errorCode: null, needsReconciliation: false, documentId: response.documentId }
      if (response.outcome === 'absent') return { attemptStatus: 'ABSENT', errorCode: 'DOCUMENT_ABSENT', needsReconciliation: false }
      // A rejected lookup (e.g. lost authorization) does not prove the original send failed.
      if (response.outcome === 'rejected') return { attemptStatus: 'REJECTED', errorCode: response.code, needsReconciliation: true, terminal: true }
      return { attemptStatus: 'UNKNOWN', errorCode: 'RESULT_PENDING', needsReconciliation: true }
    }

    const parsed = onecSendResultSchema.safeParse(result)
    if (!parsed.success) return { attemptStatus: 'UNKNOWN', errorCode: 'INVALID_RESPONSE', needsReconciliation: true }
    const response = parsed.data
    if (response.outcome === 'confirmed') return { attemptStatus: 'SUCCEEDED', errorCode: null, needsReconciliation: false, documentId: response.documentId }
    if (response.outcome === 'rejected') return { attemptStatus: 'REJECTED', errorCode: response.code, needsReconciliation: false, terminal: true }
    return {
      attemptStatus: response.outcome === 'retryable' ? 'RETRYABLE' : 'UNKNOWN',
      errorCode: response.code, needsReconciliation: response.outcome === 'unknown',
    }
  } catch {
    // Never persist arbitrary exception text: it can contain credentials, URLs or customer data.
    return { attemptStatus: 'UNKNOWN', errorCode: controller.signal.aborted ? 'TIMEOUT' : 'TRANSPORT_ERROR', needsReconciliation: true }
  } finally {
    clearTimeout(timer!)
  }
}

async function finishAttempt(lease: Lease, outcome: Outcome) {
  return prisma.$transaction(async tx => {
    const [current] = await tx.$queryRaw<OnecOutboxEvent[]>`
      SELECT * FROM "OnecOutboxEvent" WHERE "id" = ${lease.event.id} FOR UPDATE
    `
    const now = await databaseNow(tx)
    // Fence a delayed worker, even if no replacement has claimed the expired event yet.
    if (!current || current.status !== 'PROCESSING' || current.leaseToken !== lease.token ||
      !current.leaseExpiresAt || current.leaseExpiresAt <= now) return 'leaseLost' as const

    const succeeded = outcome.attemptStatus === 'SUCCEEDED'
    const failed = !succeeded && (outcome.terminal || lease.cycleNumber >= MAX_ATTEMPTS)
    const status = succeeded ? 'SUCCEEDED' : failed ? 'FAILED' : 'PENDING'
    const delayMs = Math.min(300_000, 5_000 * 2 ** (lease.cycleNumber - 1))
    await tx.onecOutboxEvent.update({ where: { id: current.id }, data: {
      status, leaseToken: null, leaseExpiresAt: null,
      needsReconciliation: outcome.needsReconciliation,
      externalDocumentId: outcome.documentId ?? null,
      lastErrorCode: outcome.errorCode,
      completedAt: succeeded || failed ? now : null,
      nextAttemptAt: new Date(now.getTime() + delayMs),
    } })
    await tx.onecExchangeAttempt.update({ where: { id: lease.token }, data: {
      status: outcome.attemptStatus, errorCode: outcome.errorCode, finishedAt: now,
    } })
    return succeeded ? 'succeeded' as const : failed ? 'failed' as const : 'rescheduled' as const
  })
}

/** Bounded invocation only. A real adapter and scheduling are intentionally configured elsewhere. */
export async function processOnecBatch(options: {
  brand: BrandId
  adapter: OnecExchangeAdapter
  limit?: number
  timeoutMs?: number
}) {
  const { brand, adapter, limit = 10, timeoutMs = 15_000 } = options
  if (!isBrandId(brand) || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
    !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    throw new OnecExchangeError('Некорректные параметры обработчика 1С', 400)
  }
  if (!adapter || typeof adapter.send !== 'function' || typeof adapter.reconcile !== 'function') {
    throw new OnecExchangeError('Адаптер обмена 1С не настроен', 503)
  }
  const result = { claimed: 0, succeeded: 0, rescheduled: 0, failed: 0, leaseLost: 0 }
  for (let index = 0; index < limit; index++) {
    const claim = await claimEvent(brand)
    if (!claim) break
    if (claim.kind === 'exhausted') { result.failed++; continue }
    result.claimed++
    const outcome = await callAdapter(claim.lease, adapter, timeoutMs)
    // If saving the result fails, keep PROCESSING and recover through reconciliation after expiry.
    const state = await finishAttempt(claim.lease, outcome)
    result[state]++
  }
  return result
}

export async function listOnecAttempts(brand: BrandId, eventId: string, page: number, pageSize: number) {
  const event = await prisma.onecOutboxEvent.findFirst({ where: { id: eventId, brand }, select: { id: true } })
  if (!event) throw new OnecExchangeError('Событие 1С не найдено в выбранной витрине', 404)
  const where = { eventId }
  const [items, total] = await prisma.$transaction([
    prisma.onecExchangeAttempt.findMany({ where, orderBy: { number: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
    prisma.onecExchangeAttempt.count({ where }),
  ])
  return { items, total, page, pageSize }
}
