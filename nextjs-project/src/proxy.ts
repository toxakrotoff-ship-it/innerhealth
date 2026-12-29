import { withAuth } from 'next-auth/middleware'
import { NextResponse } from 'next/server'
import { ADMIN_BRAND_COOKIE_NAME } from '@/lib/brand/brand-context'
import { normalizeBrandId, resolveBrandFromForwardedAndHost, type BrandId } from '@/lib/brand/brand'
import { CDN_URL } from '@/lib/cdn'

const SERVICE_HEADER = 'x-service-key'
const SERVICE_SECRET_ENV = 'TELEGRAM_SERVICE_SECRET'
const BRAND_IDS = new Set(['inner', 'sprint-power'])
const REDIRECT_STATUS_CODES = new Set([301, 302, 307, 308])
const DEFAULT_INNER_SITE_URL = 'https://innerhealth.ru'
const DEFAULT_SPRINT_SITE_URL = 'https://sprintpower.ru'

function getAdminSecretPath(): string {
  return process.env.ADMIN_SECRET_PATH || 'admin'
}

function resolveRedirectBrand(request: Request): BrandId {
  return resolveBrandFromForwardedAndHost(
    request.headers.get('x-brand'),
    request.headers.get('x-forwarded-host') || request.headers.get('host') || new URL(request.url).hostname
  )
}

function getCanonicalOrigin(brandId: BrandId): string {
  const raw =
    brandId === 'sprint-power'
      ? process.env.NEXT_PUBLIC_SPRINT_POWER_SITE_URL || DEFAULT_SPRINT_SITE_URL
      : process.env.NEXT_PUBLIC_INNER_SITE_URL || DEFAULT_INNER_SITE_URL

  return raw.replace(/\/+$/, '')
}

function getRequestPublicOrigin(request: Request): string | null {
  const host = (
    request.headers.get('x-forwarded-host') ||
    request.headers.get('host') ||
    ''
  ).trim()
  if (!host) return null

  const normalizedHost = host.toLowerCase()
  if (
    normalizedHost.startsWith('localhost') ||
    normalizedHost.startsWith('127.0.0.1') ||
    normalizedHost.startsWith('0.0.0.0') ||
    normalizedHost === 'app' ||
    normalizedHost.startsWith('app:')
  ) {
    return null
  }

  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
  return `${proto}://${host}`.replace(/\/+$/, '')
}

function createRedirectLocation(destination: string, request: Request, brandId: BrandId): string {
  if (destination.startsWith('http')) return destination
  const path = destination.startsWith('/') ? destination : `/${destination}`
  return `${getRequestPublicOrigin(request) || getCanonicalOrigin(brandId)}${path}`
}

/** Запрос от Telegram-бота с секретным ключом (whitelist, confirm, promo-stats, review moderation). */
function isTelegramServiceRequest(request: Request): boolean {
  const pathname = new URL(request.url).pathname
  const secret = process.env[SERVICE_SECRET_ENV]
  if (!secret || typeof secret !== 'string') return false
  const key = request.headers.get(SERVICE_HEADER)
  if (key !== secret) return false
  // Разрешаем только известные эндпоинты бота
  if (pathname.startsWith('/api/admin/telegram/')) return true
  if (request.method === 'PATCH' && /^\/api\/admin\/reviews\/[^/]+\/?$/.test(pathname)) return true
  if (request.method === 'POST' && pathname === '/api/admin/reviews/moderation-sync') return true
  return false
}

