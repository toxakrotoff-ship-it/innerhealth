import { createHash } from 'node:crypto'
import type { BrandId } from '@/lib/brand/brand'
import { productBelongsToBrandScope } from '@/lib/brand/brand-scope'
import { getBrandSiteConfig, getBrandSiteUrl } from '@/lib/brand/site-branding'
import { parseProductGalleryPhotos } from '@/lib/product-gallery'
import { sanitizeProductText } from '@/lib/sanitize-text'
import { isYcpProductEligible } from '@/lib/ycp/product-eligibility'

export interface FeedCategory {
  id: string
  title: string
  brand: string
  isPublished: boolean
  parentId: string | null
}

export interface FeedProduct {
  id: string
  brand: string | null
  slug: string | null
  title: string
  description: string | null
  text: string | null
  photo: string | null
  photos: unknown
  price: number
  priceOld: number | null
  quantity: number | null
  sku: string | null
  isPartner: boolean
  barcode?: string
  isDraft: boolean
  weight: number | null
  length: number | null
  width: number | null
  height: number | null
  categories: { categoryId: string }[]
}

/** XML 1.0 permits tabs/newlines but forbids other C0 controls and lone surrogates. */
export function escapeFeedXml(value: string): string {
  return Array.from(value).filter((char) => {
    const code = char.codePointAt(0)!
    return code === 9 || code === 10 || code === 13 ||
      (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || code >= 0x10000
  }).join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function element(name: string, value: string | number): string {
  return `<${name}>${escapeFeedXml(String(value))}</${name}>`
}

// Shipping weight includes packaging. Only publish the pack size stated on the card.
function packParams(title: string): string[] {
  const params: string[] = []
  const mass = title.match(/(?:^|\s)([1-9]\d*)\s*г(?=\s|$|[.,)])/iu)
  if (mass) params.push(`<param name="Вес нетто" unit="г">${mass[1]}</param>`)
  const count = title.match(/(?:^|\s)([1-9]\d*)\s+(капсул|пастилок|таблеток)(?=\s|$|[.,)])/iu)
  if (count) {
    params.push(`<param name="Количество в упаковке" unit="шт">${count[1]}</param>`)
    const form = { капсул: 'Капсулы', пастилок: 'Пастилки', таблеток: 'Таблетки' }[count[2].toLowerCase()]
    params.push(`<param name="Форма выпуска">${form}</param>`)
  } else if (/(?:^|\s)порошок\s/iu.test(title)) {
    params.push('<param name="Форма выпуска">Порошок</param>')
  }
  return params
}

/** Category IDs must be positive integers <=18 digits; hashing keeps them stable across exports. */
function categoryNumber(id: string): string {
  return String(BigInt(`0x${createHash('sha256').update(id).digest('hex').slice(0, 14)}`) + BigInt(1))
}

function publicImageUrl(raw: string, baseUrl: string): string | null {
  try {
    const url = new URL(raw, baseUrl)
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

export function buildYandexFeed(input: {
  brandId: BrandId
  company: string
  categories: FeedCategory[]
  products: FeedProduct[]
  checkoutEnabledForProduct?: (product: FeedProduct) => boolean
  now?: Date
}): { xml: string; offerCount: number; skippedCount: number; checkoutEligibleCount: number } {
  if (!input.company.trim()) throw new Error('Feed company is required')
  const baseUrl = getBrandSiteUrl(input.brandId).replace(/\/+$/, '')
  const config = getBrandSiteConfig(input.brandId)
  const categories = input.categories.filter(c => c.isPublished && c.brand === input.brandId && c.title.trim())
  const categoryById = new Map(categories.map(c => [c.id, c]))
  const categoryXml = categories.map(c => {
    const parent = c.parentId && c.parentId !== c.id && categoryById.has(c.parentId)
      ? ` parentId="${categoryNumber(c.parentId)}"` : ''
    return `<category id="${categoryNumber(c.id)}"${parent}>${escapeFeedXml(c.title)}</category>`
  }).join('\n')

  const offers: string[] = []
  let checkoutEligibleCount = 0
  for (const product of input.products) {
    if (product.isDraft || !productBelongsToBrandScope(product.brand, input.brandId) ||
      !product.slug?.trim() || !product.title.trim() || !Number.isFinite(product.price) || product.price <= 0 ||
      (product.quantity != null && product.quantity <= 0)) continue
    const categoryId = product.categories.find(c => categoryById.has(c.categoryId))?.categoryId
    const description = sanitizeProductText(product.description || product.text || '').slice(0, 3000)
    const pictures = [...new Set(parseProductGalleryPhotos(product.photos, product.photo)
      .map(p => publicImageUrl(p.url, baseUrl)).filter((url): url is string => !!url))].slice(0, 10)
    if (!categoryId || !description || pictures.length === 0) continue

    const price = Math.round(product.price * 100) / 100
    if (price <= 0) continue
    if (isYcpProductEligible(product)) checkoutEligibleCount++
    const fields = [
      element('name', product.title),
      element('url', `${baseUrl}/product/${encodeURIComponent(product.slug)}`),
      element('price', price),
    ]
    // Yandex accepts integer oldprice and discounts between 5% and 75%.
    if (product.priceOld && Number.isInteger(product.priceOld) &&
      price <= product.priceOld * 0.95 && price >= product.priceOld * 0.25) {
      fields.push(element('oldprice', product.priceOld))
    }
    fields.push(element('currencyId', 'RUR'), element('categoryId', categoryNumber(categoryId)),
      ...pictures.map(url => element('picture', url)), element('description', description))
    if (input.brandId === 'inner' && product.brand === 'inner' && !product.isPartner) {
      fields.push(element('vendor', config.title))
    }
    if (product.sku?.trim()) fields.push(element('vendorCode', product.sku))
    if (input.brandId === 'inner') {
      if (product.barcode) fields.push(element('barcode', product.barcode))
      fields.push(...packParams(product.title))
    }
    fields.push(`<param name="is_checkout_enabled">${input.checkoutEnabledForProduct?.(product) === true}</param>`)
    if (product.weight != null && product.weight > 0) fields.push(element('weight', product.weight / 1000))
    const dimensions = [product.length, product.width, product.height]
    if (dimensions.every((n): n is number => n != null && Number.isFinite(n) && n > 0)) {
      fields.push(element('dimensions', (dimensions as number[]).map(n => n / 10).join('/')))
    }
    offers.push(`<offer id="${escapeFeedXml(product.id)}" available="true">\n${fields.join('\n')}\n</offer>`)
  }

  return {
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<yml_catalog date="${(input.now ?? new Date()).toISOString()}">\n<shop>\n${[
      element('name', config.title), element('company', input.company.trim()), element('url', baseUrl),
      '<currencies><currency id="RUR" rate="1"/></currencies>',
      `<categories>\n${categoryXml}\n</categories>`, `<offers>\n${offers.join('\n')}\n</offers>`,
    ].join('\n')}\n</shop>\n</yml_catalog>\n`,
    offerCount: offers.length,
    skippedCount: input.products.length - offers.length,
    checkoutEligibleCount,
  }
}
