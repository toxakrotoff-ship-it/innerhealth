import { timingSafeEqual } from 'node:crypto'
import { scanNotices } from '@/services/unf-notices'

export async function POST(request: Request) {
  const key = Buffer.from(process.env.UNF_NOTICE_TOKEN || '')
  const given = Buffer.from(request.headers.get('x-cron-token') || '')
  if (key.length < 32 || given.length !== key.length || !timingSafeEqual(key, given)) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  return Response.json(await scanNotices())
}
