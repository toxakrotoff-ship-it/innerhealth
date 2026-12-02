import 'server-only'
import type { BrandId } from '@/lib/brand/brand'
import { YcpError } from './errors'

/** Outgoing token is issued by YCP; it is separate from the incoming webhook secret. */
export async function callYcpApi(brand: BrandId, orderId: string, action: 'cancel' | 'marking-codes', payload?: unknown): Promise<void> {
  const prefix = brand === 'inner' ? 'YCP_INNER' : 'YCP_SPRINT_POWER'
  const token = process.env[`${prefix}_API_TOKEN`]?.trim()
  if (!token) throw new YcpError(503, 'Укажите API-токен кабинета YCP для этой витрины')
  let response: Response
  try {
    response = await fetch(`https://api.ycp.yandex.net/v1/orders/${encodeURIComponent(orderId)}/${action}`, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4500),
      headers: { Authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    })
  } catch {
    // The request may have succeeded remotely. A retry must use the same order and action.
    throw new YcpError(502, 'Ответ YCP не получен. Проверьте заказ в кабинете Яндекса перед повтором')
  }
  if (response.status !== 204) {
    throw new YcpError(502, `Яндекс не подтвердил действие (HTTP ${response.status}). Проверьте заказ и API-токен в кабинете YCP`)
  }
}
