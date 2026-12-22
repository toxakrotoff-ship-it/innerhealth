import { groups } from '@/lib/wholesale/model'
import type { WholesaleProduct } from '@/lib/wholesale/catalog'
export const assets = '/wholesale/v37'
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/([0-9])([а-яa-z])/g, '$1 $2')
    .match(/[а-яa-z0-9]+/g) || []

function nearWord(t: string, w: string) {
  if (t.length < 5 || !/^([а-я]+|[a-z]+)$/.test(t) || Math.abs(t.length - w.length) > 1) return false
  let i = 0
  while (i < t.length && t[i] === w[i]) i++
  if (t.length !== w.length)
    return t.length > w.length ? t.slice(i + 1) === w.slice(i) : t.slice(i) === w.slice(i + 1)
  return (
    t.slice(i + 1) === w.slice(i + 1) ||
    (t[i] === w[i + 1] && t[i + 1] === w[i] && t.slice(i + 2) === w.slice(i + 2))
  )
}

export function searchProducts(products: WholesaleProduct[], query: string) {
  let matches = products
  for (const token of words(query)) {
    const indexed = matches.map((product) => ({
      product,
      tokens: words(
        [
          groups[product.group],
          product.title,
          product.aliases,
          product.heading,
          product.option,
          product.group === 2 ? 'гриб грибы' : '',
          product.option === 'Капсулы' ? 'капсулах' : '',
        ].join(' '),
      ),
    }))
    const exact = indexed.filter((item) =>
      item.tokens.some((word) => (/^\d+$/.test(token) ? word === token : word.includes(token))),
    )
    matches = (
      exact.length ? exact : indexed.filter((item) => item.tokens.some((word) => nearWord(token, word)))
    ).map((item) => item.product)
  }
  return matches
}
