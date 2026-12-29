import { afterEach, describe, expect, it, vi } from 'vitest'
import { preparePurchaseAttribution, purchaseHeaders, watchPurchaseAttribution } from './purchase-client'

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
  it('ignores late callbacks after consent removal or after leaving checkout', () => {
    const save = vi.fn()
    const counter = vi.fn()
    window.ym = counter
    const stop = watchPurchaseAttribution(save)
    const key = 'cookie-consent-accepted'
    localStorage.setItem(key, 'true')
    window.dispatchEvent(new StorageEvent('storage', { key }))
    expect(counter).toHaveBeenCalledTimes(1)
    localStorage.removeItem(key)
    window.dispatchEvent(new StorageEvent('storage', { key }))
    counter.mock.calls[0][2]('123')
    expect(save).not.toHaveBeenCalledWith('123')
    stop()
    localStorage.setItem(key, 'true')
    window.dispatchEvent(new StorageEvent('storage', { key }))
    counter.mock.calls[0][2]('456')
    expect(save).not.toHaveBeenCalledWith('456')
    expect(counter).toHaveBeenCalledTimes(1)
  })
})
