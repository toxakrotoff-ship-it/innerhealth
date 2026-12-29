import 'server-only'
import { randomUUID } from 'node:crypto'
import { decode, encode } from 'next-auth/jwt'
import type { BrandId } from '@/lib/brand/brand'
import { getBrandSiteUrl } from '@/lib/brand/site-branding'

// Separate key derivation from login sessions. The authenticated, encrypted
// ticket may travel through the bank. It grants status access only.
const SALT = 'ih:yookassa:return:v1'
const MAX_AGE = 2 * 60 * 60
export const STATUS_COOKIE = 'ih_return_status'
export const BROWSER_COOKIE = 'ih_return_browser'

export function returnCookieOptions(receipt: string) {
  return {
    path: `/api/orders/${receipt}/metrika-purchase`,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    maxAge: MAX_AGE,
  }
}

export async function createPaymentReturn(orderId: string, brandId: BrandId) {
  const secret = process.env.NEXTAUTH_SECRET
  const local = process.env.NODE_ENV !== 'production' && (process.env.APP_URL || process.env.NEXTAUTH_URL)
  const origin = local || getBrandSiteUrl(brandId)
  if ((!secret || secret.length < 32) && process.env.NODE_ENV !== 'production') {
    // Local development without auth secrets uses the verified legacy snapshot.
    return { returnUrl: new URL('/cart?payment=return', origin).href }
  }
  if (!secret || secret.length < 32) throw new Error('Payment return secret unavailable')
  const receipt = randomUUID()
  const proof = randomUUID()
  const ticket = await encode({
    token: { orderId, brandId, receipt, proof },
    secret,
    salt: SALT,
    maxAge: MAX_AGE,
  })
  const url = new URL('/api/orders/return', origin)
  url.searchParams.set('ticket', ticket)
  return { receipt, proof, returnUrl: url.href }
}

export async function readPaymentReturn(ticket: string | undefined, brandId: BrandId) {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret || secret.length < 32 || !ticket || ticket.length > 1024) return null
  try {
    const value = await decode({ token: ticket, secret, salt: SALT })
    if (!value || value.brandId !== brandId || typeof value.orderId !== 'string' ||
      typeof value.receipt !== 'string' || typeof value.proof !== 'string') return null
    return { orderId: value.orderId, receipt: value.receipt, proof: value.proof }
  } catch {
    return null
  }
}
