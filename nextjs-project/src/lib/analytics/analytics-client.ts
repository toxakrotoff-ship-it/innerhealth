'use client'

import { currentVisit } from './visit'
import type { AnalyticsEventInput } from '@/lib/analytics/analytics-event-schema'

export interface AnalyticsEventClientInput
  extends Omit<AnalyticsEventInput, 'occurredAt'> {
  readonly occurredAt?: Date
}

const ANALYTICS_ENDPOINT = '/api/analytics/events'

let queue: AnalyticsEventClientInput[] = []
let flushTimer: number | null = null

function scheduleFlush() {
  if (flushTimer != null) return
  flushTimer = window.setTimeout(() => {
    flushTimer = null
    void flushQueue()
  }, 5000)
}

async function flushQueue() {
  if (queue.length === 0) return
  const toSend = queue
  queue = []

  try {
    await fetch(ANALYTICS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        toSend.map((event) => ({
          ...event,
          occurredAt: event.occurredAt?.toISOString() ?? new Date().toISOString(),
        }))
      ),
      keepalive: true,
    })
  } catch (err) {
    // Не шумим в консоли в проде, только debug.
    console.debug('Analytics flush failed', err)
  }
}

export function logAnalyticsEvent(event: AnalyticsEventClientInput): void {
  if (typeof window === 'undefined') return
  const visit = currentVisit()
  queue.push({
    ...event,
    path: event.path.split(/[?#]/)[0].slice(0, 1024) || '/',
    pageTitle: event.pageTitle?.slice(0, 512),
    sessionId: visit?.id,
    meta: { ...event.meta, channel: visit?.channel, deviceType: visit?.deviceType },
    occurredAt: event.occurredAt ?? new Date(),
  })
  if (queue.length >= 20 || event.type === 'CHECKOUT_START') void flushQueue()
  else scheduleFlush()
}

if (typeof window !== 'undefined') {
  // pagehide works with the back-forward cache. Mobile browsers may only send visibilitychange.
  window.addEventListener('pagehide', () => void flushQueue())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushQueue()
  })
}
