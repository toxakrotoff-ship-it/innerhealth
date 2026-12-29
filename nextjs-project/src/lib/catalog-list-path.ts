export interface ParsedCatalogSearch {
  page: number
  q: string
  minPrice?: number
  maxPrice?: number
  brands: string[]
  promoOnly: boolean
  sort: 'newest' | 'price_asc' | 'price_desc' | 'name_asc'
  view: 'grid' | 'list'
}

export type CatalogSearchParams = Partial<Record<
  'page' | 'q' | 'minPrice' | 'maxPrice' | 'brand' | 'promo' | 'sort' | 'view',
  string | string[]
>>

export function parseCatalogSearchParams(sp: CatalogSearchParams): ParsedCatalogSearch {
  // Next supplies arrays for repeated URL keys. Use the first value as URLSearchParams.get does.
  const first = (value?: string | string[]) => Array.isArray(value) ? value[0] : value
  const q = first(sp.q)?.trim() ?? ''
  const minPrice = Number(first(sp.minPrice) || NaN)
  const maxPrice = Number(first(sp.maxPrice) || NaN)
  const promoOnly = first(sp.promo) === '1'
  const brands = (first(sp.brand) ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
  const order = first(sp.sort)
  const sort = order === 'price_asc' || order === 'price_desc' || order === 'name_asc' ? order : 'newest'
  const view = first(sp.view) === 'list' ? 'list' : 'grid'
  const page = Math.max(1, parseInt(first(sp.page) ?? '', 10) || 1)
  return {
    page: Number.isSafeInteger(page) ? page : 1,
    q,
    minPrice: Number.isFinite(minPrice) ? minPrice : undefined,
    maxPrice: Number.isFinite(maxPrice) ? maxPrice : undefined,
    brands,
    promoOnly,
    sort,
    view,
  }
}

/**
 * Stable catalog URL path (path + query) for canonical URLs and BreadcrumbList @id.
 */
export function buildCatalogListPath(input: {
  page?: number
  q?: string
  minPrice?: number
  maxPrice?: number
  brands?: string[]
  promoOnly?: boolean
  sort?: ParsedCatalogSearch['sort']
  view?: ParsedCatalogSearch['view']
}): string {
  const params = new URLSearchParams()
  const page = input.page != null && input.page > 1 ? input.page : undefined
  if (page != null) params.set('page', String(page))
  const q = input.q?.trim()
  if (q) params.set('q', q)
  if (input.minPrice != null && !Number.isNaN(input.minPrice)) params.set('minPrice', String(input.minPrice))
  if (input.maxPrice != null && !Number.isNaN(input.maxPrice)) params.set('maxPrice', String(input.maxPrice))
  if (input.brands && input.brands.length > 0) params.set('brand', input.brands.join(','))
  if (input.promoOnly) params.set('promo', '1')
  if (input.sort && input.sort !== 'newest') params.set('sort', input.sort)
  if (input.view && input.view !== 'grid') params.set('view', input.view)
  const qs = params.toString()
  return qs ? `/catalog?${qs}` : '/catalog'
}
