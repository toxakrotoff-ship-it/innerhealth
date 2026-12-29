import { NextResponse } from 'next/server'
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { readPaymentReturn, returnCookieOptions, STATUS_COOKIE } from '@/lib/payment-return'

/** The bank lands here before storefront scripts or counters can see the ticket. */
export async function GET(request: Request) {
  const ticket = new URL(request.url).searchParams.get('ticket') ?? ''
  const data = await readPaymentReturn(ticket, resolveBrandOrDefaultFromRequest(request))
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      Location: data ? `/cart?payment=return&receipt=${data.receipt}` : '/cart',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  })
  if (data) response.cookies.set(STATUS_COOKIE, ticket, returnCookieOptions(data.receipt))
  return response
}
