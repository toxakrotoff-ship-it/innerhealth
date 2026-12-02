import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { onecListQuerySchema } from '@/lib/validations/onec-exchange'
import { listOnecAttempts } from '@/services/onec-worker.service'
import { OnecExchangeError } from '@/services/onec-exchange.service'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  const query = onecListQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) return NextResponse.json({ error: 'Некорректные параметры' }, { status: 400 })
  try {
    const { id } = await context.params
    const { page, pageSize } = query.data
    const result = await listOnecAttempts(resolveAdminBrandFromRequest(request), id, page, pageSize)
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof OnecExchangeError) return NextResponse.json({ error: error.message }, { status: error.status })
    return NextResponse.json({ error: 'Не удалось получить историю попыток обмена 1С' }, { status: 500 })
  }
}
