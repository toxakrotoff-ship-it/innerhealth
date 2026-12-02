import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { onecListQuerySchema, onecRetrySchema } from '@/lib/validations/onec-exchange'
import { retryOnecEvent, OnecExchangeError } from '@/services/onec-exchange.service'

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  if (!session.user.id) return NextResponse.json({ error: 'Повторно войдите в админку' }, { status: 401 })
  const query = onecListQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) return NextResponse.json({ error: 'Некорректные параметры' }, { status: 400 })
  let body: unknown
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Некорректный JSON' }, { status: 400 })
  }
  const parsed = onecRetrySchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Обновите карточку события перед повтором' }, { status: 400 })
  try {
    const { id } = await context.params
    const event = await retryOnecEvent(resolveAdminBrandFromRequest(request), id, session.user.id, parsed.data.expectedAttemptCount)
    return NextResponse.json(event, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof OnecExchangeError) return NextResponse.json({ error: error.message }, { status: error.status })
    return NextResponse.json({ error: 'Не удалось поставить событие в очередь повторно' }, { status: 500 })
  }
}
