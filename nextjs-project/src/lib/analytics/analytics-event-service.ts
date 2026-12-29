import 'server-only'
import { isRobot } from './robot'

import { type AnalyticsEvent } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { resolveDbBrand } from '@/lib/brand/brand-db'
import {
  analyticsEventInputArraySchema,
  analyticsEventInputSchema,
  type AnalyticsEventInput,
} from './analytics-event-schema'

interface AnalyticsContext {
  readonly ipHash?: string
  readonly userAgent?: string
}

type AnalyticsEventWithContext = AnalyticsEventInput & AnalyticsContext

async function hasOrderCreatedAnalyticsEvent(orderId: string): Promise<boolean> {
  const count = await prisma.analyticsEvent.count({
    where: {
      type: 'ORDER_CREATED',
      meta: {
        path: ['orderId'],
        equals: orderId,
      },
    },
  })
  return count > 0
}

export async function createAnalyticsEvent(
  input: AnalyticsEventWithContext
): Promise<AnalyticsEvent> {
  const parsed = analyticsEventInputSchema.parse(input)

  const orderIdFromMeta =
    parsed.type === 'ORDER_CREATED' && parsed.meta && typeof parsed.meta.orderId === 'string'
      ? parsed.meta.orderId
      : null
  if (orderIdFromMeta && (await hasOrderCreatedAnalyticsEvent(orderIdFromMeta))) {
    return {
      id: 'duplicate-skipped',
      brand: resolveDbBrand(parsed.brand),
      occurredAt: parsed.occurredAt,
      userId: parsed.userId ?? null,
      sessionId: parsed.sessionId ?? null,
      anonId: parsed.anonId ?? null,
      type: parsed.type as never,
      path: parsed.path,
      pageTitle: parsed.pageTitle ?? null,
      meta: parsed.meta ?? null,
      ipHash: input.ipHash ?? null,
      userAgent: input.userAgent ?? null,
      isBot: isRobot(input.userAgent),
    } as AnalyticsEvent
  }

  const anyPrisma = prisma as unknown as {
    analyticsEvent?: {
      create: (args: unknown) => Promise<AnalyticsEvent>
      createMany: (args: unknown) => Promise<{ count: number }>
    }
  }

  if (!anyPrisma.analyticsEvent) {
    // Модели аналитики ещё не смигрированы в основном Prisma‑клиенте —
    // молча пропускаем запись, чтобы не ломать сайт.
    console.debug(
      'AnalyticsEvent model is not available in Prisma client, skipping single write'
    )
    return {
      id: 'noop',
      brand: resolveDbBrand(parsed.brand),
      occurredAt: parsed.occurredAt,
      userId: parsed.userId ?? null,
      sessionId: parsed.sessionId ?? null,
      anonId: parsed.anonId ?? null,
      type: parsed.type as never,
      path: parsed.path,
      pageTitle: parsed.pageTitle ?? null,
      meta: parsed.meta ?? null,
      ipHash: input.ipHash ?? null,
      userAgent: input.userAgent ?? null,
      isBot: isRobot(input.userAgent),
    } as AnalyticsEvent
  }

  try {
    const created = await anyPrisma.analyticsEvent.create({
      data: {
        occurredAt: parsed.occurredAt,
        brand: resolveDbBrand(parsed.brand),
        userId: parsed.userId,
        sessionId: parsed.sessionId,
        anonId: parsed.anonId,
        type: parsed.type,
        path: parsed.path,
        pageTitle: parsed.pageTitle,
        meta: parsed.meta,
        ipHash: input.ipHash,
        userAgent: input.userAgent,
        isBot: isRobot(input.userAgent),
      },
    })

    return created
  } catch (err) {
    console.error('Failed to create analytics event', {
      error: err,
      type: parsed.type,
      path: parsed.path,
      sessionId: parsed.sessionId,
    })
    throw err
  }
}

export async function createAnalyticsEventsBatch(
  inputs: readonly AnalyticsEventWithContext[]
): Promise<{ insertedCount: number }> {
  if (inputs.length === 0) {
    return { insertedCount: 0 }
  }

  const parsedArray = analyticsEventInputArraySchema.parse(inputs).map((event, i) => ({ ...event, isBot: isRobot(inputs[i].userAgent) }))

  const anyPrisma = prisma as unknown as {
    analyticsEvent?: {
      createMany: (args: unknown) => Promise<{ count: number }>
    }
  }

  if (!anyPrisma.analyticsEvent) {
    console.debug(
      'AnalyticsEvent model is not available in Prisma client, skipping batch write'
    )
    return { insertedCount: 0 }
  }

  try {
    const orderIdsToCheck = parsedArray
      .filter(
        (item) =>
          item.type === 'ORDER_CREATED' &&
          item.meta &&
          typeof item.meta.orderId === 'string'
      )
      .map((item) => item.meta!.orderId as string)

    const existingOrderIds = new Set<string>()
    if (orderIdsToCheck.length > 0) {
      const existing = await prisma.analyticsEvent.findMany({
        where: {
          type: 'ORDER_CREATED',
          OR: orderIdsToCheck.map((orderId) => ({
            meta: { path: ['orderId'], equals: orderId },
          })),
        },
        select: { meta: true },
      })
      for (const row of existing) {
        const orderId =
          row.meta && typeof row.meta === 'object' && 'orderId' in row.meta
            ? String((row.meta as { orderId: unknown }).orderId)
            : null
        if (orderId) existingOrderIds.add(orderId)
      }
    }

    const dedupedArray = parsedArray.filter((item) => {
      if (
        item.type === 'ORDER_CREATED' &&
        item.meta &&
        typeof item.meta.orderId === 'string'
      ) {
        return !existingOrderIds.has(item.meta.orderId)
      }
      return true
    })

    if (dedupedArray.length === 0) {
      return { insertedCount: 0 }
    }

    const result = await anyPrisma.analyticsEvent.createMany({
      data: dedupedArray.map((item) => ({
        occurredAt: item.occurredAt,
        brand: resolveDbBrand(item.brand),
        userId: item.userId,
        sessionId: item.sessionId,
        anonId: item.anonId,
        type: item.type,
        path: item.path,
        pageTitle: item.pageTitle,
        meta: item.meta,
        isBot: item.isBot,
      })),
      skipDuplicates: true,
    })

    return { insertedCount: result.count }
  } catch (err) {
    console.error('Failed to create analytics events batch', {
      error: err,
      count: inputs.length,
    })
    throw err
  }
}

