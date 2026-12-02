import { NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { onecListQuerySchema, onecProductLinkSchema } from '@/lib/validations/onec-exchange'
import { createOnecProductLink, listOnecProductLinks, OnecExchangeError } from '@/services/onec-exchange.service'

export async function GET(request: Request) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  const query = onecListQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) return NextResponse.json({ error: 'Некорректные параметры' }, { status: 400 })
  try {
    const { page, pageSize } = query.data
    return NextResponse.json(await listOnecProductLinks(resolveAdminBrandFromRequest(request), page, pageSize), {
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch {
    return NextResponse.json({ error: 'Не удалось получить соответствия товаров 1С' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  const query = onecListQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!query.success) return NextResponse.json({ error: 'Некорректные параметры' }, { status: 400 })
  let body: unknown
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Некорректный JSON' }, { status: 400 })
  }
  const parsed = onecProductLinkSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Укажите productId и externalId' }, { status: 400 })
  try {
    const result = await createOnecProductLink(
      resolveAdminBrandFromRequest(request), parsed.data.productId, parsed.data.externalId,
    )
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof OnecExchangeError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'Объект 1С уже связан с другим товаром' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Не удалось сохранить соответствие товара 1С' }, { status: 500 })
  }
}
