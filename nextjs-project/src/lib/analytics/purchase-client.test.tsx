import { afterEach, describe, expect, it, vi } from 'vitest'
import { preparePurchaseAttribution, purchaseHeaders } from './purchase-client'

describe('optional attribution', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
    delete window.ym
  })
  it('does not block checkout without consent, storage or a working counter', () => {
    window.ym = vi.fn()
    preparePurchaseAttribution(vi.fn())
    expect(window.ym).not.toHaveBeenCalled()
    expect(purchaseHeaders('123')).toEqual({})
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(purchaseHeaders('123')).toEqual({})
    expect(() => preparePurchaseAttribution(vi.fn())).not.toThrow()
  })
  it('keeps all digits of an accepted client ID and ignores bad values', () => {
    localStorage.setItem('cookie-consent-accepted', 'true')
    const save = vi.fn()
    const id = '1234567890123456789'
    window.ym = (_counter, _method, callback) => {
      const handle = callback as (v: string) => void
      handle('bad-id')
      handle(id)
    }
    preparePurchaseAttribution(save)
    expect(save).toHaveBeenCalledExactlyOnceWith(id)
    expect(purchaseHeaders(id)).toEqual({ 'x-metrika-client': id })
    expect(purchaseHeaders('v1-visit')).toEqual({})
  })
})
