type SearchProduct = {
  title: string
  sku: string | null
  slug: string | null
  seoTitle?: string | null
  quantity: number | null
  isPreorderEnabled: boolean
}

export const CATALOG_QUERY_LIMIT = 120

function words(text: string) {
  return text.normalize('NFKC').toLowerCase().replace(/ё/g, 'е').match(/\p{L}+|\d+/gu) ?? []
}

// Only match whole short words and numbers (e.g. 10 must not match a 210 g pack).
function root(word: string) {
  if (word === 'collagen') return 'коллаген'
  if (word === 'peptidy') return 'пептид'
  if (word === 'ii') return '2'
  if (word === 'iii') return '3'
  if (word === 'i') return '1'
  if (word === 'гр') return 'г'
  if (/^говя(дин|ж)/.test(word)) return 'говяж'
  if (/^порош(ок|к)/.test(word)) return 'порош'
  if (/^пептидн/.test(word)) return 'пептид'
  if (word.length < 5) return word
  const base = word.replace(/(ого|его|ому|ему|ыми|ими|ая|яя|ое|ее|ый|ий|ой|ые|ие|ых|их|ую|юю|ом|ем|ов|ев|ам|ям|ах|ях|а|я|ы|и|у|ю|е|о)$/u, '')
  return base.length >= 3 ? base : word
}

// Allow a single typo in longer words without relaxing the other terms in a query.
function oneTypo(a: string, b: string) {
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1 || /\d/.test(a + b)) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return a.slice(i + Number(a.length >= b.length)) === b.slice(i + Number(b.length >= a.length))
}

function stockOrder(product: SearchProduct) {
  if (product.quantity == null || product.quantity > 0) return 0
  return product.isPreorderEnabled ? 1 : 2
}

/** Input has already been scoped by storefront, filters and explicit sort in the database. */
export function searchCatalog<T extends SearchProduct>(products: readonly T[], query: string, explicitSort = false): T[] {
  const tokens = words(query.trim().slice(0, CATALOG_QUERY_LIMIT))
  const terms = [...new Set(tokens.filter(t => !/^(в|во|и|с|со|для|на|из|купить)$/.test(t)))]
  if (!terms.length) return []
  const roots = terms.map(root)
  const compact = tokens.join('')
  const matches: { product: T; score: number }[] = []
  for (const product of products) {
    const sku = words(product.sku ?? '').join('')
    if (compact === sku) {
      matches.push({ product, score: 1000 })
      continue
    }
    const title = words(product.title)
    const fields = [...title, ...words(product.seoTitle ?? ''), ...words(product.sku ?? ''), ...words(product.slug ?? '')]
    const bases = fields.map(root)
    let score = 0
    for (const term of roots) {
      if (bases.includes(term)) score += 3
      else if (!/^\d+$/.test(term) && fields.some(word => term.length >= 3 ? word.includes(term) : word.startsWith(term))) score += 2
      else if (bases.some(word => oneTypo(term, word))) score += 1
      else {
        score = 0
        break
      }
    }
    if (score) matches.push({ product, score })
  }
  if (!explicitSort) {
    matches.sort((a, b) => stockOrder(a.product) - stockOrder(b.product) || b.score - a.score ||
      a.product.title.length - b.product.title.length)
  }
  return matches.map(match => match.product)
}
