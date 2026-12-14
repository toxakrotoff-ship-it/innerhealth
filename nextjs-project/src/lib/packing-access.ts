import 'server-only'
import { getServerSession } from 'next-auth'
import { NextResponse } from 'next/server'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { UnfError } from '@/services/unf-stock.service'
import { resolveBrandByHost } from '@/lib/brand/brand'
import type { Prisma } from '@prisma/client'

export const staffFilter = {
  OR: [{ role: 'ADMIN' }, { role: 'PACKER' }, { role: 'WRITER', canPack: true }],
} satisfies Prisma.UserWhereInput

export const personSelect = { id: true, name: true, lastName: true, role: true, canPack: true,
  mustChangePassword: true, sessionVersion: true } as const
type Person = Prisma.UserGetPayload<{ select: typeof personSelect }>
export function staff(person: Person) {
  return { id: person.id, name: [person.name, person.lastName].filter(Boolean).join(' ') || 'Сотрудник · ' + person.id.slice(-6) }
}

export async function packingUser(admin = false) {
  const current = (await getServerSession(authOptions))?.user
  if (!current?.id) throw new UnfError('Войдите в систему', 401)
  const user = await prisma.user.findFirst({ where: { id: current.id, ...staffFilter }, select: personSelect })
  if (!user || user.mustChangePassword || user.role !== current.role || current.sessionVersion !== user.sessionVersion ||
    (admin && user.role !== 'ADMIN')) throw new UnfError('Нет доступа к сборке', 403)
  return user
}

export async function packingResponse(request: Request, run: (user: Person) => Promise<unknown>, admin = false) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    const user = await packingUser(admin)
    const url = new URL(request.url)
    const brands = url.searchParams.getAll('brand')
    if ((admin && brands.length !== 1) || brands.some(b => b !== 'inner') ||
        resolveBrandByHost(request.headers.get('x-forwarded-host') || request.headers.get('host') || url.host) === 'sprint-power') {
      throw new UnfError('Только Inner Health', 404)
    }
    if (request.method === 'POST' && (['cross-site','same-site'].includes(request.headers.get('sec-fetch-site') || '') ||
        request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')) throw new UnfError('Недопустимый запрос', 403)
    return NextResponse.json(await run(user), { headers })
  } catch (error) {
    const known = error instanceof UnfError
    return NextResponse.json({ error: known ? error.message : 'Не удалось обработать запрос сборки' },
      { status: known ? error.status : 500, headers })
  }
}
