import 'server-only'
import type { Prisma } from '@prisma/client'

/** Numeric epoch avoids timestamptz decoding differences between database session time zones. */
export async function onecDatabaseNow(tx: Prisma.TransactionClient): Promise<Date> {
  const [row] = await tx.$queryRaw<Array<{ nowMs: number }>>`
    SELECT (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::double precision AS "nowMs"
  `
  return new Date(row.nowMs)
}
