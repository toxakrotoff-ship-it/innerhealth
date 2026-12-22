import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { catalogChange } from '@/lib/wholesale/catalog'
import { publishWholesaleChange, readWholesaleCatalog } from '@/services/wholesale.service'

async function authorize(request: Request) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  if (resolveAdminBrandFromRequest(request) !== 'inner') {
    return NextResponse.json({ error: 'Каталог доступен только для Inner Health.' }, { status: 404 })
  }
}

export async function GET(request: Request) {
  const error = await authorize(request)
  if (error) return error
  return NextResponse.json(await readWholesaleCatalog(), {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}

export async function PATCH(request: Request) {
  const error = await authorize(request)
  if (error) return error
  const parsed = catalogChange.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return NextResponse.json({ error: 'Проверьте поля, цены и формат файла.' }, { status: 400 })
  const result = await publishWholesaleChange(parsed.data)
  if (result === 'conflict')
    return NextResponse.json(
      { error: 'Каталог уже изменён. Обновите список перед сохранением.' },
      { status: 409 },
    )
  if (result === 'invalid')
    return NextResponse.json(
      { error: 'Проверьте выбранные товары, группу вариантов и цены от 1 до 1 000 000 ₽.' },
      { status: 400 },
    )
  return NextResponse.json(result)
}
