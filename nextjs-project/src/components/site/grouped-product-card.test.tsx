/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { groupProductsForListing } from '@/lib/product-grouping'
import { GroupedProductCard } from './grouped-product-card'
import type { ProductListingGroup } from '@/lib/product-grouping'

vi.mock('next/image', () => ({
  default: ({ alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) => <img alt={alt} {...props} />,
}))

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}))

vi.mock('@/components/site/add-to-cart-button', () => ({
  AddToCartButton: ({ disabled, className, productId }: { disabled?: boolean; className?: string; productId: string }) => (
    <button type="button" className={className} disabled={disabled} data-product={productId}>
      {disabled ? 'Товар закончился' : 'В корзину'}
    </button>
  ),
}))

vi.mock('@/components/site/wishlist-toggle-button', () => ({
  WishlistToggleButton: () => <button type="button">Wishlist</button>,
}))

vi.mock('@/components/site/product-quick-view', () => ({
  ProductQuickView: () => <button type="button">Quick view</button>,
}))

vi.mock('@/components/ui/scroll-reveal', () => ({
  ScrollReveal: ({ as: Component = 'div', children, ...props }: { as?: keyof React.JSX.IntrinsicElements; children: React.ReactNode }) => (
    <Component {...props}>{children}</Component>
  ),
}))

function buildGroup(overrides?: Partial<ProductListingGroup>): ProductListingGroup {
  return {
    kind: 'group',
    parentUid: 'parent-1',
    baseTitle: 'Пептиды коллагена',
    optionKind: 'flavor',
    defaultVariantId: 'v-1',
    flavorOptions: [
      { id: 'v-1', label: 'Капучино', isAvailable: true },
      { id: 'v-2', label: 'Lemon&Lime', isAvailable: true },
    ],
    variants: [
      {
        id: 'v-1',
        parentUid: 'parent-1',
        title: 'Пептиды коллагена (Капучино)',
        brand: 'inner',
        sku: 'SKU-1',
        price: 1600,
        priceOld: null,
        quantity: 5,
        photo: null,
        slug: 'peptidy-kollagena-kapuchino',
        isPromoEligible: true,
        discountPrice: null,
      },
      {
        id: 'v-2',
        parentUid: 'parent-1',
        title: 'Пептиды коллагена (Lemon&Lime)',
        brand: 'inner',
        sku: 'SKU-2',
        price: 1600,
        priceOld: null,
        quantity: 5,
        photo: null,
        slug: 'peptidy-kollagena-lemonlime',
        isPromoEligible: true,
        discountPrice: null,
      },
    ],
    ...overrides,
  }
}

describe('GroupedProductCard', () => {
  it('renders both sizes in the initial HTML and keeps the cart and details in sync', () => {
    const [group] = groupProductsForListing([105, 210].map((weight) => ({
      ...buildGroup().variants[0]!,
      id: String(weight),
      slug: `broth-${weight}`,
      title: `Бульон говяжий, ${weight} г`,
      price: weight === 105 ? 1400 : 2600,
    })))
    if (group?.kind !== 'group') throw new Error('Expected grouped sizes')
    const card = <GroupedProductCard group={group} />
    const html = new DOMParser().parseFromString(renderToStaticMarkup(card), 'text/html')
    for (const weight of [105, 210]) {
      expect(html.querySelector(`a[href="/product/broth-${weight}"][aria-label]`)?.textContent).toBe(`${weight} г`)
    }

    render(card)
    const large = screen.getByText('210 г')
    expect(large).toHaveAttribute('aria-label', 'Бульон говяжий, 210 г')
    expect(fireEvent.click(large)).toBe(false)
    expect(large).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('Подробнее')).toHaveAttribute('href', '/product/broth-210')
    expect(screen.getByText('В корзину')).toHaveAttribute('data-product', '210')
    expect(screen.getByText('2 600 ₽')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByText('105 г'), { key: ' ' })
    expect(screen.getByText('В корзину')).toHaveAttribute('data-product', '105')
  })

  it('allows opening a variant without a slug in a separate tab without switching the cart', () => {
    const group = buildGroup()
    group.variants[1]!.slug = null
    render(<GroupedProductCard group={group} />)
    const link = screen.getByText('Lemon&Lime')
    expect(link).toHaveAttribute('href', '/product/id/v-2')
    const onClick = vi.fn((event: MouseEvent) => {
      expect(event.defaultPrevented).toBe(false)
      event.preventDefault()
    })
    document.addEventListener('click', onClick, { once: true })
    fireEvent.click(link, { metaKey: true })
    expect(onClick).toHaveBeenCalledOnce()
    expect(screen.getByText('В корзину')).toHaveAttribute('data-product', 'v-1')
  })

  it('makes the whole card a click target to the active variant, in addition to the "Подробнее" link', () => {
    const { container } = render(<GroupedProductCard group={buildGroup()} />)

    const links = container.querySelectorAll('a[href="/product/peptidy-kollagena-kapuchino"]')
    expect(links).toHaveLength(4)

    const detailsLink = screen.getByText('Подробнее').closest('a')
    const photoLink = container.querySelector('[data-product-photo-link]')
    expect(photoLink).toHaveAttribute('href', '/product/peptidy-kollagena-kapuchino')
    expect(photoLink?.className).toContain('z-[15]')

    const stretchedLink = Array.from(links).find(
      (link) => link !== detailsLink && link !== photoLink && link.hasAttribute('aria-hidden')
    )
    expect(stretchedLink).toHaveAttribute('aria-hidden')
    expect(stretchedLink).toHaveAttribute('tabIndex', '-1')
    expect(stretchedLink?.className).toContain('absolute')
    expect(stretchedLink?.className).toContain('inset-0')
  })

  it('omits the whole-card click target when showDetailsButton is false', () => {
    const { container } = render(<GroupedProductCard group={buildGroup()} showDetailsButton={false} />)

    expect(container.querySelectorAll('a')).toHaveLength(0)
    fireEvent.click(screen.getByText('Lemon&Lime'))
    expect(screen.getByText('В корзину')).toHaveAttribute('data-product', 'v-2')
  })
})
