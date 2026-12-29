import { describe, expect, it } from 'vitest'
import { searchCatalog } from './catalog-search'

function product(id: string, title: string, quantity: number | null = 5, sku = id, seoTitle = '', slug = '') {
  return { id, title, sku, slug, seoTitle, quantity, isPreorderEnabled: false }
}

const rows = [
  product('sticks', 'Костный куриный бульон, пептиды, 30 порционных стиков', 0),
  product('small', 'Бульон говяжий натуральный концентрированный сухой, 105 г', 4, 'БульонГов105г'),
  product('large', 'Бульон говяжий натуральный концентрированный сухой, 210 г'),
  product('chicken', 'Бульон куриный натуральный концентрированный сухой, 210 г'),
  product('lion', 'Ежовик гребенчатый — Порошок 100 г', 0),
  product('caps', 'Ежовик гребенчатый - 90 капсул'),
  product('cordy', 'Кордицепс военный - 90 капсул'),
  product('fox', 'Лисичка жёлтая - 90 капсул'),
  product('coffee', 'Пептиды коллагена Мультикомплекс, 90г (Капучино)', null),
  product('type2', 'Гидролизованный коллаген II типа с витамином C, 120 таблеток', 0, 'Кл120',
    'Куриный коллаген II типа с витамином C', 'peptidy-kollagena-ii-tipa'),
]

describe('catalog search', () => {
  it.each([
    ['говяжий бульон', ['small', 'large']],
    ['бульон говяжий', ['small', 'large']],
    ['бульон из говядины', ['small', 'large']],
    ['сухого говяжьего бульона', ['small', 'large']],
    ['концентрированный бульон', ['small', 'large', 'chicken']],
    ['сухой бульон', ['small', 'large', 'chicken']],
    ['куриный бульон', ['chicken', 'sticks']],
    ['пептидный костный бульон', ['sticks']],
    ['ежовик в капсулах', ['caps']],
    ['ежовик порошок', ['lion']],
    ['жЕлтая – лисичка', ['fox']],
    ['кордицепс военный', ['cordy']],
    ['пептиды куриного коллагена', ['type2']],
    ['коллаген 2 типа', ['type2']],
    ['коллаген капучино', ['coffee']],
    ['collagen', ['coffee', 'type2']],
    ['колаген', ['coffee', 'type2']],
    ['бульон 210г', ['large', 'chicken']],
    ['БульонГов105г', ['small']],
    ['бульон 10г', []],
    ['ежовик лимонный', []],
    ['ёжовик–капсулы', ['caps']],
    ['--- % _', []],
  ] as const)('matches all terms for %s', (q, expected) => {
    expect(searchCatalog(rows, q).map(r => r.id)).toEqual(expected)
  })

  it('orders stock before preorder and sold out unless the buyer chose a sort', () => {
    const items = [product('out', 'Бульон', 0), { ...product('later', 'Бульон', 0), isPreorderEnabled: true },
      product('ready', 'Бульон куриный', null)]
    expect(searchCatalog(items, 'бульон').map(r => r.id)).toEqual(['ready', 'later', 'out'])
    expect(searchCatalog(items, 'бульон', true)).toEqual(items)
  })
})
