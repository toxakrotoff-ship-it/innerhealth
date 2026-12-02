import 'server-only'
import { z } from 'zod'
import type { BrandId } from '@/lib/brand/brand'
export { isYcpProductEligible } from './product-eligibility'

const warehouseSchema = z.object({
  id: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(500),
  phone: z.string().trim().min(1).max(50),
})

export interface YcpConfig {
  brandId: BrandId
  token: string
  warehouse: z.infer<typeof warehouseSchema>
  vat: number
}

function prefix(brandId: BrandId): string {
  return brandId === 'sprint-power' ? 'YCP_SPRINT_POWER' : 'YCP_INNER'
}

/** Each storefront has independent credentials; incomplete configuration stays disabled. */
function readConfiguration(brandId: BrandId): { config: YcpConfig | null; issues: string[] } {
  const key = prefix(brandId)
  const issues: string[] = []
  const token = process.env[`${key}_TOKEN`]?.trim() ?? ''
  const otherKey = prefix(brandId === 'inner' ? 'sprint-power' : 'inner')
  if (token.length < 32 || token === process.env[`${otherKey}_TOKEN`]?.trim() || token === process.env[`${otherKey}_API_TOKEN`]?.trim()) issues.push(`${key}_TOKEN`)
  const apiToken = process.env[`${key}_API_TOKEN`]?.trim() ?? ''
  if (!apiToken || apiToken === token || apiToken === process.env[`${otherKey}_API_TOKEN`]?.trim() || apiToken === process.env[`${otherKey}_TOKEN`]?.trim()) issues.push(`${key}_API_TOKEN`)
  const rawVat = process.env[`${key}_VAT_PERCENT`]
  const vat = Number(rawVat)
  if (!rawVat || !/^\d+$/.test(rawVat) || !Number.isSafeInteger(vat) || vat > 100) issues.push(`${key}_VAT_PERCENT`)
  try {
    const warehouse = warehouseSchema.parse(JSON.parse(process.env[`${key}_WAREHOUSE_JSON`] ?? ''))
    return { config: issues.length ? null : { brandId, token, warehouse, vat }, issues }
  } catch {
    issues.push(`${key}_WAREHOUSE_JSON`)
    return { config: null, issues }
  }
}

/** Readiness is inspectable before enabling sales; secret values are never returned. */
export function getYcpConfigurationStatus(brandId: BrandId) {
  const { config, issues } = readConfiguration(brandId)
  return { enabled: process.env[`${prefix(brandId)}_ENABLED`] === 'true', configurationReady: !!config, issues }
}

export function getYcpConfig(brandId: BrandId): YcpConfig | null {
  return process.env[`${prefix(brandId)}_ENABLED`] === 'true' ? readConfiguration(brandId).config : null
}

export function isYcpEnabledForBrand(brandId: BrandId): boolean {
  return getYcpConfig(brandId) !== null
}
