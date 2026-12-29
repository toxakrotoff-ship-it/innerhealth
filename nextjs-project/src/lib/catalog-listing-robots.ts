import type { BrandId } from '@/lib/brand/brand'
import { buildCatalogListPath, type ParsedCatalogSearch } from '@/lib/catalog-list-path'

export const CATALOG_PAGE_SIZE = 24

interface CatalogListing {
  parsed: ParsedCatalogSearch
  matchingTotal: number
  brandId: BrandId
}

export function getCatalogCanonicalPath({ parsed, matchingTotal, brandId }: CatalogListing): string {
  if (brandId === 'sprint-power') return buildCatalogListPath(parsed)

  // Sorting a multi-page listing can change which products appear on each page.
  return buildCatalogListPath({
    ...parsed,
    view: undefined,
    sort: matchingTotal > CATALOG_PAGE_SIZE ? parsed.sort : undefined,
  })
}

export function getCatalogListingRobots({ parsed, matchingTotal, brandId }: CatalogListing) {
  const hasQuery = parsed.q.trim().length > 0
  if (brandId === 'sprint-power') {
    const index = parsed.page <= 5 && !(hasQuery && matchingTotal === 0) && parsed.brands.length < 2
    return { index, follow: true }
  }

  const hasProducts = (parsed.page - 1) * CATALOG_PAGE_SIZE < matchingTotal
  const filtered = hasQuery || parsed.brands.length > 0 || parsed.promoOnly ||
    parsed.minPrice != null || parsed.maxPrice != null
  const alternateOrder = parsed.sort !== 'newest' && matchingTotal > CATALOG_PAGE_SIZE
  return { index: hasProducts && !filtered && !alternateOrder, follow: true }
}
