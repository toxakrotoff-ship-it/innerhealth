import type { BrandId } from '@/lib/brand/brand'

export function productAnchor(brandId: BrandId, productId: string) {
  return brandId === 'inner' ? `product-${productId}` : undefined
}

export function productAnchorUrl(url: string, anchor: string | undefined) {
  return anchor ? `${url}#${encodeURIComponent(anchor)}` : url
}
