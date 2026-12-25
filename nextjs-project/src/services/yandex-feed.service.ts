import 'server-only'
import { prisma } from '@/lib/prisma'
import type { BrandId } from '@/lib/brand/brand'
import { SPRINT_POWER_PRODUCT_BRAND } from '@/lib/brand/brand-scope'
import { buildYandexFeed } from '@/lib/yandex-feed'
import { getResolvedBlock } from '@/services/content-block.service'
import { getSettingsMap } from '@/services/settings.service'
import { isYcpEnabledForBrand, isYcpProductEligible } from '@/lib/ycp/config'
import { readUnfSnapshot } from '@/services/unf-stock.service'
import { trainingCatalog } from '@/services/unf-catalog'

export async function getYandexFeed(brandId: BrandId) {
  const now = new Date()
  const [products, categories, settings, legalName, snapshot] = await Promise.all([
    prisma.product.findMany({
      where: {
        isDraft: false,
        slug: { not: null },
        ...(brandId === 'sprint-power'
          ? { brand: SPRINT_POWER_PRODUCT_BRAND }
          : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] }),
      },
      orderBy: { id: 'asc' },
      select: {
        id: true, brand: true, slug: true, title: true, description: true, text: true,
        photo: true, photos: true, price: true, priceOld: true, quantity: true, sku: true,
        isDraft: true, isPartner: true, weight: true, length: true, width: true, height: true,
        onecLinks: brandId === 'inner' && { where: { brand: 'inner' }, select: { externalId: true } },
        categories: { orderBy: [{ sortOrder: 'asc' }, { categoryId: 'asc' }], select: { categoryId: true } },
      },
    }),
    prisma.category.findMany({
      where: { brand: brandId, isPublished: true },
      orderBy: { id: 'asc' },
      select: { id: true, title: true, parentId: true, brand: true, isPublished: true },
    }),
    getSettingsMap(['schema_org_legal_name'], { brandId }),
    getResolvedBlock('footer', 'footer.legal.fullName', brandId),
    brandId === 'inner' ? readUnfSnapshot().catch(() => null) : null,
  ])
  const classify = snapshot && !snapshot.stale ? trainingCatalog(snapshot.rows) : null
  return buildYandexFeed({
    brandId, categories, now,
    products: products.map(product => {
      const card = classify?.(product.id, product.onecLinks?.[0]?.externalId)
      // UNF left-pads EAN-13 to GTIN-14. Never export internal codes or case-level GTINs.
      if (!card?.gtin || card.issue || !/^0[13-9]/.test(card.gtin)) return product
      return { ...product, barcode: card.gtin.slice(1) }
    }),
    company: settings.schema_org_legal_name?.trim() || legalName?.text?.trim() || '',
    checkoutEnabledForProduct: isYcpEnabledForBrand(brandId) ? isYcpProductEligible : undefined,
  })
}
