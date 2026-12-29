import { deliveryReasons } from '@/lib/cart-activity'
import type { BrandId } from '@/lib/brand/brand'
import { CDN_URL } from '@/lib/cdn'
import { normalizeOzonPvzCity } from '@/lib/ozon-pvz-city'
import { ozonAddressSearchWords, ozonCitySearchName } from '@/lib/ozon-delivery/search'
import type { OzonPublicPoint, OzonPvzCityManifest } from '@/lib/ozon-pvz-types'

export class DeliveryFailure extends Error {
  constructor(message: string, readonly reason: string, readonly status?: number) { super(message) }
}

export function failureDetails(error: unknown) {
  if (error instanceof DeliveryFailure) return { reason: error.reason, status: error.status }
  return { reason: error instanceof SyntaxError ? 'invalid_response' : 'network' }
}

const FRESH_MS = 48 * 60 * 60 * 1000
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000
const SNAPSHOT_CACHE_LIMIT = 16
const snapshots = new Map<string, OzonPublicPoint[]>()

interface SearchOptions {
  brandId?: BrandId
  city: string
  query?: string
  suggestCities?: boolean
  view?: 'map' | 'list'
  signal?: AbortSignal
}

export interface OzonPointSearchResult {
  cities?: string[]
  points: OzonPublicPoint[]
  hasMore: boolean
  mapApiKey?: string
}

function publicPoint({ id, name, address, coordinates }: OzonPublicPoint): OzonPublicPoint {
  const validCoordinates = coordinates && Number.isFinite(coordinates.latitude) && Math.abs(coordinates.latitude) <= 90 &&
    Number.isFinite(coordinates.longitude) && Math.abs(coordinates.longitude) <= 180
  return { id, name, address, ...(validCoordinates ? { coordinates: { latitude: coordinates.latitude, longitude: coordinates.longitude } } : {}) }
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Ozon point search cancelled', 'AbortError')
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fresh(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && timestamp >= Date.now() - FRESH_MS && timestamp <= Date.now() + CLOCK_TOLERANCE_MS
}

function validPoint(value: unknown): value is OzonPublicPoint {
  return record(value) && Number.isSafeInteger(value.id) && Number(value.id) > 0 &&
    typeof value.name === 'string' && typeof value.address === 'string'
}

function validManifest(value: unknown, options: SearchOptions): value is OzonPvzCityManifest {
  if (!record(value) || value.schemaVersion !== 1 || !fresh(value.publishedAt) ||
    typeof value.brand !== 'string' || !['inner', 'sprint-power'].includes(value.brand) ||
    (options.brandId && value.brand !== options.brandId) ||
    value.city !== normalizeOzonPvzCity(options.city) ||
    typeof value.cityKey !== 'string' || !/^[a-f0-9]{64}$/.test(value.cityKey) ||
    !record(value.entry)) return false
  const entry = value.entry
  return typeof entry.path === 'string' &&
    new RegExp(`^/api/ozon-pvz/cities/${value.brand}/[a-f0-9]{64}/${value.cityKey}\\.json$`).test(entry.path) &&
    Number.isSafeInteger(entry.totalCount) && Number(entry.totalCount) >= 0 && fresh(entry.updatedAt)
}

/** Bound the whole request, including body parsing, even if a fetch implementation ignores abort. */
async function fetchJson(url: string, options: {
  signal?: AbortSignal
  noStore?: boolean
  timeoutMs?: number
  expectedHash?: string
  originErrors?: boolean
}): Promise<unknown> {
  checkCancelled(options.signal)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectCancellation: (reason: Error) => void = () => {}
  const cancellation = new Promise<never>((_, reject) => { rejectCancellation = reject })
  const abort = () => {
    controller.abort()
    rejectCancellation(new DOMException('Ozon point search cancelled', 'AbortError'))
  }
  options.signal?.addEventListener('abort', abort, { once: true })
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new DeliveryFailure('Не удалось дождаться ответа сервиса пунктов выдачи Ozon', 'timeout'))
    }, options.timeoutMs ?? 3000)
  })
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(url, {
          ...(options.noStore ? { cache: 'no-store' as const } : {}),
          credentials: 'omit', signal: controller.signal,
        })
        if (!response.ok) {
          if (options.originErrors) {
            const body = await response.json().catch(() => null)
            const reason = response.headers.get('X-Delivery-Reason')
            if (record(body) && typeof body.error === 'string') throw new DeliveryFailure(body.error,
              reason && Object.hasOwn(deliveryReasons, reason) ? reason : 'http', response.status)
          }
          throw new DeliveryFailure('Не удалось загрузить пункты выдачи Ozon', 'http', response.status)
        }
        if (options.expectedHash) {
          const bytes = await response.arrayBuffer()
          const digest = await crypto.subtle.digest('SHA-256', bytes)
          const hash = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
          if (hash !== options.expectedHash) throw new Error('Invalid Ozon city snapshot hash')
          return JSON.parse(new TextDecoder().decode(bytes)) as unknown
        }
        return await response.json()
      })(),
      timeout,
      cancellation,
    ])
  } finally {
    if (timer) clearTimeout(timer)
    options.signal?.removeEventListener('abort', abort)
  }
}

function searchUrl(path: string, options: SearchOptions, includeQuery: boolean): string {
  const params = new URLSearchParams({ city: options.city.trim() })
  if (options.suggestCities) params.set('suggestCities', 'true')
  if (includeQuery && options.view === 'map') params.set('view', 'map')
  if (includeQuery && options.query?.trim()) params.set('query', options.query.trim())
  if (options.brandId) params.set('brand', options.brandId)
  return `${path}?${params}`
}

