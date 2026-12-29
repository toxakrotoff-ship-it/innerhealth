import { type NextRequest, NextResponse } from 'next/server'
import { claimBrowserPurchase } from '@/lib/analytics/purchase-server'
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { BROWSER_COOKIE, readPaymentReturn, STATUS_COOKIE } from '@/lib/payment-return'
import { prisma } from '@/lib/prisma'

interface RouteContext {
  params: Promise<{ id: string }>
}

const headers = { 'Cache-Control': 'private, no-store' }
const notFound = () => NextResponse.json({ ok: false }, { status: 404, headers })

/** Old return links have an order ID and a private payment ID in localStorage. */
async function paymentStatus(request: NextRequest, context: RouteContext, claim: boolean) {
  const { id } = await context.params
  const brand = resolveBrandOrDefaultFromRequest(request)
  const signed = claim && request.headers.get('x-payment-return') === 'receipt'
  const ticket = signed ? await readPaymentReturn(request.cookies.get(STATUS_COOKIE)?.value, brand) : null
  const paymentId = claim
    ? request.headers.get('x-payment-id')
    : new URL(request.url).searchParams.get('paymentId')
  if (signed ? ticket?.receipt !== id : !paymentId) return notFound()

  // Possession of the original checkout cookie is independent of the return URL.
  // A second browser can check the outcome, but cannot claim analytics or see items.
  const original = ticket ? request.cookies.get(BROWSER_COOKIE)?.value === ticket.proof : true
  const order = await prisma.order.findFirst({
    where: {
      id: ticket?.orderId ?? id,
      brand,
      deletedAt: null,
      yookassaPaymentId: ticket ? { not: null } : paymentId,
      ycpCheckout: null,
    },
    select: {
      id: true,
      status: true,
      total: true,
      items: {
        where: { isGift: false },
        select: {
          quantity: true,
          price: true,
          productId: true,
          product: { select: { title: true } },
        },
      },
    },
  })
  if (!order) return notFound()

  const status = order.status === 'paid' || order.status === 'completed'
    ? 'paid'
    : order.status === 'pending' || order.status === 'canceled' ? order.status : 'unknown'
  if (!claim || !original) return NextResponse.json({ ok: true, status }, { headers })

  const eligible = brand === 'inner' && status === 'paid' &&
    await claimBrowserPurchase(order.id).catch(() => {
      // A telemetry failure must never conceal the result of a payment.
      console.error('[payment-return] browser purchase claim failed')
      return false
    })
  return NextResponse.json({
    ok: true,
    status,
    orderId: order.id,
    eligible,
    ...(eligible && { order: {
      id: order.id,
      value: order.total,
      currency: 'RUB',
      items: order.items.map((i) => ({
        item_id: i.productId,
        item_name: i.product.title,
        price: i.price,
        quantity: i.quantity,
      })),
    } }),
  }, { headers })
}

export function GET(request: NextRequest, context: RouteContext) {
  return paymentStatus(request, context, false)
}

export function POST(request: NextRequest, context: RouteContext) {
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return notFound()
  return paymentStatus(request, context, true)
}
