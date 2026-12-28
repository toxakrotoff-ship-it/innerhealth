import type { MetadataRoute } from 'next'
import { headers } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { getPostPath } from '@/lib/post-url'
import { getBrandSiteUrl } from '@/lib/brand/site-branding'
import { SPRINT_POWER_PRODUCT_BRAND } from '@/lib/brand/brand-scope'
import { resolveSiteBrand } from '@/lib/brand/brand-context'

/** Регенерация sitemap не чаще раза в час — при добавлении товаров/статей/категорий ссылки появятся в течение часа. */
export const revalidate = 3600
export const dynamic = 'force-dynamic'

/** Статические страницы сайта (без учёта пагинации каталога). */
const STATIC_PATHS: { path: string; changeFrequency: 'yearly' | 'monthly' | 'weekly' | 'daily'; priority: number }[] = [
  { path: '', changeFrequency: 'weekly', priority: 1 },
  { path: 'catalog', changeFrequency: 'weekly', priority: 0.9 },
  { path: 'news', changeFrequency: 'weekly', priority: 0.8 },
  { path: 'o-nas', changeFrequency: 'monthly', priority: 0.7 },
  { path: 'informaciya', changeFrequency: 'weekly', priority: 0.7 },
  { path: 'contacts', changeFrequency: 'monthly', priority: 0.7 },
  { path: 'sotrudnichestvo', changeFrequency: 'monthly', priority: 0.6 },
  { path: 'privacy', changeFrequency: 'yearly', priority: 0.3 },
  { path: 'oferta', changeFrequency: 'yearly', priority: 0.3 },
  { path: 'sertifikaty-sootvetstviya', changeFrequency: 'monthly', priority: 0.5 },
  { path: 'otzyvy', changeFrequency: 'weekly', priority: 0.6 },
  { path: 'faq', changeFrequency: 'weekly', priority: 0.55 },
]

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Каждый домен должен получать sitemap только со своими URL — иначе
  // innerhealth.ru/sitemap.xml и sprintpower.ru/sitemap.xml отдают
  // одинаковый список, перемешивая ссылки двух разных сайтов.
  const headerStore = await headers()
  const requestBrandId = resolveSiteBrand({
    forwardedBrand: headerStore.get('x-brand'),
    host: headerStore.get('x-forwarded-host') || headerStore.get('host'),
  })
  const brands = (
    [
      { id: 'inner' as const, baseUrl: getBrandSiteUrl('inner') },
      { id: 'sprint-power' as const, baseUrl: getBrandSiteUrl('sprint-power') },
    ]
  ).filter(({ id }) => id === requestBrandId)

  const entries: MetadataRoute.Sitemap = brands.flatMap(({ baseUrl }) =>
    STATIC_PATHS.map(({ path, changeFrequency, priority }) => ({
      url: path ? `${baseUrl}/${path}` : baseUrl,
      // Static routes have no trustworthy edit timestamp.
      changeFrequency,
      priority,
    }))
  )

  try {
    const [categories, products, posts, hubs] = await Promise.all([
      prisma.category.findMany({
        where: {
          isPublished: true,
          // Inner promotions use a dynamic listing. Keep parents and hide empty leaves.
          OR: [
            { brand: 'sprint-power' },
            { slug: 'aktsii' },
            { children: { some: { isPublished: true } } },
            {
              products: {
                some: {
                  product: {
                    isDraft: false,
                    slug: { not: null },
                    OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }],
                  },
                },
              },
            },
          ],
        },
        select: { slug: true, updatedAt: true, brand: true },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.product.findMany({
        where: { slug: { not: null }, isDraft: false },
        select: { slug: true, updatedAt: true, brand: true },
      }),
      prisma.post.findMany({
        where: { published: true },
        select: { slug: true, createdAt: true, updatedAt: true, seoUpdatedAt: true, type: true },
      }),
      prisma.seoHub.findMany({
        where: { published: true },
        select: { slug: true, updatedAt: true, brand: true },
      }),
    ])

    const sprintPostPrefix = 'sp-'

    for (const { id, baseUrl } of brands) {
      const isSprint = id === 'sprint-power'

      for (const cat of categories) {
        const categoryBrand = (cat as { brand?: string | null }).brand ?? 'inner'
        if ((isSprint && categoryBrand !== 'sprint-power') || (!isSprint && categoryBrand === 'sprint-power'))
          continue
        entries.push({
          url: `${baseUrl}/catalog/${cat.slug}`,
          lastModified: cat.updatedAt,
          changeFrequency: 'weekly' as const,
          priority: 0.8,
        })
      }

      for (const product of products) {
        const productBrand = (product as { brand?: string | null }).brand ?? null
        const inBrandScope = isSprint
          ? productBrand === SPRINT_POWER_PRODUCT_BRAND
          : productBrand !== SPRINT_POWER_PRODUCT_BRAND
        if (!inBrandScope || !product.slug) continue
        entries.push({
          url: `${baseUrl}/product/${product.slug}`,
          lastModified: product.updatedAt,
          changeFrequency: 'weekly' as const,
          priority: 0.7,
        })
      }

      for (const post of posts) {
        const postInBrandScope = isSprint
          ? post.slug.startsWith(sprintPostPrefix)
          : !post.slug.startsWith(sprintPostPrefix)
        if (!postInBrandScope) continue
        entries.push({
          url: `${baseUrl}${getPostPath({ type: post.type, slug: post.slug })}`,
          lastModified: post.seoUpdatedAt && post.seoUpdatedAt > post.updatedAt ? post.seoUpdatedAt : post.updatedAt,
          changeFrequency: post.type === 'news' ? ('weekly' as const) : ('monthly' as const),
          priority: post.type === 'news' ? 0.65 : 0.6,
        })
      }

      for (const hub of hubs) {
        const hubBrand = (hub as { brand?: string | null }).brand ?? 'inner'
        if ((isSprint && hubBrand !== 'sprint-power') || (!isSprint && hubBrand === 'sprint-power')) {
          continue
        }
        entries.push({
          url: `${baseUrl}/guides/${hub.slug}`,
          lastModified: hub.updatedAt,
          changeFrequency: 'monthly' as const,
          priority: 0.62,
        })
      }
    }
  } catch {
    // Без БД отдаём только статический список
  }

  return entries
}
