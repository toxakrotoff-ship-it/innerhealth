import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { UnfError } from '@/services/unf-stock.service'

export async function unfResponse(request: Request, run: (adminId: string) => Promise<unknown>) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  const headers = { 'Cache-Control': 'private, no-store' }
  const requested = new URL(request.url).searchParams.getAll('brand')
  if (requested.length !== 1 || requested[0] !== 'inner' || resolveAdminBrandFromRequest(request) !== 'inner') {
    return NextResponse.json({ error: 'Сверка доступна только в Inner Health' }, { status: 404, headers })
  }
  try {
    return NextResponse.json(await run(session.user.id), { headers })
  } catch (error) {
    const known = error instanceof UnfError
    return NextResponse.json({ error: known ? error.message : 'Не удалось обработать запрос УНФ' },
      { status: known ? error.status : 500, headers })
  }
}
