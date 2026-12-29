import Link from 'next/link'
import Image from 'next/image'
import type { Metadata } from 'next'
import { Suspense } from 'react'
import * as productService from '@/services/product.service'
import { ProductCard } from '@/components/site/product-card'
import { GroupedProductCard } from '@/components/site/grouped-product-card'
import { ProductListRow } from '@/components/site/product-list-row'
import { CatalogControls } from '@/components/site/catalog-controls'
import { Breadcrumbs } from '@/components/site/breadcrumbs'
import { getFirstPhotoBlurDataURL } from '@/lib/product-photos'
import {
  filterCatalogBlockCategories,
  getCategoryImageObjectPosition,
  resolveCategoryImage,
} from '@/lib/catalog-categories'
import { getCategoryCardImageAlt } from '@/lib/image-alt-text'
import { AdaptiveContainer } from '@/components/ui/adaptive-container'
import { FluidGrid } from '@/components/ui/fluid-grid'
import { ScalableSpacing } from '@/components/ui/scalable-spacing'
import { TiltCard } from '@/components/ui/tilt-card'
import { Heading1, Heading2 } from '@/components/ui/responsive-text'
import { getResolvedBlock } from '@/services/content-block.service'
import { BreadcrumbJsonLd } from '@/components/site/breadcrumb-json-ld'
import { CatalogZeroHitReporter } from '@/components/site/catalog-zero-hit-reporter'
import { buildCatalogListPath, parseCatalogSearchParams, type CatalogSearchParams } from '@/lib/catalog-list-path'
import { CATALOG_PAGE_SIZE, getCatalogCanonicalPath, getCatalogListingRobots } from '@/lib/catalog-listing-robots'
import { groupProductsForListing } from '@/lib/product-grouping'
import { getServerBrandContext } from '@/lib/brand/brand-server'
import { getPromotionsCategorySlug, isSprintPowerBrand } from '@/lib/brand/brand-scope'
import { countPublicGiftPromotions } from '@/services/gift-promotion.service'
import { trimToNull } from '@/lib/seo'
import {
  getCatalogBlockCategories,
  type PublicCatalogCategory,
} from '@/services/category.service'

/** Статический рендер каталога, ревалидация раз в 10 минут. */
export const revalidate = 600
export const dynamic = 'force-dynamic'

interface CatalogPageProps {
  searchParams: Promise<CatalogSearchParams>
}

function getCatalogDescription(siteTitle: string): string {
  if (siteTitle === 'Sprint Power') {
    return 'Каталог Sprint Power: спортивное питание и нутриенты для силы, восстановления и выносливости.'
  }
  return 'Сухие бульоны, пептиды коллагена, функциональные грибы и нутриенты Inner Health. Состав, фасовки, цены и доставка по России.'
}

export async function generateMetadata({
  searchParams,
}: CatalogPageProps): Promise<Metadata> {
  const { siteTitle, brandId } = await getServerBrandContext()
  const raw = await searchParams
  const p = parseCatalogSearchParams(raw)
  const matchingTotal = await productService.countCatalogProducts({
    q: p.q,
    brands: p.brands,
    minPrice: p.minPrice,
    maxPrice: p.maxPrice,
    promoOnly: p.promoOnly,
    sort: p.sort,
    brandId,
  })
  const canonicalPath = getCatalogCanonicalPath({ parsed: p, matchingTotal, brandId })
  const robots = getCatalogListingRobots({ parsed: p, matchingTotal, brandId })
  const titleBase = brandId === 'inner' ? 'Каталог бульонов, коллагена, грибов и нутриентов' : 'Каталог'
  const title = p.page > 1 ? `${titleBase} — страница ${p.page}` : titleBase
  return {
    title,
    description: getCatalogDescription(siteTitle),
    alternates: { canonical: canonicalPath },
    robots,
    openGraph: {
      title: `${title} | ${siteTitle}`,
      description:
        'Выберите категорию и оформите заказ онлайн. Акции, подарки и консультации по ассортименту.',
      url: canonicalPath,
    },
  }
}

