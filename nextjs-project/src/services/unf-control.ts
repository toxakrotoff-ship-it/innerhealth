import 'server-only'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import type { Control, Switches } from '@/lib/unf-work'
import { UnfError } from './unf-stock.service'

const patch = z.strictObject({ packing: z.boolean(), onec: z.boolean(), checking: z.boolean(),
  fiscal: z.boolean(), alerts: z.boolean() }).partial().refine(data => Object.keys(data).length === 1)
export async function switches(db: Pick<typeof prisma, 'unfControl'> = prisma): Promise<Switches> {
  const data = await db.unfControl.findUnique({ where: { id: 'inner' },
    select: { packing: true, onec: true, checking: true, fiscal: true, alerts: true } })
  return data ?? { packing: true, onec: true, checking: true, fiscal: true, alerts: false }
}
export async function checkWork(db: Pick<typeof prisma, 'unfControl'> = prisma, action?: string) {
  const flags = await switches(db)
  if (!flags.packing || !flags.onec) throw new UnfError('Сборка или обмен с УНФ приостановлены администратором', 503)
  if (!flags.checking && ['scan','replace','retry','reconcile','finish','sell'].includes(action ?? '')) {
    throw new UnfError('Учебная проверка кодов отключена', 503)
  }
  if (!flags.fiscal && ['sell','return','resolve'].includes(action ?? '')) throw new UnfError('Учебная касса отключена', 503)
  return flags
}
export async function control(change?: { adminId: string; body: unknown }): Promise<Control> {
  if (change) {
    const parsed = patch.safeParse(change.body)
    if (!parsed.success) throw new UnfError('Измените один переключатель', 400)
    const data = { ...parsed.data, changedBy: change.adminId,
      ...(parsed.data.alerts === undefined ? {} : { alertsSince: parsed.data.alerts ? new Date() : null }) }
    await prisma.unfControl.upsert({ where: { id: 'inner' }, create: { id: 'inner', ...data }, update: data })
  }
  const notices = await prisma.unfNotice.findMany({ orderBy: { createdAt: 'desc' }, take: 25 })
  return { ...await switches(), notices: notices.map(n => ({ time: n.createdAt.toISOString(), text: n.text, status: n.status })) }
}
