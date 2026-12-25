import { describe, expect, it } from 'vitest'
import { load } from 'cheerio'
import { buildYandexFeed, escapeFeedXml, type FeedProduct, type FeedCategory } from './yandex-feed'

const category: FeedCategory = { id: 'category-cuid', title: 'Коллаген', brand: 'inner', isPublished: true, parentId: null }
const product: FeedProduct = {
  id: 'product-cuid', brand: null, slug: 'collagen', title: 'Коллаген & витамин C',
  description: '<p>Состав &amp; свойства</p>', text: null,
  photo: '/uploads/collagen.jpg', photos: null, price: 900, priceOld: 1000,
  quantity: 5, sku: 'COL-1', isDraft: false, isPartner: false, weight: 300, length: 200, width: 100, height: 50,
  categories: [{ categoryId: category.id }],
}
const now = new Date('2026-12-02T09:00:00Z')
function feed(products: FeedProduct[] = [product], categories: FeedCategory[] = [category]) {
  return buildYandexFeed({ brandId: 'inner', company: 'ИП Пример', products, categories, now })
}

describe('Yandex YML feed', () => {
  it('produces parseable XML, stable offer IDs, numeric category IDs and absolute public URLs', () => {
    const result = feed()
    const $ = load(result.xml, { xml: true })
    expect(result.offerCount).toBe(1)
    expect($('yml_catalog').attr('date')).toBe(now.toISOString())
    expect($('offer').attr('id')).toBe(product.id)
    expect($('offer').attr('available')).toBe('true')
    expect($('offer name').text()).toBe(product.title)
    expect($('description').text()).toBe('Состав & свойства')
    expect($('offer url').text()).toBe('https://innerhealth.ru/product/collagen')
    expect($('picture').text()).toBe('https://innerhealth.ru/uploads/collagen.jpg')
    expect($('category').attr('id')).toMatch(/^[1-9]\d{0,17}$/)
    expect($('categoryId').text()).toBe($('category').attr('id'))
    expect($('weight').text()).toBe('0.3')
    expect($('dimensions').text()).toBe('20/10/5')
    expect($('param[name="is_checkout_enabled"]').text()).toBe('false')
    expect($('oldprice').text()).toBe('1000')
  })

  it('pairs the brand with the SKU only for own goods and distinguishes packs from shipping weight', () => {
    const $ = load(feed([
      { ...product, brand: 'inner', title: 'Кордицепс - Порошок 100 г' },
      { ...product, id: 'partner', brand: 'inner', isPartner: true, title: 'Биойодин 150, 90 пастилок' },
      { ...product, id: 'legacy', title: 'Коллаген 90г (Ultra Pure)' },
    ]).xml, { xml: true })
    expect($('vendor').length).toBe(1)
    expect($('offer[id="product-cuid"] vendor').text()).toBe('Inner Health')
    expect($('vendorCode').first().text()).toBe('COL-1')
    expect($('param[name="Вес нетто"]').map((_, el) => $(el).text()).get()).toEqual(['100', '90'])
    expect($('param[name="Форма выпуска"]').map((_, el) => $(el).text()).get()).toEqual(['Порошок', 'Пастилки'])
    expect($('param[name="Количество в упаковке"]').text()).toBe('90')
  })

  it('excludes drafts, the other storefront, zero stock, and incomplete offers', () => {
    const variants: Partial<FeedProduct>[] = [
      { isDraft: true }, { brand: 'sprint-power' }, { quantity: 0 }, { quantity: -1 },
      { slug: null }, { title: '' }, { price: 0 }, { price: NaN }, { price: Infinity },
      { description: null }, { photo: null }, { categories: [] },
    ]
    const result = feed(variants.map((variant, i) => ({ ...product, id: `invalid-${i}`, ...variant })))
    expect(result.offerCount).toBe(0)
    expect(result.skippedCount).toBe(variants.length)
  })

  it('matches the storefront convention for unlimited stock and uses the public price', () => {
    const $ = load(feed([{ ...product, quantity: null, price: 900.55, priceOld: 900 }]).xml, { xml: true })
    expect($('offer').length).toBe(1)
    expect($('price').text()).toBe('900.55')
    expect($('oldprice').length).toBe(0)
  })

  it('enables checkout only for individually eligible products', () => {
    const result = buildYandexFeed({
      brandId: 'inner', company: 'ИП Пример', categories: [category],
      products: [product, { ...product, id: 'unlimited', quantity: null }],
      checkoutEnabledForProduct: p => p.quantity != null && p.quantity > 0,
    })
    const $ = load(result.xml, { xml: true })
    expect($('offer[id="product-cuid"] param').text()).toBe('true')
    expect($('offer[id="unlimited"] param').text()).toBe('false')
  })

  it('keeps categories stable when ordering changes and omits unpublished or foreign parents', () => {
    const other = { ...category, id: 'second', title: 'Протеин' }
    const first = load(feed([product], [category, other]).xml, { xml: true })
    const second = load(feed([product], [other, category]).xml, { xml: true })
    expect(first('categoryId').text()).toBe(second('categoryId').text())
    expect(feed([product], [{ ...category, isPublished: false }]).offerCount).toBe(0)
    expect(feed([product], [{ ...category, brand: 'sprint-power' }]).offerCount).toBe(0)
    const orphan = load(feed([product], [{ ...category, parentId: 'hidden' }]).xml, { xml: true })
    expect(orphan('category').attr('parentId')).toBeUndefined()
  })

  it('isolates Sprint Power links and offers', () => {
    const sprint = buildYandexFeed({
      brandId: 'sprint-power', company: 'ИП Пример', now,
      categories: [{ ...category, brand: 'sprint-power' }],
      products: [product, { ...product, id: 'sprint-cuid', brand: 'sprint-power' }],
    })
    const $ = load(sprint.xml, { xml: true })
    expect(sprint.offerCount).toBe(1)
    expect($('offer').attr('id')).toBe('sprint-cuid')
    expect($('offer url').text()).toBe('https://sprintpower.ru/product/collagen')
    expect($('picture').text()).toBe('https://sprintpower.ru/uploads/collagen.jpg')
  })

  it('escapes entities and drops characters forbidden in XML 1.0', () => {
    expect(escapeFeedXml('A\u0000\u0001\ud800\ufffe & < > " \' 😀\n')).toBe('A &amp; &lt; &gt; &quot; &apos; 😀\n')
    expect(() => buildYandexFeed({ brandId: 'inner', company: '', products: [], categories: [] })).toThrow()
  })
})
