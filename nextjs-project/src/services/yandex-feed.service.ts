import 'server-only'
import { prisma } from '@/lib/prisma'
import type { BrandId } from '@/lib/brand/brand'
import { SPRINT_POWER_PRODUCT_BRAND } from '@/lib/brand/brand-scope'
import { buildYandexFeed } from '@/lib/yandex-feed'
import { getResolvedBlock } from '@/services/content-block.service'
import { getSettingsMap } from '@/services/settings.service'
import { isYcpEnabledForBrand, isYcpProductEligible } from '@/lib/ycp/config'

export async function getYandexFeed(brandId: BrandId) {
  const now = new Date()
  const [products, categories, settings, legalName] = await Promise.all([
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
        isDraft: true, weight: true, length: true, width: true, height: true,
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
  ])
  return buildYandexFeed({
    brandId, products, categories, now,
    company: settings.schema_org_legal_name?.trim() || legalName?.text?.trim() || '',
    checkoutEnabledForProduct: isYcpEnabledForBrand(brandId) ? isYcpProductEligible : undefined,
  })
}
