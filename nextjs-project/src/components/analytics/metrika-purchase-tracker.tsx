'use client'

import { useEffect, useState } from 'react'
import { pushMetrikaEcommerceEvent, type MetrikaEcommerceItem } from '@/lib/analytics/metrika-ecommerce'
import { reachMetrikaGoal } from '@/lib/analytics/metrika'
import { clearPendingPaymentRedirect, readPendingPaymentRedirect } from '@/lib/payment-redirect-recovery'

interface PendingPaymentSnapshot {
  orderId: string
  paymentId: string
  receipt?: string
  createdAt: string
}

interface PaymentResult {
  status: 'paid' | 'canceled' | 'pending' | 'unknown'
  orderId?: string
  eligible?: boolean
  order?: {
    id: string
    currency: string
    value: number
    items: MetrikaEcommerceItem[]
  }
}

const STORAGE_KEY = 'ih_pending_yookassa_payment'
const RETRY_DELAYS = [0, 1000, 2000, 4000, 8000, 15000, 30000, 60000]

function readPendingSnapshot(): PendingPaymentSnapshot | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PendingPaymentSnapshot
    const age = Date.now() - Date.parse(parsed.createdAt)
    if (!Number.isFinite(age) || age < 0 || age > 24 * 60 * 60 * 1000) return null
    if (typeof parsed.orderId !== 'string' || !/^[\w-]{1,128}$/.test(parsed.orderId)) return null
    if (typeof parsed.paymentId !== 'string' || !/^[\w-]{1,128}$/.test(parsed.paymentId)) return null
    return parsed
  } catch {
    return null
  }
}

function finishPayment(result: PaymentResult, brandId: string) {
  if (!result.orderId) return
  clearPendingPaymentRedirect(result.orderId)
  try {
    if (readPendingSnapshot()?.orderId === result.orderId) window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage is optional for signed returns.
  }

  const order = result.order
  if (brandId !== 'inner' || !result.eligible || !order || order.id !== result.orderId || result.status !== 'paid') return
  try {
    reachMetrikaGoal('purchase', { orderId: order.id })
    pushMetrikaEcommerceEvent({
      event: 'purchase',
      ecommerce: {
        transaction_id: order.id,
        currency: order.currency,
        value: order.value,
        items: order.items,
      },
    })
  } catch {
    // The order status does not depend on the browser counter.
  }
}

async function checkPayment(id: string, paymentId?: string): Promise<PaymentResult | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(`/api/orders/${encodeURIComponent(id)}/metrika-purchase`, {
      method: 'POST',
      cache: 'no-store',
      signal: controller.signal,
      headers: paymentId ? { 'x-payment-id': paymentId } : { 'x-payment-return': 'receipt' },
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error('Payment check temporarily unavailable')
    const data = await response.json()
    if (data?.ok !== true || !['paid', 'canceled', 'pending', 'unknown'].includes(data.status)) return null
    return data as PaymentResult
  } finally {
    clearTimeout(timeout)
  }
}

/** A return URL requests a check. Only the verified server response determines the outcome. */
export function usePaymentReturn(brandId: string, payment?: string, receipt?: string) {
  const [result, setResult] = useState<PaymentResult>()

  useEffect(() => {
    if (payment !== 'return' && payment !== 'success' && payment !== 'cancel') return
    if (receipt && (payment !== 'return' || !/^[a-f0-9-]{36}$/.test(receipt))) return
    const snapshot = readPendingSnapshot()
    const redirect = readPendingPaymentRedirect()
    const legacy = snapshot && (snapshot.receipt ?? '') === (receipt ?? '') &&
      (!redirect || redirect.orderId === snapshot.orderId) ? snapshot : null
    if (!receipt && !legacy) return

    let active = true
    let attempt = 0
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        let response = receipt ? await checkPayment(receipt) : null
        // Legacy returns and browsers without first-party cookies can still prove
        // possession of this exact order/payment pair. Never use another tab's pair.
        if (!response?.orderId && legacy) {
          try {
            response = await checkPayment(legacy.orderId, legacy.paymentId) ?? response
          } catch (error) {
            if (!response) throw error
            // A failed pair check must not hide an already verified status.
          }
        }
        if (!response) return
        if (response.status !== 'pending') {
          if (active) setResult(response)
          // An already claimed response must be handled even if the cart unmounted.
          finishPayment(response, brandId)
          return
        }
        if (active && attempt >= 2) setResult(response)
      } catch {
        // A late webhook and a transient network failure both deserve a bounded retry.
      }
      attempt++
      if (active && attempt < RETRY_DELAYS.length) timer = setTimeout(poll, RETRY_DELAYS[attempt])
    }

    timer = setTimeout(poll, RETRY_DELAYS[0])
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [brandId, payment, receipt])

  return result
}
