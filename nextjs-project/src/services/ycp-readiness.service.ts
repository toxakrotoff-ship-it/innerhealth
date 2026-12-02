import 'server-only'
import { prisma } from '@/lib/prisma'
import { BRAND_IDS, resolveBrandByHost } from '@/lib/brand/brand'
import { getBrandSiteConfig, getBrandSiteUrl } from '@/lib/brand/site-branding'
import { getYcpConfigurationStatus } from '@/lib/ycp/config'
import { getYandexFeed } from '@/services/yandex-feed.service'

/** Local preflight only; cabinet verification and a real test order remain external steps. */
export async function getYcpReadiness() {
  let migrationsReady = false
  try {
    const [row] = await prisma.$queryRaw<Array<{ ready: boolean }>>`
      SELECT to_regclass('"YcpCheckout"') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
          AND table_name = 'OnecOutboxEvent' AND column_name = 'predecessorId')
        AND (SELECT count(*) = 3 FROM pg_enum JOIN pg_type ON pg_enum.enumtypid = pg_type.oid
          WHERE pg_type.typname = 'OnecEventType' AND enumlabel IN ('ORDER_PAID', 'ORDER_ADJUSTED', 'ORDER_CANCELLED'))
        AS ready
    `
    migrationsReady = row?.ready === true
  } catch { /* No database details or credentials in readiness output. */ }
  const storefronts = await Promise.all(BRAND_IDS.map(async brandId => {
    const config = getYcpConfigurationStatus(brandId)
    const configuredUrl = getBrandSiteUrl(brandId)
    let baseUrl = ''
    const issues = [...config.issues]
    if (!config.enabled) issues.push('YCP_CHECKOUT_DISABLED')
    try {
      const url = new URL(configuredUrl)
      baseUrl = url.origin
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') issues.push('HTTPS_SITE_URL')
      const otherBrand = brandId === 'inner' ? 'sprint-power' : 'inner'
      if (resolveBrandByHost(url.host) !== brandId || new URL(getBrandSiteUrl(otherBrand)).host === url.host) issues.push('STOREFRONT_DOMAIN')
    } catch { issues.push('HTTPS_SITE_URL') }
    if (!migrationsReady) issues.push('DATABASE_MIGRATIONS')
    let offerCount = 0, checkoutEligibleCount = 0
    try {
      const feed = await getYandexFeed(brandId)
      offerCount = feed.offerCount
      checkoutEligibleCount = feed.checkoutEligibleCount
      if (!offerCount) issues.push('FEED_HAS_NO_OFFERS')
      if (!checkoutEligibleCount) issues.push('FEED_HAS_NO_CHECKOUT_ELIGIBLE_OFFERS')
    } catch { issues.push('FEED_UNAVAILABLE') }
    return {
      brandId, title: getBrandSiteConfig(brandId).title, enabled: config.enabled,
      readyForCabinetTest: issues.length === 0, issues, offerCount, checkoutEligibleCount,
      feedUrl: `${baseUrl}/yandex-market.xml`, apiUrl: baseUrl,
    }
  }))
  return { migrationsReady, readyForCabinetTest: storefronts.every(s => s.readyForCabinetTest), storefronts }
}
