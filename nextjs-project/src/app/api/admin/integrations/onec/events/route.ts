import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { onecEventsQuerySchema } from '@/lib/validations/onec-exchange'
import { listOnecEvents } from '@/services/onec-exchange.service'

export async function GET(request: Request) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session

  const query = onecEventsQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) return NextResponse.json({ error: 'Некорректные параметры' }, { status: 400 })

  try {
    const { page, pageSize, status, orderNumber } = query.data
    const result = await listOnecEvents(resolveAdminBrandFromRequest(request), page, pageSize, { status, orderNumber })
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Не удалось получить журнал обмена 1С' }, { status: 500 })
  }
}
