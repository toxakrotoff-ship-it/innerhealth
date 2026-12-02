import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { onecListQuerySchema } from '@/lib/validations/onec-exchange'
import { suggestOnecProducts } from '@/services/onec-exchange.service'

const querySchema = onecListQuerySchema.extend({ q: z.string().trim().min(2).max(120) })

export async function GET(request: Request) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) return NextResponse.json({ error: 'Введите минимум два символа названия или артикула' }, { status: 400 })
  try {
    return NextResponse.json(await suggestOnecProducts(resolveAdminBrandFromRequest(request), query.data.q), { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: 'Не удалось найти товары' }, { status: 500 })
  }
}
