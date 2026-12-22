import 'server-only'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { applyChange, initialCatalog, type CatalogChange } from '@/lib/wholesale/catalog'
import { itemSchema, type CatalogState } from '@/lib/wholesale/model'

export async function readWholesaleCatalog(): Promise<CatalogState> {
  const { version, items, presentation } = await prisma.wholesaleCatalog.findUniqueOrThrow({
    where: { brand: 'inner' },
  })
  return { version, items: items === null ? initialCatalog : z.array(itemSchema).parse(items), presentation }
}

export async function publishWholesaleChange(change: CatalogChange) {
  const current = await readWholesaleCatalog()
  if (current.version !== change.version) return 'conflict'
  const next = applyChange(current, change)
  if (!next) return 'invalid'
  const updated = await prisma.wholesaleCatalog.updateMany({
    where: { brand: 'inner', version: current.version },
    data: next,
  })
  return updated.count === 1 ? next : 'conflict'
}
