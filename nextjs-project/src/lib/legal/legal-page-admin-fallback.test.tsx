import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { getAdminLegalFallbackRichJson } from '@/lib/legal/legal-page-admin-fallback'

describe('getAdminLegalFallbackRichJson', () => {
  it('builds rich json fallback for privacy page', () => {
    const result = getAdminLegalFallbackRichJson('legal-privacy', 'inner')

    expect(result).not.toBeNull()
    expect(result).toMatchObject({ type: 'doc' })
    expect(JSON.stringify(result)).toContain('Политика')
    expect(JSON.stringify(result)).toContain('innerhealth@mail.ru')
    expect(JSON.stringify(result)).toContain('https://innerhealth.ru/privacy')
  })

  it('renumbers the Inner Health policy and keeps the original Sprint Power policy', () => {
    const text = JSON.stringify(getAdminLegalFallbackRichJson('legal-privacy', 'inner'))
    expect(text).toMatch(/5\.4\..*Город\..*5\.5\..*Формат сотрудничества\..*5\.6\..*Сведения о составе и содержании заявки\..*5\.7\./)
    expect(text).toContain('5.11.4')
    expect(text).toContain('п. 5.11.3')
    expect(text).not.toContain('5.8.3')
    expect(text).toMatch(/7\.1\..*приём и обработка заявок на оптовое сотрудничество.*выставление счетов\..*7\.2\./)
    const sprint = JSON.stringify(getAdminLegalFallbackRichJson('legal-privacy', 'sprint-power'))
    expect(sprint).toContain('п. 5.8.3')
    expect(sprint).not.toContain('Формат сотрудничества')
    expect(sprint).not.toContain('оптовое сотрудничество')
  })

  it('returns null for unsupported legal pages', () => {
    expect(getAdminLegalFallbackRichJson('legal-oferta', 'inner')).toBeNull()
  })
})