async function originSearch(options: SearchOptions): Promise<OzonPointSearchResult> {
  checkCancelled(options.signal)
  const data = await fetchJson(searchUrl('/api/ozon-delivery/points', options, true), {
    signal: options.signal, noStore: true, timeoutMs: 8000, originErrors: true,
  })
  checkCancelled(options.signal)
  if (!record(data) || !Array.isArray(data.points) || !data.points.every(validPoint)) {
    throw new DeliveryFailure('Не удалось загрузить пункты выдачи Ozon', 'invalid_response')
  }
  return {
    ...(Array.isArray(data.cities) ? { cities: data.cities.filter((city): city is string => typeof city === 'string' && city.length >= 2 && city.length <= 100) } : {}),
    points: (options.view === 'map' ? data.points : data.points.slice(0, 30)).map(publicPoint),
    hasMore: options.view === 'map' ? false : data.hasMore === true || data.points.length > 30,
    ...(typeof data.mapApiKey === 'string' ? { mapApiKey: data.mapApiKey } : {}),
  }
}

/** Revalidate the release pointer on every search; immutable city versions can be reused locally. */
export async function searchOzonPoints(options: SearchOptions): Promise<OzonPointSearchResult> {
  checkCancelled(options.signal)
  options = { ...options, city: ozonCitySearchName(options.city) }
  if (!CDN_URL) return originSearch(options)
  try {
    const manifest = await fetchJson(searchUrl('/api/ozon-pvz/manifest', options, false), { signal: options.signal, noStore: true })
    const cities = options.suggestCities && record(manifest) && Array.isArray(manifest.suggestions)
      ? manifest.suggestions.filter((name): name is string => typeof name === 'string' && name.length <= 100).slice(0, 12) : undefined
    if (options.suggestCities && !cities) return originSearch(options)
    if (cities && record(manifest) && manifest.schemaVersion === 1 && manifest.entry === null &&
        manifest.brand === options.brandId && fresh(manifest.publishedAt) && manifest.city === normalizeOzonPvzCity(options.city)) {
      return { cities, points: [], hasMore: false }
    }
    if (!validManifest(manifest, options)) throw new Error('Ozon city snapshot is not available')
    const path = manifest.entry!.path
    let points = snapshots.get(path)
    if (!points) {
      const hash = path.split('/')[5]
      const payload = await fetchJson(`${CDN_URL}${path}`, { signal: options.signal, expectedHash: hash })
      if (!Array.isArray(payload) || payload.length !== manifest.entry!.totalCount || !payload.every(validPoint)) {
        throw new Error('Invalid Ozon city snapshot')
      }
      points = payload.map(publicPoint)
      checkCancelled(options.signal)
    }
    // Count must agree even on cache hits: a malformed new pointer must not authorize old data.
    if (points.length !== manifest.entry!.totalCount) throw new Error('Invalid Ozon city snapshot count')
    snapshots.delete(path)
    snapshots.set(path, points)
    if (snapshots.size > SNAPSHOT_CACHE_LIMIT) snapshots.delete(snapshots.keys().next().value!)
    checkCancelled(options.signal)
    return filterPoints({ points, hasMore: false, ...(cities ? { cities } : {}),
      ...(typeof manifest.mapApiKey === 'string' ? { mapApiKey: manifest.mapApiKey } : {}),
    }, options)
  } catch {
    checkCancelled(options.signal)
    return originSearch(options)
  }
}

function filterPoints(city: OzonPointSearchResult, options: SearchOptions) {
  const words = ozonAddressSearchWords(options.query ?? '')
  const matches = words.length ? city.points.filter(point => {
    const address = point.address.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е')
    return words.every(word => address.includes(word))
  }) : city.points
  return { ...city, points: options.view === 'map' ? matches : matches.slice(0, 30),
    hasMore: options.view !== 'map' && matches.length > 30 }
}

// Only the active city lives here. A street edit cancels its own result, not the shared download.
export function createCheckoutPointSearch() {
  let active: {
    key: string; until: number; suggestions: boolean; ready: boolean
    controller: AbortController; load: Promise<OzonPointSearchResult>
  } | undefined
  function reset() {
    active?.controller.abort()
    active = undefined
  }
  async function search(options: SearchOptions) {
    checkCancelled(options.signal)
    const key = JSON.stringify([options.brandId, normalizeOzonPvzCity(options.city)])
    if (active && (active.key !== key || active.until <= Date.now() || (options.suggestCities && !active.suggestions))) reset()
    const local = active?.ready ?? false
    if (!active) {
      const controller = new AbortController()
      const load = searchOzonPoints({ ...options, query: '', view: 'map', signal: controller.signal })
        .catch(error => { if (active?.controller === controller) active = undefined; throw error })
      active = { key, until: Date.now() + 60_000, controller, load, suggestions: !!options.suggestCities, ready: false }
    }
    const request = active
    const city = await request.load
    checkCancelled(request.controller.signal)
    request.ready = true
    checkCancelled(options.signal)
    const result = filterPoints(city, options)
    // Once an exact city has points, an empty street match must not prompt another city selection.
    if (!options.suggestCities || (city.points.length && !result.points.length)) delete result.cities
    return { ...result, local }
  }
  return { search, reset }
}
