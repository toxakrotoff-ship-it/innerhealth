import { join } from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { getBrandSiteConfig } from '@/lib/brand/site-branding'
import { buildHomeMetadata } from './home-metadata'

describe('buildHomeMetadata', () => {
  it('shares the Inner portrait without instructions to rotate it', async () => {
    const metadata = buildHomeMetadata({
      activeBrand: 'inner',
      siteConfig: getBrandSiteConfig('inner'),
      siteUrl: 'https://innerhealth.ru/',
    })

    expect(metadata.title).toBe('Сухие бульоны, коллаген и функциональные грибы')
    expect(metadata.description).toContain('Говяжий и куриный бульоны')
    expect(metadata.alternates?.canonical).toBe('https://innerhealth.ru/')
    const shareCopy = {
      title: `${metadata.title} | Inner Health`,
      description: metadata.description,
    }
    expect(metadata.twitter).toMatchObject({ ...shareCopy, card: 'summary_large_image' })
    expect(metadata.openGraph).toMatchObject({
      ...shareCopy,
      type: 'website',
      url: 'https://innerhealth.ru/',
      images: ['https://innerhealth.ru/hero-portrait.png?v=2'],
    })

    const portrait = await sharp(join(process.cwd(), 'public/hero-portrait.png')).metadata()
    expect(portrait.orientation ?? 1).toBe(1)
    expect(portrait.xmpAsString ?? '').not.toContain('tiff:Orientation')
  })

  it('keeps the Sprint Power mockup on its own domain', () => {
    const metadata = buildHomeMetadata({
      activeBrand: 'sprint-power',
      siteConfig: getBrandSiteConfig('sprint-power'),
      siteUrl: 'https://sprintpower.ru',
    })

    expect(metadata.title).toBe('Главная')
    expect(metadata.openGraph?.images).toEqual(['https://sprintpower.ru/sprint-power-mockup.png'])
  })
})
