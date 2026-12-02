import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { getYandexFeed } from '@/services/yandex-feed.service'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET(request: Request) {
  try {
    const feed = await getYandexFeed(resolveBrandOrDefaultFromRequest(request))
    return new Response(feed.xml, {
      headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' },
    })
  } catch {
    // A DB failure must not replace the indexed catalogue with a successful empty feed.
    console.error('[yandex-feed] Feed generation failed')
    return new Response('Feed temporarily unavailable', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' },
    })
  }
}
