'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { AddToCartButton } from '@/components/site/add-to-cart-button'
import { getProductImagePostprocessClasses } from '@/components/site/product-image-postprocess'
import { ProductDiscountBadge } from '@/components/site/product-discount-badge'
import { ProductPartnerBadge } from '@/components/site/product-partner-badge'
import { WishlistToggleButton } from '@/components/site/wishlist-toggle-button'
import { ScrollReveal } from '@/components/ui/scroll-reveal'
import { cn } from '@/lib/utils'
import { getPhotoTransformByUrl } from '@/lib/product-photo-transform'
import type { ProductListingGroup } from '@/lib/product-grouping'

interface GroupedProductCardProps {
  group: ProductListingGroup
  priority?: boolean
  showSku?: boolean
  /** Hide the "Подробнее" button (e.g., Sprint category single-product landing). */
  showDetailsButton?: boolean
}

function variantHref(variant: ProductListingGroup['variants'][number]) {
  return variant.slug ? `/product/${variant.slug}` : `/product/id/${variant.id}`
}

export function GroupedProductCard({
  group,
  priority = false,
  showSku = false,
  showDetailsButton = true,
}: GroupedProductCardProps) {
  const [selectedId, setSelectedId] = useState<string>(group.defaultVariantId)

  const activeVariant = useMemo(
    () => group.variants.find((variant) => variant.id === selectedId) ?? group.variants[0]!,
    [group.variants, selectedId]
  )
  const isUnavailable =
    activeVariant.quantity != null && activeVariant.quantity <= 0 && !activeVariant.isPreorderEnabled
  const detailHref = variantHref(activeVariant)
  const isSprintTheme = activeVariant.brand === 'sprint-power'
  const activePhotoSrc = activeVariant.photo
    ? activeVariant.photo.startsWith('http://') || activeVariant.photo.startsWith('https://')
      ? activeVariant.photo
      : activeVariant.photo.startsWith('/')
        ? activeVariant.photo
        : `/${activeVariant.photo.replace(/^\//, '')}`
    : null
  const activePhotoTransform = getPhotoTransformByUrl(activeVariant.photos, activePhotoSrc)
  const hasDiscountBadge =
    activeVariant.priceOld != null && activeVariant.priceOld > activeVariant.price
  const activePhotoFitClass = activePhotoTransform
    ? activePhotoTransform.fitMode === 'cover'
      ? 'object-cover'
      : 'object-contain object-center'
    : getProductImagePostprocessClasses({ surface: 'catalog-card' })

  const mobilePhotoFitClass = cn('max-sm:object-cover max-sm:object-center')

  return (
    <ScrollReveal as="div" variant="fade-up" className="h-full w-full min-w-0">
      <article
        className={cn(
          'relative flex h-full w-full flex-col overflow-hidden rounded-2xl border max-sm:flex-row',
          isSprintTheme ? 'border-slate-700/80 bg-slate-900 text-slate-100' : 'border-gray-200 bg-white'
        )}
      >
        <div
          className={cn(
            'relative aspect-3/4 overflow-hidden max-sm:aspect-square',
            'max-sm:w-[40%] max-sm:shrink-0 max-[360px]:w-[36%]',
            isSprintTheme ? 'bg-slate-800 max-sm:bg-slate-900' : 'bg-highlight-blue max-sm:bg-white'
          )}
        >
          {showDetailsButton ? (
            <Link
              href={detailHref}
              aria-hidden
              tabIndex={-1}
              data-product-photo-link
              className="absolute inset-0 z-[15]"
            />
          ) : null}
          <ProductDiscountBadge
            price={activeVariant.price}
            priceOld={activeVariant.priceOld}
            className="absolute right-2 top-2 z-30"
          />
          <ProductPartnerBadge isPartner={activeVariant.isPartner} className="absolute left-2 top-2 z-30" />
          <div className={cn('absolute right-2 z-20 flex items-center gap-2', hasDiscountBadge ? 'top-14' : 'top-2')}>
            <WishlistToggleButton productId={activeVariant.id} iconOnly />
          </div>
          {activePhotoSrc ? (
            <Image
              src={activePhotoSrc}
              alt={group.baseTitle}
              fill
              className={cn('z-10', activePhotoFitClass, mobilePhotoFitClass)}
              style={
                activePhotoTransform
                  ? {
                      objectPosition: '50% 50%',
                      transform: `translate(${activePhotoTransform.x}%, ${activePhotoTransform.y}%) scale(${activePhotoTransform.zoom})`,
                    }
                  : undefined
              }
              sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
              priority={priority}
              unoptimized={activeVariant.photo.startsWith('http://') || activeVariant.photo.startsWith('https://')}
            />
          ) : (
            <div className="relative z-10 flex h-full w-full items-center justify-center">
              <span className="text-action-blue/40 text-4xl font-light">?</span>
            </div>
          )}
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-3 py-2 max-sm:gap-2 max-sm:py-3 2xl:px-3.5 2xl:py-2.5 3xl:px-4 3xl:py-3">
          <div className="min-h-0 min-w-0">
            <h3
              className={cn(
                'min-w-0 max-w-full line-clamp-2 break-words [overflow-wrap:anywhere] hyphens-auto text-sm font-medium transition-colors 2xl:text-[0.95rem] 3xl:text-base',
                isSprintTheme ? 'text-slate-100' : 'text-text'
              )}
            >
              {group.baseTitle}
            </h3>
          </div>

          {showSku && activeVariant.sku?.trim() && (
            <p
              className={cn(
                'desktop-microtext-scale -mt-1 min-w-0 max-w-full line-clamp-1 overflow-hidden text-ellipsis',
                isSprintTheme ? 'text-slate-400' : 'text-gray-500'
              )}
            >
              SKU: {activeVariant.sku.trim()}
            </p>
          )}

          <div className="relative z-10 mt-2 flex flex-wrap gap-1.5 md:gap-2">
            {group.flavorOptions.map((option, index) => {
              const isSelected = option.id === activeVariant.id
              const label = option.label ?? `${group.optionKind === 'size' ? 'Фасовка' : 'Вкус'} ${index + 1}`
              const className = cn(
                'rounded-full border px-2 py-0.5 text-[11px] transition-colors max-sm:px-1.5 md:px-3 md:py-1 md:text-sm 2xl:px-3.5 2xl:py-1.5 2xl:text-[0.95rem]',
                isSelected
                  ? isSprintTheme
                    ? 'border-[#7AA2FF] bg-[#7AA2FF] text-slate-950'
                    : 'border-action-blue bg-action-blue text-gray-900'
                  : isSprintTheme
                    ? 'border-slate-600 text-slate-200 hover:border-slate-400'
                    : 'border-gray-300 text-gray-600 hover:border-gray-400'
              )
              const variant = group.variants.find((item) => item.id === option.id)
              if (showDetailsButton && !isSprintTheme && variant) {
                return (
                  <a
                    key={option.id}
                    href={variantHref(variant)}
                    className={className}
                    aria-label={`${group.baseTitle}, ${label}`}
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={(event) => {
                      // Keep modified clicks native so a variant can open in a separate tab.
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      setSelectedId(option.id)
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== ' ') return
                      event.preventDefault()
                      setSelectedId(option.id)
                    }}
                  >
                    {label}
                  </a>
                )
              }
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setSelectedId(option.id)}
                  className={className}
                  aria-label={`Выбрать вариант ${label}`}
                  aria-pressed={isSelected}
                >
                  {label}
                </button>
              )
            })}
          </div>

          <div className="relative z-10 mt-auto flex min-w-0 flex-col gap-1.5 pt-2.5 max-sm:pt-0 3xl:pt-3 3xl:gap-2">
            <div className="mb-1 flex shrink-0 items-baseline gap-2">
              <span className={cn('text-base font-semibold 2xl:text-lg 3xl:text-xl', isSprintTheme ? 'text-slate-100' : 'text-text')}>
                {activeVariant.price.toLocaleString('ru-RU')} ₽
              </span>
              {activeVariant.priceOld != null && activeVariant.priceOld > activeVariant.price && (
                <span className={cn('desktop-microtext-scale line-through', isSprintTheme ? 'text-slate-400' : 'text-gray-500')}>
                  {activeVariant.priceOld.toLocaleString('ru-RU')} ₽
                </span>
              )}
            </div>
            <AddToCartButton
              productId={activeVariant.id}
              title={activeVariant.title}
              price={activeVariant.price}
              photo={activeVariant.photo ?? null}
              slug={activeVariant.slug ?? null}
              hasPromoPrice={activeVariant.priceOld != null && activeVariant.priceOld > activeVariant.price}
              isPromoEligible={activeVariant.isPromoEligible}
              discountPrice={activeVariant.discountPrice}
              disabled={isUnavailable}
              size="sm"
              className={cn(
                'desktop-button-scale min-h-[40px] w-full sm:min-h-[36px] 2xl:min-h-[40px] 3xl:min-h-[44px]',
                isSprintTheme && 'bg-[#7AA2FF] text-slate-950 hover:bg-[#9AB8FF]'
              )}
            />
            {showDetailsButton ? (
              <Link
                href={detailHref}
                className={cn(
                  'desktop-button-scale inline-flex min-h-[40px] w-full shrink-0 items-center justify-center rounded-full border px-3 py-2 text-center text-sm leading-tight font-medium transition-colors sm:min-h-[36px] 2xl:min-h-[40px] 2xl:text-[0.95rem] 3xl:min-h-[44px] 3xl:text-base',
                  isSprintTheme
                    ? 'border-slate-600 bg-slate-800 text-slate-100 hover:border-[#7AA2FF] hover:bg-slate-700 hover:text-[#9AB8FF]'
                    : 'border-gray-300 bg-white text-text hover:border-action-blue hover:bg-gray-50 hover:text-action-blue'
                )}
              >
                Подробнее
              </Link>
            ) : null}
          </div>
        </div>
        {/* Stretched click target: makes the whole card open the product, not just the "Подробнее" button/flavor buttons above (z-10). */}
        {showDetailsButton ? (
          <Link
            href={detailHref}
            aria-hidden
            tabIndex={-1}
            className="absolute inset-0 z-0"
          />
        ) : null}
      </article>
    </ScrollReveal>
  )
}
