import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CatalogControls } from './catalog-controls'

const push = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/catalog',
  useSearchParams: () => new URLSearchParams('page=2&promo=1&minPrice=100&sort=price_asc'),
}))

const props = {
  initialQuery: '', minPrice: 100, promoOnly: true, sort: 'price_asc' as const, view: 'grid' as const,
  brandOptions: ['inner'], selectedBrands: [],
}

describe('CatalogControls', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock.mockResolvedValue({
      json: async () => [{ id: '1', title: 'Куриный бульон', slug: 'broth', price: 1400, available: false }],
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('uses the typed query and active filters for suggestions, Enter and sort', async () => {
    const user = userEvent.setup()
    render(<CatalogControls {...props} />)
    expect(screen.queryByText('inner')).toBeNull()
    const input = screen.getByLabelText('Поиск по названию или артикулу')
    await user.type(input, 'бульон')
    const suggestion = (await screen.findByText('Куриный бульон')).closest('a')
    expect(suggestion).toHaveTextContent('Нет в наличии')
    const query = new URL(fetchMock.mock.calls[0][0], 'https://innerhealth.ru').searchParams
    expect(Object.fromEntries(query)).toMatchObject({ q: 'бульон', minPrice: '100', promo: '1', sort: 'price_asc' })
    const sorter = screen.getByDisplayValue('Цена: по возрастанию')
    await user.click(sorter)
    expect(screen.queryByText('Куриный бульон')).toBeNull()
    await user.selectOptions(sorter, 'price_desc')
    const selected = new URL(push.mock.calls.at(-1)[0], 'https://innerhealth.ru').searchParams
    expect(Object.fromEntries(selected)).toEqual({ q: 'бульон', minPrice: '100', promo: '1', sort: 'price_desc' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(push).toHaveBeenLastCalledWith('/catalog?promo=1&minPrice=100&sort=price_asc&q=' + encodeURIComponent('бульон'))
  })

  it('keeps the suggestion popup closed on page load and clears drafts on reset', async () => {
    const user = userEvent.setup()
    render(<CatalogControls {...props} initialQuery="протеин" isSprintTheme brandOptions={['sprint-power']} />)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByText('sprint-power')).toBeNull()
    await user.click(screen.getByText('Сбросить фильтры'))
    expect(screen.getByLabelText('Поиск по названию или артикулу')).toHaveValue('')
    expect(screen.getByPlaceholderText('0')).toHaveValue(null)
    expect(push).toHaveBeenCalledWith('/catalog?sort=newest&view=grid')
  })

  it('does not move results by collapsing the filters on pointerdown', () => {
    render(<><CatalogControls {...props} initialQuery="бульон" /><a href="/catalog">Показать все товары</a></>)
    const link = screen.getByText('Показать все товары')
    fireEvent.pointerDown(link)
    fireEvent.mouseDown(link)
    expect(screen.getByText('Поиск и фильтры')).toHaveAttribute('aria-expanded', 'true')
  })
})
