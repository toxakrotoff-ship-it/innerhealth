import type { Metadata } from 'next'
import type { BrandId } from '@/lib/brand/brand'
import { SOCIAL_IMAGE_PATH, type BrandSiteConfig } from '@/lib/brand/site-branding'

interface BuildHomeMetadataParams {
  activeBrand: BrandId
  siteConfig: BrandSiteConfig
  siteUrl: string
}

export function buildHomeMetadata({
  activeBrand,
  siteConfig,
  siteUrl,
}: BuildHomeMetadataParams): Metadata {
  const normalizedSiteUrl = siteUrl.replace(/\/+$/, '')
  const imageUrl = `${normalizedSiteUrl}${SOCIAL_IMAGE_PATH[activeBrand]}`

  if (activeBrand === 'sprint-power') {
    return {
      title: 'Главная',
      description:
        'Sprint Power: спортивное питание и нутриенты для силы, восстановления и результата.',
      alternates: { canonical: `${normalizedSiteUrl}/` },
      openGraph: {
        type: 'website',
        title: 'Sprint Power — спортивное питание',
        description:
          'Линейка спортивного питания Sprint Power: протеин, восстановление, продукты для активной формы.',
        url: `${normalizedSiteUrl}/`,
        images: [imageUrl],
      },
    }
  }

  const title = 'Сухие бульоны, коллаген и функциональные грибы'
  const shareTitle = `${title} | ${siteConfig.title}`
  const description =
    'Говяжий и куриный бульоны в порошке, костный бульон в стиках, пептиды коллагена и грибы в капсулах. Интернет-магазин Inner Health с доставкой по России.'

  return {
    title,
    description,
    alternates: { canonical: `${normalizedSiteUrl}/` },
    openGraph: {
      type: 'website',
      title: shareTitle,
      description,
      url: `${normalizedSiteUrl}/`,
      images: [imageUrl],
    },
    twitter: {
      card: 'summary_large_image',
      title: shareTitle,
      description,
      images: [imageUrl],
    },
  }
}