export default async function CatalogPage({ searchParams }: CatalogPageProps) {
  const { brandId } = await getServerBrandContext()
  const isSprintTheme = isSprintPowerBrand(brandId)
  const sp = await searchParams
  const parsed = parseCatalogSearchParams(sp)
  const {
    page,
    q,
    minPrice,
    maxPrice,
    brands: selectedBrands,
    promoOnly,
    sort,
    view,
  } = parsed

  const now = new Date()
  const [categories, brandOptions, catalogResult, publicGiftPromotionCount, publicPromotionProductCount] = await Promise.all([
    getCatalogBlockCategories(brandId),
    productService.getCatalogBrandOptions().then((options) =>
      isSprintPowerBrand(brandId)
        ? options.filter((b) => b === 'sprint-power')
        : options.filter((b) => b !== 'sprint-power')
    ),
    productService.getCatalogProducts({
      page,
      pageSize: CATALOG_PAGE_SIZE,
      q,
      brands: selectedBrands,
      minPrice,
      maxPrice,
      promoOnly,
      sort,
      brandId,
    }),
    countPublicGiftPromotions(now, brandId),
    productService.countPublicPromotionProducts(brandId),
  ])

  const catalogBlockCategories = filterCatalogBlockCategories(categories, { brandId })
  const promotionsCategorySlug = getPromotionsCategorySlug(brandId)
  const hasPromotionContent = publicGiftPromotionCount + publicPromotionProductCount > 0
  const visibleCatalogBlockCategories =
    hasPromotionContent && !catalogBlockCategories.some((category) => category.slug === promotionsCategorySlug)
      ? [
          ...catalogBlockCategories,
          {
            id: '__promotions__',
            brand: isSprintTheme ? 'sprint-power' : 'inner',
            title: 'Акции',
            slug: promotionsCategorySlug,
            image: null,
            imageAlt: 'Акции',
            catalogTeaser: null,
            sortOrder: Number.MAX_SAFE_INTEGER,
            _count: { products: publicPromotionProductCount },
          } satisfies PublicCatalogCategory,
        ]
      : catalogBlockCategories
  const hasNextPage = catalogResult.hasNextPage
  const products = catalogResult.items
  const listingItems = groupProductsForListing(products, { preferFirstMatch: Boolean(q) })

  const categoriesFontBlock = await getResolvedBlock('catalog', 'categories.fontVariant', brandId)
  const categoryTitleFont =
    categoriesFontBlock?.text?.trim()?.toLowerCase() === 'sans'
      ? 'font-sans'
      : categoriesFontBlock?.text?.trim()?.toLowerCase() === 'script'
        ? 'font-script'
        : 'font-display'

  const buildPageHref = (nextPage: number) => buildCatalogListPath({ ...parsed, page: nextPage })

  const breadcrumbItems = [
    { label: 'Главная', href: '/' },
    { label: 'Каталог' },
  ]
  const catalogCurrentPath = getCatalogCanonicalPath({ parsed, matchingTotal: catalogResult.total, brandId })

  return (
    <section className={isSprintTheme ? 'bg-[#060A14]' : ''}>
      <AdaptiveContainer
        maxWidth="default"
        className={`pt-2 md:pt-3 pb-12 sm:pb-16 md:pb-20 lg:pb-24 ${isSprintTheme ? 'text-slate-100' : ''}`}
      >
        <BreadcrumbJsonLd items={breadcrumbItems} currentPath={catalogCurrentPath} />
        <Suspense fallback={null}>
          <CatalogZeroHitReporter key={q} query={q} hasProducts={catalogResult.total > 0} />
        </Suspense>
        <Breadcrumbs items={breadcrumbItems} isInverted={isSprintTheme} />
        <Heading1 className={`mb-6 mt-0 ${isSprintTheme ? 'text-slate-100' : ''}`}>
          {page > 1 ? `Каталог — страница ${page}` : 'Каталог'}
        </Heading1>
        <CatalogControls
          key={q}
          initialQuery={q}
          brandOptions={brandOptions}
          selectedBrands={selectedBrands}
          minPrice={minPrice}
          maxPrice={maxPrice}
          promoOnly={promoOnly}
          sort={sort}
          view={view}
          isSprintTheme={isSprintTheme}
        />
        {!q && <ScalableSpacing size="lg">
          <FluidGrid
            cols={2}
            colsTablet={3}
            colsDesktop={3}
            gap={4}
            adaptiveGap
          >
            {visibleCatalogBlockCategories.map((cat) => {
              const bgImage = resolveCategoryImage(cat.slug, cat.image, {
                sprintFallback: isSprintTheme,
              })
              const imagePosition = getCategoryImageObjectPosition(cat.slug)
              const categorySubtitle = isSprintTheme ? null : trimToNull(cat.catalogTeaser)
              return (
                <Link
                  key={cat.id}
                  href={`/catalog/${cat.slug}`}
                  className={`block transition-shadow rounded-2xl ${
                    isSprintTheme ? 'hover:border-[#7AA2FF] hover:shadow-[0_0_0_1px_rgba(122,162,255,0.35)]' : 'hover:shadow-md hover:border-action-blue'
                  }`}
                >
                  <TiltCard variant={isSprintTheme ? 'dark' : 'default'}>
                    <div
                      className={`relative flex h-[180px] flex-col items-center justify-center overflow-hidden rounded-2xl p-6 text-center sm:h-[190px] lg:h-[200px] ${
                        !bgImage ? (isSprintTheme ? 'bg-[#0F172A]' : 'bg-soft-background') : ''
                      }`}
                    >
                      {bgImage && (
                        <>
                          <Image
                            src={bgImage}
                            alt={trimToNull(cat.imageAlt) ?? getCategoryCardImageAlt(cat.title)}
                            fill
                            className={imagePosition}
                            sizes={isSprintTheme ? '(max-width: 768px) 100vw, 50vw' : '(max-width: 768px) 50vw, 33vw'}
                          />
                          <div
                            className="absolute inset-0 rounded-2xl bg-black/12"
                            aria-hidden
                          />
                        </>
                      )}
                      <span
                        className={`relative z-10 block min-h-[2.5em] max-w-[24ch] line-clamp-2 text-balance text-lg font-medium leading-tight drop-shadow-md ${categoryTitleFont} ${
                          bgImage ? 'text-white' : isSprintTheme ? 'text-slate-100' : 'text-text'
                        }`}
                      >
                        {cat.title}
                      </span>
                      {categorySubtitle ? (
                        <span
                          className={`relative z-10 mt-1.5 max-w-[32ch] line-clamp-6 text-xs font-normal leading-[1.15] tracking-normal drop-shadow ${
                            bgImage ? 'text-white/88' : 'text-gray-600'
                          }`}
                        >
                          {categorySubtitle}
                        </span>
                      ) : null}
                    </div>
                  </TiltCard>
                </Link>
              )
            })}
          </FluidGrid>
        </ScalableSpacing>}

        <ScalableSpacing size="lg">
          <Heading2 className={`mb-6 ${isSprintTheme ? 'text-slate-100' : ''}`}>
            {q ? 'Результаты поиска' : 'Все товары'}
          </Heading2>
        </ScalableSpacing>
        {products.length === 0 ? (
          <div className={isSprintTheme ? 'text-slate-300' : 'text-gray-600'}>
            <p>{q ? 'Ничего не нашли. Попробуйте другое название или измените фильтры.' : 'По выбранным условиям товаров нет.'}</p>
            <Link href="/catalog" className="mt-3 inline-block font-medium underline underline-offset-4">
              Показать все товары
            </Link>
          </div>
        ) : (
          <>
            {view === 'grid' ? (
              <FluidGrid
                cols={2}
                colsTablet={3}
                colsDesktop={4}
                colsXl={5}
                cols2xl={5}
                cols3xl={6}
                cols4xl={6}
                gap="6"
                adaptiveGap={false}
                className="max-sm:grid-cols-1 gap-6 md:gap-7 lg:gap-8 xl:gap-10 2xl:gap-12 3xl:gap-14 4xl:gap-16 5xl:gap-20 6xl:gap-24"
              >
                {listingItems.map((item, index) =>
                  item.kind === 'single' ? (
                    <ProductCard
                      key={item.product.id}
                      id={item.product.id}
                      title={item.product.title}
                      brand={item.product.brand}
                      sku={item.product.sku}
                      weight={item.product.weight}
                      showSku={false}
                      price={item.product.price}
                      priceOld={item.product.priceOld}
                      photo={item.product.photo}
                      photos={'photos' in item.product ? item.product.photos : undefined}
                      slug={item.product.slug}
                      isPromoEligible={item.product.isPromoEligible}
                      discountPrice={item.product.discountPrice}
                      quantity={item.product.quantity}
                      isPreorderEnabled={item.product.isPreorderEnabled}
                      isPartner={item.product.isPartner}
                      priority={index < 2}
                      blurDataURL={'photos' in item.product ? getFirstPhotoBlurDataURL(item.product.photos) : undefined}
                    />
                  ) : (
                    <GroupedProductCard
                      key={q ? `${item.parentUid}:${q}:${sort}:${item.defaultVariantId}` : item.parentUid}
                      group={item}
                      priority={index < 2}
                      showSku={false}
                    />
                  )
                )}
              </FluidGrid>
            ) : (
              <div className={`space-y-3 ${isSprintTheme ? '**:border-slate-700' : ''}`}>
                {products.map((p) => (
                  <ProductListRow
                    key={p.id}
                    id={p.id}
                    title={p.title}
                    sku={p.sku}
                    showSku={false}
                    price={p.price}
                    priceOld={p.priceOld}
                    photo={p.photo}
                    slug={p.slug}
                    isPromoEligible={p.isPromoEligible}
                    discountPrice={p.discountPrice}
                    quantity={p.quantity}
                    isPreorderEnabled={p.isPreorderEnabled}
                  />
                ))}
              </div>
            )}
            {(page > 1 || hasNextPage) && (
              <nav
                className="mt-10 md:mt-12 flex flex-wrap items-center justify-center gap-2"
                aria-label="Пагинация каталога"
              >
                {page > 1 && (
                  <Link
                    href={buildPageHref(page - 1)}
                    className={`px-4 py-2 rounded-full border font-medium transition-colors min-h-[44px] inline-flex items-center justify-center ${
                      isSprintTheme
                        ? 'border-slate-600 bg-[#0F172A] text-slate-100 hover:border-[#7AA2FF] hover:text-[#9AB8FF]'
                        : 'border-gray-300 bg-white text-text hover:bg-gray-50 hover:border-action-blue'
                    }`}
                  >
                    ← Назад
                  </Link>
                )}
                <span className={`px-4 py-2 text-sm ${isSprintTheme ? 'text-slate-400' : 'text-gray-600'}`}>
                  Страница {page}
                </span>
                {hasNextPage && (
                  <Link
                    href={buildPageHref(page + 1)}
                    className={`px-4 py-2 rounded-full border font-medium transition-colors min-h-[44px] inline-flex items-center justify-center ${
                      isSprintTheme
                        ? 'border-slate-600 bg-[#0F172A] text-slate-100 hover:border-[#7AA2FF] hover:text-[#9AB8FF]'
                        : 'border-gray-300 bg-white text-text hover:bg-gray-50 hover:border-action-blue'
                    }`}
                  >
                    Вперёд →
                  </Link>
                )}
              </nav>
            )}
          </>
        )}
      </AdaptiveContainer>
    </section>
  )
}
