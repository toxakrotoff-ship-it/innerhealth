import { describe, expect, it } from 'vitest'
import { buildCatalogListPath, parseCatalogSearchParams, type CatalogSearchParams } from './catalog-list-path'
import { CATALOG_PAGE_SIZE, getCatalogCanonicalPath, getCatalogListingRobots } from './catalog-listing-robots'

function listing(params: CatalogSearchParams, matchingTotal = 22) {
  return { parsed: parseCatalogSearchParams(params), matchingTotal, brandId: 'inner' as const }
}

describe('catalog indexing', () => {
  it.each([{ view: 'list' }, { sort: 'name_asc' }, { page: '1', sort: 'price_asc', view: 'list' }])(
    'consolidates presentation variants when all products fit the page %o', params => {
      const catalog = listing(params, CATALOG_PAGE_SIZE)
      expect(getCatalogCanonicalPath(catalog)).toBe('/catalog')
      expect(getCatalogListingRobots(catalog)).toEqual({ index: true, follow: true })
    }
  )

  it.each([{ q: 'бульон' }, { minPrice: '0' }, { maxPrice: '1090' }, { brand: 'inner' }, { promo: '1' }])(
    'keeps filtered results out of search even with matching products %o', params => {
      const catalog = listing(params)
      expect(getCatalogListingRobots(catalog)).toEqual({ index: false, follow: true })
      expect(getCatalogCanonicalPath(catalog)).toBe(buildCatalogListPath(catalog.parsed))
    }
  )

  it('uses actual page bounds and keeps every nonempty unfiltered page discoverable', () => {
    expect(getCatalogListingRobots(listing({}, 0)).index).toBe(false)
    expect(getCatalogListingRobots(listing({ page: '2' }, CATALOG_PAGE_SIZE)).index).toBe(false)
    const catalog = listing({ page: '6', view: 'list' }, 5 * CATALOG_PAGE_SIZE + 1)
    expect(getCatalogListingRobots(catalog).index).toBe(true)
    expect(getCatalogCanonicalPath(catalog)).toBe('/catalog?page=6')
    expect(buildCatalogListPath(catalog.parsed)).toBe('/catalog?page=6&view=list')
  })

  it('does not equate different result sets when sorting changes page membership', () => {
    const catalog = listing({ page: '2', view: 'list', sort: 'price_desc' }, CATALOG_PAGE_SIZE + 1)
    expect(getCatalogListingRobots(catalog)).toEqual({ index: false, follow: true })
    expect(getCatalogCanonicalPath(catalog)).toBe('/catalog?page=2&sort=price_desc')
  })

  it('handles repeated URL keys without throwing or exposing tracking parameters', () => {
    const catalog = listing({ q: [' чай ', 'вода'], brand: ['inner', 'other'], maxPrice: 'Infinity' })
    expect(catalog.parsed).toMatchObject({ q: 'чай', brands: ['inner'], maxPrice: undefined })
    expect(getCatalogListingRobots(catalog).index).toBe(false)
  })

  it('preserves the Sprint Power indexing policy', () => {
    const catalog = { ...listing({ q: 'питание', view: 'list' }), brandId: 'sprint-power' as const }
    expect(getCatalogListingRobots(catalog).index).toBe(true)
    expect(getCatalogCanonicalPath(catalog)).toBe(buildCatalogListPath(catalog.parsed))
  })
})
