import { METRIKA_COUNTER_ID_BY_BRAND } from './metrika-config'
import { COOKIE_CONSENT_EVENT, COOKIE_CONSENT_KEY } from '@/lib/cookie-consent'

function accepted() {
  try { return localStorage.getItem(COOKIE_CONSENT_KEY) === 'true' }
  catch { return false }
}

// Resolve while checkout is open, without a timer or a network dependency on submit.
export function preparePurchaseAttribution(save: (clientId: string) => void) {
  try {
    if (!accepted()) return
    window.ym?.(METRIKA_COUNTER_ID_BY_BRAND.inner, 'getClientID', (id: unknown) => {
      if (typeof id === 'string' && /^\d{1,20}$/.test(id) && accepted()) save(id)
    })
  } catch { /* Analytics is optional, including in private browsing. */ }
}

export function watchPurchaseAttribution(save: (clientId?: string) => void) {
  let active = true
  function refresh() {
    save(undefined)
    preparePurchaseAttribution(id => { if (active) save(id) })
  }
  function onStorage(event: StorageEvent) {
    if (event.key === COOKIE_CONSENT_KEY || event.key === null) refresh()
  }
  refresh()
  window.addEventListener(COOKIE_CONSENT_EVENT, refresh)
  window.addEventListener('storage', onStorage)
  return () => {
    active = false
    window.removeEventListener(COOKIE_CONSENT_EVENT, refresh)
    window.removeEventListener('storage', onStorage)
  }
}

export function purchaseHeaders(id?: string): Record<string, string> {
  if (!accepted()) return {}
  try {
    // A late consent or a delayed counter may have set the first-party cookie since mount.
    const value = id || document.cookie.match(/(?:^|;\s*)_ym_uid=(\d{1,20})(?:;|$)/)?.[1]
    return value && /^\d{1,20}$/.test(value) ? { 'x-metrika-client': value } : {}
  } catch { return {} }
}
