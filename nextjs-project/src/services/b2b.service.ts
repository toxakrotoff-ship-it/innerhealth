import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { BrandId } from '@/lib/brand/brand';
import { resolveDbBrand } from '@/lib/brand/brand-db';

/** Get all B2B leads for admin. */
export async function getB2bLeads(brandId: BrandId | null = null) {
  return prisma.b2bLead.findMany({
    where: { brand: resolveDbBrand(brandId) },
    orderBy: { createdAt: 'desc' },
  });
}

/** Create B2B lead. */
export async function createB2bLead(
  data: Prisma.B2bLeadCreateInput,
  brandId: BrandId | null = null,
  catalogVersion?: number
) {
  const lead = { ...data, brand: resolveDbBrand(brandId) };
  if (catalogVersion === undefined) return prisma.b2bLead.create({ data: lead });
  // Keep a concurrent publication from changing the quote between verification and insertion.
  return prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<{ version: number }[]>`
      SELECT version FROM "WholesaleCatalog" WHERE brand = 'inner' FOR SHARE
    `;
    if (rows[0]?.version !== catalogVersion) return null;
    return tx.b2bLead.create({ data: lead });
  });
}
