import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { getYcpConfig, getYcpConfigurationStatus, isYcpEnabledForBrand, isYcpProductEligible } from '@/lib/ycp/config'

const warehouse = {
  id: 'warehouse-inner',
  title: 'Склад Inner Health',
  address: 'Москва, Тестовая улица, 1',
  phone: '+79991234567',
  self_pickup_options: { enabled: false },
  ycp_delivery_options: { enabled: true },
}

function configureInner() {
  vi.stubEnv('YCP_INNER_ENABLED', 'true')
  vi.stubEnv('YCP_INNER_TOKEN', 'inner-test-token-with-enough-length')
  vi.stubEnv('YCP_INNER_API_TOKEN', 'inner-outgoing-api-test-token')
  vi.stubEnv('YCP_INNER_VAT_PERCENT', '0')
  vi.stubEnv('YCP_INNER_WAREHOUSE_JSON', JSON.stringify(warehouse))
}

describe('YCP configuration isolation', () => {
  beforeEach(() => {
    for (const brand of ['INNER', 'SPRINT_POWER']) {
      for (const field of ['ENABLED', 'TOKEN', 'API_TOKEN', 'WAREHOUSE_JSON', 'VAT_PERCENT']) {
        vi.stubEnv(`YCP_${brand}_${field}`, '')
      }
    }
  })

  afterEach(() => vi.unstubAllEnvs())

  it('does not enable checkout until its storefront is configured', () => {
    expect(isYcpEnabledForBrand('inner')).toBe(false)
    expect(isYcpEnabledForBrand('sprint-power')).toBe(false)
  })

  it('never inherits the other storefront credentials or warehouse', () => {
    configureInner()
    expect(isYcpEnabledForBrand('inner')).toBe(true)
    expect(getYcpConfig('inner')).toBeTruthy()
    expect(isYcpEnabledForBrand('sprint-power')).toBe(false)
  })

  it.each(['', '{invalid', '{}', 'null', '[]'])(
    'fails closed for an absent or invalid warehouse: %s',
    (value) => {
      configureInner()
      vi.stubEnv('YCP_INNER_WAREHOUSE_JSON', value)
      expect(isYcpEnabledForBrand('inner')).toBe(false)
    },
  )

  it('does not expose checkout when the token is missing', () => {
    configureInner()
    vi.stubEnv('YCP_INNER_TOKEN', '')
    expect(isYcpEnabledForBrand('inner')).toBe(false)
  })

  it('rejects a shared token to keep the storefronts separate', () => {
    configureInner()
    vi.stubEnv('YCP_SPRINT_POWER_TOKEN', 'inner-test-token-with-enough-length')
    expect(isYcpEnabledForBrand('inner')).toBe(false)
  })

  it('requires independent outgoing API credentials before accepting orders', () => {
    configureInner()
    for (const value of ['', 'inner-test-token-with-enough-length']) {
      vi.stubEnv('YCP_INNER_API_TOKEN', value)
      expect(getYcpConfig('inner')).toBeNull()
    }
    vi.stubEnv('YCP_INNER_API_TOKEN', 'shared-outgoing-token')
    vi.stubEnv('YCP_SPRINT_POWER_API_TOKEN', 'shared-outgoing-token')
    expect(getYcpConfig('inner')).toBeNull()
  })

  it('reports readiness without secret values before sales are enabled', () => {
    configureInner()
    vi.stubEnv('YCP_INNER_ENABLED', 'false')
    expect(getYcpConfig('inner')).toBeNull()
    expect(getYcpConfigurationStatus('inner')).toEqual({ enabled: false, configurationReady: true, issues: [] })
  })

  it('rejects the other storefront outgoing token as an incoming credential', () => {
    configureInner()
    vi.stubEnv('YCP_SPRINT_POWER_API_TOKEN', 'inner-test-token-with-enough-length')
    expect(getYcpConfig('inner')).toBeNull()
  })

  it.each(['', '-1', '22.5', 'NaN', '101'])('requires an explicit valid VAT rate: %s', (vat) => {
    configureInner()
    vi.stubEnv('YCP_INNER_VAT_PERCENT', vat)
    expect(isYcpEnabledForBrand('inner')).toBe(false)
  })

  it('only allows products with known stock and parcel dimensions into YCP', () => {
    const product = { quantity: 2, weight: 500, length: 100, width: 100, height: 100 }
    expect(isYcpProductEligible(product)).toBe(true)
    for (const field of ['quantity', 'weight', 'length', 'width', 'height']) {
      expect(isYcpProductEligible({ ...product, [field]: null })).toBe(false)
      expect(isYcpProductEligible({ ...product, [field]: 0 })).toBe(false)
    }
  })
})