/** Security headers for all responses (payment-ready, PCI-aware). */
function addSecurityHeaders(request: Request, response: NextResponse): NextResponse {
  // Webvisor and click maps embed the site in an iframe (metrika/webvisor UI).
  // `X-Frame-Options` is too limited (and can conflict with allowed embeddings),
  // so we rely on `Content-Security-Policy: frame-ancestors ...` allowlist below.
  response.headers.delete('X-Frame-Options')
  response.headers.set('X-Content-Type-Options', 'nosniff')
  // Next.js merges proxy headers after the route response, including on 303 redirects.
  const path = new URL(request.url).pathname
  const paymentRoute = path === '/api/orders/return' || /^\/api\/orders\/[^/]+\/metrika-purchase$/.test(path)
  response.headers.set('Referrer-Policy', paymentRoute ? 'no-referrer' : 'strict-origin-when-cross-origin')
  response.headers.set('X-XSS-Protection', '1; mode=block')
  if (process.env.NODE_ENV === 'production') {
    response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload')
  }
  // CSP: restrict scripts and inline; allow same-origin and trusted payment/analytics if needed
  const frameAncestors =
    "frame-ancestors 'self' https://metrika.yandex.ru https://*.metrika.yandex.ru http://metrika.yandex.ru http://*.metrika.yandex.ru https://metrika.yandex.by https://*.metrika.yandex.by http://metrika.yandex.by http://*.metrika.yandex.by https://metrica.yandex.com https://*.metrica.yandex.com http://metrica.yandex.com http://*.metrica.yandex.com https://metrica.yandex.com.tr https://*.metrica.yandex.com.tr http://metrica.yandex.com.tr http://*.metrica.yandex.com.tr https://webvisor.com https://*.webvisor.com http://webvisor.com http://*.webvisor.com https://mc.yandex.ru https://*.mc.yandex.ru http://mc.yandex.ru http://*.mc.yandex.ru"
  // Yandex Maps v3 CSP bundle (main-csp-2024.js/css) — see https://yandex.ru/maps-api/docs/js-api/common/connection/csp.html
  const yandexMapsScriptSrc =
    'https://api-maps.yandex.ru https://*.api-maps.yandex.ru https://yastatic.net'
  const yandexMapsStyleSrc =
    'https://api-maps.yandex.ru https://*.api-maps.yandex.ru https://yastatic.net'
  const yandexMapsConnectSrc =
    'https://api-maps.yandex.ru https://*.api-maps.yandex.ru https://*.maps.yandex.ru https://*.maps.yandex.net https://yastatic.net https://suggest-maps.yandex.ru https://geocode-maps.yandex.ru https://log.api-maps.yandex.ru https://search-maps.yandex.ru https://api.routing.yandex.net'
  /** Яндекс.Метрика шлёт хиты и на .ru, и на .com (JSONP, fetch, вебвизор). */
  const metrikaSrc = 'https://mc.yandex.ru https://mc.yandex.com'
  /** Timeweb CDN: чанки, CSS и шрифты (`assetPrefix`); картинки покрыты `img-src https:`. */
  const cdnSrc = CDN_URL ? ` ${CDN_URL}` : ''
  const csp = [
    "default-src 'self'",
    `script-src 'self'${cdnSrc} 'unsafe-inline' 'unsafe-eval' ${yandexMapsScriptSrc} ${metrikaSrc}`,
    // Yandex Maps v3 uses WebWorkers from blob:/data: (e.g. content_provider.worker.js).
    `worker-src 'self' blob: data: ${yandexMapsScriptSrc}`,
    `style-src 'self'${cdnSrc} 'unsafe-inline' https://fonts.googleapis.com ${yandexMapsStyleSrc}`,
    "img-src 'self' data: https: blob:",
    `font-src 'self'${cdnSrc} data: https://fonts.gstatic.com`,
    `connect-src 'self'${cdnSrc} ${yandexMapsConnectSrc} ${metrikaSrc} wss://mc.yandex.ru wss://mc.yandex.com`,
    // Вебвизор Метрики открывает iframe/blob.
    `frame-src 'self' blob: ${metrikaSrc}`,
    frameAncestors,
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ')
  response.headers.set('Content-Security-Policy', csp)
  return response
}

/** Редиректы из БД (Tilda → сайт): запрос к /api/redirect-check, при совпадении — 301 и др. */
export async function applyRedirectIfMatched(request: Request): Promise<NextResponse | null> {
  const adminSecretPath = getAdminSecretPath()
  // In dev, avoid internal self-fetch in proxy to prevent local startup hangs.
  if (process.env.NODE_ENV !== 'production') return null

  const pathname = new URL(request.url).pathname
  if (pathname.startsWith('/api') || pathname.startsWith('/_next') || pathname.startsWith('/login')) return null
  if (pathname.startsWith(`/${adminSecretPath}`)) return null
  // The public HTTPS scheme is forwarded by nginx. The standalone server itself
  // listens only on HTTP, so never reuse the forwarded origin for a local lookup.
  const port = process.env.PORT || '3000'
  if (!/^\d{1,5}$/.test(port)) return null
  const base = `http://127.0.0.1:${port}`
  const brandId = resolveRedirectBrand(request)
  const checkUrl = `${base}/api/redirect-check?path=${encodeURIComponent(pathname)}`
  try {
    // The internal lookup may see only the container host, not the public storefront.
    const res = await fetch(checkUrl, {
      cache: 'no-store', headers: { 'x-brand': brandId },
      redirect: 'error', signal: AbortSignal.timeout(1500),
    })
    if (res.status !== 200) return null
    const body = await res.json()
    const destination = body?.destination
    const statusCode = Number(body?.statusCode)
    if (!destination || typeof destination !== 'string') return null
    const code = REDIRECT_STATUS_CODES.has(statusCode) ? statusCode : 301
    const target = createRedirectLocation(destination, request, brandId)
    // Ignore stale rules pointing to their own page, including a trailing slash.
    const resolved = new URL(target)
    if (resolved.origin === new URL(getRequestPublicOrigin(request) || getCanonicalOrigin(brandId)).origin &&
      resolved.pathname.replace(/\/+$/, '') === pathname.replace(/\/+$/, '')) return null
    return new NextResponse(null, {
      status: code,
      headers: { Location: target },
    })
  } catch {
    return null
  }
}

async function proxyHandler(request: Request) {
  const adminSecretPath = getAdminSecretPath()
  const pathname = new URL(request.url).pathname
  if (pathname.startsWith('/wholesale/v37/')) {
    const response = addSecurityHeaders(request, NextResponse.next())
    response.headers.set('X-Robots-Tag', 'noindex')
    return response
  }
  if (pathname === '/b2b/catalog' || pathname.startsWith('/b2b/catalog/consent/')) {
    const requestHeaders = new Headers(request.headers)
    requestHeaders.set('x-wholesale-page', '1')
    const response = addSecurityHeaders(request, NextResponse.next({ request: { headers: requestHeaders } }))
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Referrer-Policy', 'no-referrer')
    response.headers.set('X-Robots-Tag', 'noindex, nofollow')
    return response
  }
  if (pathname === '/packing' || pathname.startsWith('/packing/')) {
    const requestHeaders = new Headers(request.headers)
    requestHeaders.set('x-packing-page', '1')
    const response = NextResponse.next({ request: { headers: requestHeaders } })
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Referrer-Policy', 'no-referrer')
    return response
  }
  const redirectRes = await applyRedirectIfMatched(request)
  if (redirectRes) return redirectRes

  if (pathname.startsWith(`/${adminSecretPath}/`)) {
    const afterPrefix = pathname
      .slice(1 + adminSecretPath.length)
      .replace(/^\/+/, '')
    const [brandSegment, ...restSegments] = afterPrefix.split('/')
    if (BRAND_IDS.has(brandSegment)) {
      const url = new URL(request.url)
      const pathAfterBrand = restSegments.join('/')
      const canonicalAdminPath = pathAfterBrand ? `/admin/${pathAfterBrand}` : '/admin'
      url.pathname = canonicalAdminPath

      // Response headers are invisible to headers() in the rewritten render.
      // Override the incoming host/proxy brand before rendering the admin page.
      const requestHeaders = new Headers(request.headers)
      requestHeaders.set('x-brand', brandSegment)
      requestHeaders.set('x-admin-url-brand', brandSegment)
      const res = NextResponse.rewrite(url, { request: { headers: requestHeaders } })
      res.cookies.set(ADMIN_BRAND_COOKIE_NAME, brandSegment, {
        path: '/',
        sameSite: 'lax',
        httpOnly: false,
        secure: process.env.NODE_ENV === 'production',
        maxAge: 60 * 60 * 24 * 365,
      })
      res.headers.set('x-brand', brandSegment)
      res.headers.set('x-admin-url-brand', brandSegment)
      return addSecurityHeaders(request, res)
    }
  }

  const requestHeaders = new Headers(request.headers)
  const isAdminChild = pathname === `/${adminSecretPath}` || pathname.startsWith(`/${adminSecretPath}/`)
  const isAdminApi = pathname.startsWith('/api/admin/')
  // Admin navigation and APIs keep the selected brand across host-pinned proxy headers.
  if (isAdminChild || isAdminApi) {
    const adminCookie = request.headers.get('cookie')?.split(';')
      .map((cookie) => cookie.trim())
      .find((cookie) => cookie.startsWith(`${ADMIN_BRAND_COOKIE_NAME}=`))
      ?.slice(ADMIN_BRAND_COOKIE_NAME.length + 1)
    const selectedBrand = normalizeBrandId(request.headers.get('x-admin-url-brand')) ?? normalizeBrandId(adminCookie)
    if (selectedBrand) requestHeaders.set('x-brand', selectedBrand)
  }

  if (pathname.startsWith(`/${adminSecretPath}`) && adminSecretPath !== 'admin') {
    const rest = pathname.slice(1 + adminSecretPath.length) || ''
    const rewritePath = `/admin${rest}`
    const url = new URL(request.url)
    url.pathname = rewritePath
    const res = NextResponse.rewrite(url, { request: { headers: requestHeaders } })
    return addSecurityHeaders(request, res)
  }
  const res = isAdminChild || isAdminApi
    ? NextResponse.next({ request: { headers: requestHeaders } })
    : NextResponse.next()
  return addSecurityHeaders(request, res)
}

const proxyWithAuth = withAuth(proxyHandler, {
  callbacks: {
    authorized: ({ token, req }) => {
      const adminSecretPath = getAdminSecretPath()
      if (isTelegramServiceRequest(req)) return true
      const pathname = new URL(req.url).pathname
      // Token-protected infra alerts endpoint must be callable without NextAuth session.
      if (pathname === '/api/admin/infra-alert') return true
      // Token-protected cron endpoints (background pollers) must be callable without NextAuth.
      if (pathname.startsWith('/api/cron/')) return true
      const isAdminPath = pathname.startsWith(`/${adminSecretPath}`)
      const isAdminApi = pathname.startsWith('/api/admin')
      if (!isAdminPath && !isAdminApi) return true
      return token?.role === 'ADMIN'
    },
  },
})

// Turbopack + next-auth middleware can hang during local dev startup.
// Keep auth middleware in production, and use lightweight proxy in development.
const proxy = process.env.NODE_ENV === 'production' ? proxyWithAuth : proxyHandler
export default proxy

/** Must stay a literal in this file (same module as default) — Next.js 16 rejects `config` re-exported from `middleware.ts`. */
export const config = {
  matcher: [
    '/',
    '/admin/:path*',
    '/api/admin/:path*',
    '/api/orders',
    '/api/promo/:path*',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/:path*', // custom ADMIN_SECRET_PATH + любые пути для редиректов (Tilda)
  ],
}
