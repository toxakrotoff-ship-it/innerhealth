import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const { findManyMock } = vi.hoisted(() => ({
  findManyMock: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    contentBlock: {
      findMany: findManyMock,
    },
  },
}))

import { getAdminBlocksForPage, getResolvedBlocksForPage } from '@/services/content-block.service'

describe('home category descriptions', () => {
  it('uses the Inner defaults after migration and keeps later editor overrides', async () => {
    const keys = [1, 2, 3].map((index) => `home.directions.item${index}.description`)
    findManyMock.mockResolvedValueOnce(keys.map((key) => ({ key, text: null })))
    const home = await getResolvedBlocksForPage('home', 'inner')
    expect(keys.map((key) => home.find((block) => block.key === key)?.text)).toEqual([
      expect.stringContaining('Говяжий и куриный бульоны'),
      expect.stringContaining('коллаген II типа с витамином C'),
      expect.stringContaining('Ежовик гребенчатый'),
    ])
    findManyMock.mockResolvedValueOnce([{ key: keys[0], text: 'Новая редакция' }])
    const edited = await getResolvedBlocksForPage('home', 'inner')
    expect(edited.find((block) => block.key === keys[0])?.text).toBe('Новая редакция')
  })
})

describe('getAdminBlocksForPage', () => {
  beforeEach(() => {
    findManyMock.mockReset()
  })

  it('returns privacy fallback block for admin when DB is empty', async () => {
    findManyMock.mockResolvedValue([])

    const result = await getAdminBlocksForPage('legal-privacy', 'inner')

    expect(findManyMock).toHaveBeenCalledTimes(1)
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      page: 'legal-privacy',
      key: 'legal-privacy.body',
      type: 'rich',
    })
    expect(JSON.stringify(result[0]?.richJson)).toContain('Индивидуальный Предприниматель Кудимов Валерий Валерьевич')
  })

  it('loads Sprint Power about defaults instead of Inner Health copy', async () => {
    findManyMock.mockResolvedValue([])

    const result = await getAdminBlocksForPage('about', 'sprint-power')
    const block1 = result.find((block) => block.key === 'about.block1')
    const block2Title = result.find((block) => block.key === 'about.block2.title')
    const block2Text = result.find((block) => block.key === 'about.block2.text')

    expect(block2Title).toMatchObject({
      text: 'Sprint Power',
      valueSource: 'brand_default',
      isInherited: true,
    })
    expect(JSON.stringify(block1?.richJson)).toContain('спортивное питание')
    expect(JSON.stringify(block1?.richJson)).not.toContain('Inner Health')
    expect(JSON.stringify(block1?.richJson)).not.toContain('Формула красоты')
    expect(JSON.stringify(block2Text?.richJson)).toContain('Sprint Power')
    expect(JSON.stringify(block2Text?.richJson)).not.toContain('Inner Health')
    expect(JSON.stringify(block2Text?.richJson)).not.toContain('PreventAge')
  })

  it('uses Sprint Power contact and certificate defaults', async () => {
    findManyMock.mockResolvedValue([])

    const contacts = await getAdminBlocksForPage('contacts', 'sprint-power')
    const certificates = await getAdminBlocksForPage('certificates', 'sprint-power')

    expect(contacts.find((block) => block.key === 'contacts.email')).toMatchObject({
      text: 'sprintpower@mail.ru',
      valueSource: 'brand_default',
    })
    expect(contacts.find((block) => block.key === 'contacts.address')?.text).toContain(
      'Sprint Power'
    )
    expect(
      certificates.find((block) => block.key === 'certificates.section.about.p1')?.text
    ).toContain('Sprint Power')
    expect(
      certificates.find((block) => block.key === 'certificates.section.contacts.email')
    ).toMatchObject({
      text: 'sprintpower@mail.ru',
      valueSource: 'brand_default',
    })
  })

  it('keeps an empty string override as an explicit hidden value', async () => {
    findManyMock.mockResolvedValue([
      {
        id: 'block-1',
        brand: 'inner',
        page: 'home',
        key: 'hero.description',
        label: 'Hero — Описание',
        type: 'short',
        text: '',
        richJson: null,
        colorToken: null,
        fontVariant: null,
        fontWeight: null,
      },
    ])

    const result = await getAdminBlocksForPage('home', 'inner')
    const hiddenBlock = result.find((block) => block.key === 'hero.description')

    expect(hiddenBlock).toMatchObject({
      key: 'hero.description',
      text: '',
      rawText: '',
      effectiveText: '',
      valueSource: 'override',
      isInherited: false,
    })
  })
})
