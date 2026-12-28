import type { MetadataRoute } from 'next'
import { getServerBrandContext } from '@/lib/brand/brand-server'

export const dynamic = 'force-dynamic'

export default async function robots(): Promise<MetadataRoute.Robots> {
  const adminPath = process.env.ADMIN_SECRET_PATH || 'admin'
  const { siteUrl } = await getServerBrandContext()

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          // ADMIN_SECRET_PATH по умолчанию равен 'admin' — раньше это давало
          // задвоенный `Disallow: /admin/` в выдаче.
          ...new Set([`/${adminPath}/`, '/admin/']),
          '/login/',
          '/api/',
          '/debug-table',
          '/debug-',
          '/test-',
          '/simple-test',
        ],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  }
}
