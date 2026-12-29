import { METRIKA_COUNTER_ID_BY_BRAND } from './metrika-config'

function accepted() {
  try { return localStorage.getItem('cookie-consent-accepted') === 'true' }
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

export function purchaseHeaders(id?: string): Record<string, string> {
  if (!accepted()) return {}
  try {
    // A late consent or a delayed counter may have set the first-party cookie since mount.
    const cookieId = document.cookie.match(/(?:^|;\s*)_ym_uid=(\d{1,20})(?:;|$)/)?.[1]
    const value = id || cookieId
    return value && /^\d{1,20}$/.test(value) ? { 'x-metrika-client': value } : {}
  } catch { return {} }
}
