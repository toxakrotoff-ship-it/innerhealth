/**
 * Timeweb CDN (ресурс Inner-CDN, origin = innerhealth.ru).
 * Build-time: `NEXT_PUBLIC_CDN_URL` встраивается в клиентский бандл. Пусто — CDN выключен, всё идёт с origin.
 */
export const CDN_URL = (process.env.NEXT_PUBLIC_CDN_URL ?? '').trim().replace(/\/+$/, '')

/** Static imports include assetPrefix. The optimizer must read the bundled file even if the CDN is down. */
export function localStaticImageSrc(src: string) {
  return CDN_URL && src.startsWith(`${CDN_URL}/_next/static/`) ? src.slice(CDN_URL.length) : src
}

/** Публичные изображения без оптимизатора Next. Внешние адреса и документы опта оставляем как есть. */
export function toCdnUrl(src: string): string
export function toCdnUrl(src: string | null | undefined): string | null | undefined
export function toCdnUrl(src: string | null | undefined): string | null | undefined {
  if (!CDN_URL || typeof src !== 'string') return src
  const path = src.split(/[?#]/, 1)[0]
  const publicImage =
    path === '/hero-portrait.png' ||
    ((path.startsWith('/images/') || path.startsWith('/wholesale/v37/')) &&
      /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(path))
  return publicImage || path.startsWith('/uploads/') ? `${CDN_URL}${src}` : src
}
