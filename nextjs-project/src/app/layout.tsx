import './globals.css'
import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import Script from 'next/script'
import { IconoirProvider } from 'iconoir-react'
import { Preloader } from '@/components/site/preloader'
import { getServerBrandContext } from '@/lib/brand/brand-server'
import { SOCIAL_IMAGE_PATH } from '@/lib/brand/site-branding'
import { headers } from 'next/headers'
import { unstable_noStore as noStore } from 'next/cache'
import { resolveBrandByHost } from '@/lib/brand/brand'
import { METRIKA_COUNTER_ID_BY_BRAND } from '@/lib/analytics/metrika-config'
import { CDN_URL } from '@/lib/cdn'
import { buildCdnFallbackScript } from '@/lib/cdn-fallback'

export const dynamic = 'force-dynamic'

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

const montserrat = localFont({
  src: [
    { path: './fonts/montserrat-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/montserrat-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './fonts/montserrat-latin-700-normal.woff2', weight: '700', style: 'normal' },
    { path: './fonts/montserrat-cyrillic-400-normal.woff2', weight: '400', style: 'normal' },
    { path: './fonts/montserrat-cyrillic-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './fonts/montserrat-cyrillic-700-normal.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-montserrat',
  display: 'swap',
})

const marckScript = localFont({
  src: [{ path: './fonts/MarckScript-Regular.ttf', weight: '400', style: 'normal' }],
  variable: '--font-marck-script',
  display: 'swap',
})

const unbounded = localFont({
  src: [
    { path: './fonts/unbounded-cyrillic-variable.woff2', weight: '200 900', style: 'normal' },
    { path: './fonts/unbounded-latin-variable.woff2', weight: '200 900', style: 'normal' },
  ],
  variable: '--font-unbounded',
  display: 'swap',
})

const yandexVerification = process.env.NEXT_PUBLIC_YANDEX_VERIFICATION?.trim()

function getBrandMetaCopy(brandId: 'inner' | 'sprint-power'): {
  defaultTitle: string
  description: string
} {
  if (brandId === 'sprint-power') {
    return {
      defaultTitle: 'Sprint Power — спортивное питание и нутриенты',
      description:
        'Интернет-магазин Sprint Power: спортивное питание, протеин, формулы для восстановления и активной формы. Доставка по России.',
    }
  }
  return {
    defaultTitle: 'Inner Health — нутриенты и здоровое питание',
    description:
      'Интернет-магазин Inner Health: нутриенты, коллаген, БАДы и продукты для здоровья. Доставка по России.',
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const { brandId, siteTitle, siteUrl } = await getServerBrandContext()
  const metaCopy = getBrandMetaCopy(brandId)
  const imagePath = SOCIAL_IMAGE_PATH[brandId]

  return {
    metadataBase: new URL(siteUrl),
    title: {
      default: metaCopy.defaultTitle,
      template: `%s | ${siteTitle}`,
    },
    description: metaCopy.description,
    applicationName: siteTitle,
    referrer: 'origin-when-cross-origin',
    formatDetection: {
      email: false,
      address: false,
      telephone: false,
    },
    openGraph: {
      type: 'website',
      locale: 'ru_RU',
      url: siteUrl,
      siteName: siteTitle,
      title: metaCopy.defaultTitle,
      description: metaCopy.description,
      images: [
        {
          url: imagePath,
          alt: siteTitle,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: metaCopy.defaultTitle,
      description: metaCopy.description,
      images: [imagePath],
    },
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        'max-video-preview': -1,
        'max-image-preview': 'large',
        'max-snippet': -1,
      },
    },
    category: 'health',
    ...(yandexVerification
      ? { verification: { yandex: yandexVerification } }
      : {}),
  }
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  noStore()
  const { brandId } = await getServerBrandContext()
  const headerStore = await headers()
  const isWholesale = headerStore.has('x-wholesale-page')
  const shouldShowPreloader = brandId !== 'sprint-power' && !isWholesale
  const host = headerStore.get('x-forwarded-host') || headerStore.get('host')
  const hostBrandId = resolveBrandByHost(host)
  const metrikaCounterId =
    hostBrandId === 'inner' || hostBrandId === 'sprint-power'
      ? METRIKA_COUNTER_ID_BY_BRAND[hostBrandId]
      : null
  const shouldRenderMetrika = metrikaCounterId !== null && !headerStore.has('x-packing-page') && !isWholesale
  const metrikaBootstrapScript = `
(function(m,e,t,r,i,k,a){
    m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};
    m[i].l=1*new Date();
    for (var j = 0; j < document.scripts.length; j++) {if (document.scripts[j].src === r) { return; }}
    k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)
})(window, document,'script','https://mc.yandex.ru/metrika/tag.js', 'ym');

(function(){
    function clean(href) {
        if (!href) return '';
        var url = new URL(href);
        url.searchParams.delete('token');
        url.searchParams.delete('receipt');
        return url.href;
    }
    ym(${metrikaCounterId}, 'init', {
        ${hostBrandId === 'sprint-power' ? 'ssr:true,' : ''}
        webvisor:true, clickmap:true, ecommerce:"dataLayer", referrer: clean(document.referrer),
        url: clean(location.href), accurateTrackBounce:true, trackLinks:true
    });
})();
`.trim()

  const metrikaNoscript = `
<div>
  <img src="https://mc.yandex.ru/watch/${metrikaCounterId}" style="position:absolute; left:-9999px;" alt="" />
</div>
`.trim()

  const bodySurfaceClass =
    brandId === 'sprint-power'
      ? 'min-h-screen bg-slate-50 font-sans subpixel-antialiased text-slate-900'
      : 'min-h-screen bg-gray-50 font-sans subpixel-antialiased text-gray-900'

  return (
    <html
      lang="ru"
      data-brand={brandId}
      className={`scroll-smooth ${montserrat.variable} ${marckScript.variable} ${unbounded.variable}`}
      suppressHydrationWarning
    >
      <head>
        {CDN_URL ? (
          // Фолбэк на origin, если домен CDN у пользователя недоступен — должен идти первым в <head>.
          <script dangerouslySetInnerHTML={{ __html: buildCdnFallbackScript(CDN_URL) }} />
        ) : null}
        <meta
          name="zen-verification"
          content={
            brandId === 'sprint-power'
              ? 'OQhqwb8WpxDKzwCW7Wwnh4fUixaghZfcMxErhaub25SaNvAZfBxJlRk5x6aSdFvF'
              : 'Wq9LXesiI9JS3B83DA4a5ts4ViukniyUjIacw19bfSuZdwqwLmlkwAgtNq401mtZ'
          }
        />
        {hostBrandId === 'inner' ? (
          <>
            <meta name="yandex-verification" content="870f8651339fd2ca" />
            <meta name="yandex-verification" content="8503a58f02cef460" />
          </>
        ) : null}
        <style
          dangerouslySetInnerHTML={{
            __html:
              'html.preloader-skip .preloader-overlay,html[data-preloader-skip="1"] .preloader-overlay{display:none!important}',
          }}
        />
        {shouldRenderMetrika ? (
          <Script
            id={`yandex-metrika-${hostBrandId}`}
            strategy="beforeInteractive"
            dangerouslySetInnerHTML={{ __html: metrikaBootstrapScript }}
          />
        ) : null}
      </head>
      <body className={bodySurfaceClass}>
        {shouldRenderMetrika ? (
          <noscript suppressHydrationWarning dangerouslySetInnerHTML={{ __html: metrikaNoscript }} />
        ) : null}
        <IconoirProvider
          iconProps={{
            color: 'currentColor',
            strokeWidth: 1.7,
            width: '1.25em',
            height: '1.25em',
          }}
        >
          {shouldShowPreloader ? <Preloader /> : null}
          {children}
        </IconoirProvider>
      </body>
    </html>
  )
}
