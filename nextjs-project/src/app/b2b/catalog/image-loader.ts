import type { ImageLoaderProps } from 'next/image'

// Keep the catalog's images on the storefront even when Next's global image path uses a CDN.
export function wholesaleImageLoader({ src, width, quality = 75 }: ImageLoaderProps) {
  return `/_next/image?url=${encodeURIComponent(src)}&w=${width}&q=${quality}`
}
