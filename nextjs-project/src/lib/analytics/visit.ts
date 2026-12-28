import { resolveClientSiteBrandFromWindow } from '@/lib/brand/client-site-brand'
import { detectAnalyticsDeviceType } from './device-type'

export const channels = {
  yandex: 'Яндекс · поиск', google: 'Google · поиск', search: 'Другой поиск',
  paid: 'Реклама', social: 'Соцсети и мессенджеры', email: 'Рассылки',
  referral: 'Ссылки с сайтов', tagged: 'Другие кампании', direct: 'Прямой / неизвестный',
}

export function channelForEntry(search: string, referrer: string, host: string): keyof typeof channels {
  const query = new URLSearchParams(search.toLowerCase())
  const medium = query.get('utm_medium') || ''
  const source = query.get('utm_source') || ''
  if (query.has('yclid') || query.has('gclid') || /^(cpc|ppc|paid.*|cpm|cpa|display|context|retargeting)$/.test(medium)) return 'paid'
  if (/^(email|e-mail|newsletter)$/.test(medium)) return 'email'
  if (/^(social|messenger|smm)$/.test(medium) || /^(tg|vk|telegram|instagram|whatsapp)$/.test(source)) return 'social'
  let domain = ''
  try { domain = new URL(referrer).hostname } catch { /* No referrer */ }
  if (domain === host) domain = ''
  if (medium === 'organic') return source === 'yandex' ? 'yandex' : source === 'google' ? 'google' : 'search'
  if (source || medium) return 'tagged'
  if (/(^|\.)yandex\.(ru|com|by|kz)$|^ya\.ru$/.test(domain)) return 'yandex'
  if (/(^|\.)google\.(com|ru|by|kz|[a-z]{2}|co\.uk)$/.test(domain)) return 'google'
  if (/(^|\.)(bing\.com|duckduckgo\.com|search\.mail\.ru)$/.test(domain)) return 'search'
  if (/(^|\.)(t\.me|vk\.com|vk\.ru|instagram\.com|ok\.ru|telegram\.org|whatsapp\.com)$/.test(domain)) return 'social'
  return domain ? 'referral' : 'direct'
}

type Visit = { id: string; channel: keyof typeof channels; last: number }
const memory = new Map<string, Visit>()

export function currentVisit() {
  try {
    const key = 'ih_visit_' + resolveClientSiteBrandFromWindow()
    const now = Date.now()
    let visit = memory.get(key)
    try {
      const stored = JSON.parse(localStorage.getItem(key) || 'null')
      if (stored && /^v1-[a-f0-9-]{36}$/.test(stored.id) && Object.hasOwn(channels, stored.channel)
        && Number.isFinite(stored.last) && (!visit || stored.last > visit.last)) visit = stored
    } catch { /* Private browser or expired format */ }
    if (!visit || now < visit.last || now - visit.last >= 30 * 60_000) {
      visit = {
        id: 'v1-' + crypto.randomUUID(),
        channel: channelForEntry(location.search, document.referrer, location.hostname),
        last: now,
      }
    }
    visit.last = now
    memory.set(key, visit)
    try { localStorage.setItem(key, JSON.stringify(visit)) } catch { /* Continue in memory */ }
    return { ...visit, deviceType: detectAnalyticsDeviceType({
      userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, innerWidth: window.innerWidth,
    }) }
  } catch { return undefined }
}
