import type { OnecOutboxEvent } from '@prisma/client'
import { z } from 'zod'

const confirmed = z.object({ outcome: z.literal('confirmed'), documentId: z.string().trim().min(1).max(256) })
const rejected = z.object({
  outcome: z.literal('rejected'),
  code: z.enum(['INVALID_DATA', 'MISSING_MAPPING', 'AUTHORIZATION_FAILED']),
})

export const onecSendResultSchema = z.discriminatedUnion('outcome', [
  confirmed,
  rejected,
  z.object({ outcome: z.literal('retryable'), code: z.enum(['TEMPORARY_UNAVAILABLE', 'RATE_LIMITED']) }),
  z.object({ outcome: z.literal('unknown'), code: z.enum(['TIMEOUT', 'CONNECTION_LOST', 'INVALID_RESPONSE']) }),
])

export const onecReconcileResultSchema = z.discriminatedUnion('outcome', [
  confirmed,
  rejected,
  z.object({ outcome: z.literal('absent') }),
  z.object({ outcome: z.literal('pending') }),
])

export type OnecEventEnvelope = Pick<OnecOutboxEvent, 'id' | 'brand' | 'eventType' | 'sourceId' | 'idempotencyKey' | 'payload'>
export type OnecSendResult = z.infer<typeof onecSendResultSchema>
export type OnecReconcileResult = z.infer<typeof onecReconcileResultSchema>

/**
 * The adapter must bind idempotencyKey to one remote operation, including concurrent retries.
 * confirmed means the required operation completed, not merely an HTTP 2xx response.
 * retryable guarantees no remote operation was accepted.
 * absent must also guarantee an earlier request cannot complete later; a simple empty search
 * in an eventually consistent API is insufficient. Return pending when that cannot be proved.
 * A rejected reconciliation stops automatic processing without declaring the original send absent.
 * Both methods must honor signal and never include credentials or raw responses in result codes.
 */
export interface OnecExchangeAdapter {
  send(event: Readonly<OnecEventEnvelope>, signal: AbortSignal): Promise<OnecSendResult>
  reconcile(event: Readonly<OnecEventEnvelope>, signal: AbortSignal): Promise<OnecReconcileResult>
}
