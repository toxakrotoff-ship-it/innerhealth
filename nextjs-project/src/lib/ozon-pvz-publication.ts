import 'server-only'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { prisma } from '@/lib/prisma'
import { getProjectRoot } from '@/lib/project-root'
import { isBrandId, type BrandId } from '@/lib/brand/brand'
import { normalizeOzonPvzCity, ozonPvzAddressCities } from './ozon-pvz-city'
import type { OzonPublicPoint, OzonPvzCityManifest, OzonPvzPublication } from './ozon-pvz-types'

export const OZON_PVZ_IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const MAX_AGE_MS = 48 * 3600_000
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const manifestCache = new Map<BrandId, { key: string; value: Promise<OzonPvzPublication> }>()

function publicationRoot(brand: BrandId): string {
  if (!isBrandId(brand)) throw new Error('Invalid Ozon publication storefront')
  return path.join(getProjectRoot(), 'public', 'uploads', 'ozon-pvz', brand)
}

async function atomicWrite(filePath: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporary, filePath)
  } finally { await fs.unlink(temporary).catch(() => {}) }
}

/** Publish complete city snapshots before atomically switching this storefront's pointer. */
export async function publishOzonPvzCities(brand: BrandId, options: { syncedSince?: Date; expectedCount?: number } = {}): Promise<OzonPvzPublication> {
  const root = publicationRoot(brand)
  const oldest = new Date(Date.now() - MAX_AGE_MS)
  const rows = await prisma.ozonDeliveryPointCache.findMany({
    where: { brand, syncedAt: { gte: options.syncedSince ?? oldest } },
    orderBy: [{ address: 'asc' }, { pointId: 'asc' }],
    select: { pointId: true, name: true, address: true, syncedAt: true, latitude: true, longitude: true },
  })
  if (options.expectedCount !== undefined && rows.length !== options.expectedCount) throw new Error('Incomplete Ozon cache publication')
  if (!rows.length && options.expectedCount !== 0) throw new Error('No Ozon cache available for publication')
  const groups = new Map<string, { points: OzonPublicPoint[]; updatedAt: number }>()
  const ids = new Set<string>()
  const labels = new Map<string, string>()
  for (const row of rows) {
    const id = Number(row.pointId)
    const updatedAt = row.syncedAt.getTime()
    if (!Number.isSafeInteger(id) || id <= 0 || ids.has(row.pointId) || typeof row.name !== 'string' ||
      typeof row.address !== 'string' || !row.address.trim() || !Number.isFinite(updatedAt) || updatedAt < oldest.getTime()) {
      throw new Error('Invalid Ozon cache publication')
    }
    ids.add(row.pointId)
    const point: OzonPublicPoint = { id, name: row.name, address: row.address,
      ...(row.latitude != null && row.longitude != null ? { coordinates: { latitude: row.latitude, longitude: row.longitude } } : {}),
    }
    for (const city of ozonPvzAddressCities(row.address)) {
      if (!labels.has(city)) {
        const part = row.address.split(',').find(value => normalizeOzonPvzCity(value) === city)
        labels.set(city, displayCity(part ?? city, city))
      }
      const group = groups.get(city) ?? { points: [], updatedAt }
      group.points.push(point)
      group.updatedAt = Math.min(group.updatedAt, updatedAt)
      groups.set(city, group)
    }
  }
  if (rows.length && !groups.size) throw new Error('No Ozon cities available for publication')
  const manifest: OzonPvzPublication = { schemaVersion: 1, brand, publishedAt: new Date().toISOString(), cities: {}, labels: [...labels.values()] }
  for (const [city, group] of groups) {
    const cityKey = hash(city)
    const text = JSON.stringify(group.points)
    const version = hash(text)
    await atomicWrite(path.join(root, 'cities', version, `${cityKey}.json`), text)
    manifest.cities[cityKey] = {
      path: `/api/ozon-pvz/cities/${brand}/${version}/${cityKey}.json`,
      totalCount: group.points.length, updatedAt: new Date(group.updatedAt).toISOString(),
    }
  }
  await atomicWrite(path.join(root, 'manifest.json'), JSON.stringify(manifest))
  manifestCache.delete(brand)
  return manifest
}

function displayCity(part: string, normalized: string) {
  const label = part.trim().replace(/^(?:(?:г|п|пос|с|д|рп|пгт)\.\s*|(?:город|г|п|пос|пос[её]лок|с|село|д|деревня|рп|пгт)\s+)/iu, '')
  return normalizeOzonPvzCity(label) === normalized ? label : normalized
}

const suggestionKey = (value: string) => value.replace(/[\s–—-]+/gu, ' ')
type CityIndex = { name: string; normalized: string; updated: number }[]
const directories = new WeakMap<OzonPvzPublication, Promise<CityIndex>>()

async function buildDirectory(publication: OzonPvzPublication): Promise<CityIndex> {
  const entries = new Map<string, CityIndex[number]>()
  function add(name: string) {
    const normalized = normalizeOzonPvzCity(name)
    if (normalized.length < 2 || name.length > 100 || entries.has(normalized)) return
    const entry = publication.cities[hash(normalized)]
    if (entry) entries.set(normalized, { name: displayCity(name, normalized), normalized: suggestionKey(normalized), updated: Date.parse(entry.updatedAt) })
  }
  if (publication.labels) {
    publication.labels.forEach(add)
  } else {
    // One-time upgrade for manifests published before labels were introduced.
    // Share the work between simultaneous requests and accept only published localities.
    const rows = await prisma.ozonDeliveryPointCache.findMany({
      where: { brand: publication.brand, syncedAt: { gte: new Date(Date.now() - MAX_AGE_MS) } },
      select: { address: true },
    })
    const parts = new Set<string>()
    for (const { address } of rows) {
      for (const part of address.split(',', 8)) {
        if (/^\s*\d{6}\s*$/.test(part)) continue
        if (/^\s*(?:\d|ул\.|улица\s|дом\s)/iu.test(part)) break
        parts.add(part.trim())
      }
    }
    let i = 0
    for (const part of parts) {
      add(part)
      if (++i % 1000 === 0) await new Promise<void>(resolve => setImmediate(resolve))
    }
  }
  return [...entries.values()].sort((a, b) => a.normalized.localeCompare(b.normalized, 'ru'))
}

async function suggest(publication: OzonPvzPublication, prefix: string) {
  if (prefix.length < 2) return []
  prefix = suggestionKey(prefix)
  let pending = directories.get(publication)
  if (!pending) {
    pending = buildDirectory(publication).catch(error => { directories.delete(publication); throw error })
    directories.set(publication, pending)
  }
  const cutoff = Date.now() - MAX_AGE_MS
  const names: string[] = []
  for (const city of await pending) {
    if (city.updated >= cutoff && city.normalized.startsWith(prefix)) names.push(city.name)
    if (names.length === 12) break
  }
  return names
}

export async function readOzonPvzCityManifest(brand: BrandId, city: string, suggestCities = false): Promise<OzonPvzCityManifest> {
  const file = path.join(publicationRoot(brand), 'manifest.json')
  const stat = await fs.stat(file)
  // Atomic rename changes the inode even for publications in the same millisecond.
  const key = `${file}:${stat.ino}:${stat.mtimeMs}:${stat.size}`
  let cached = manifestCache.get(brand)
  if (!cached || cached.key !== key) {
    // Cache the in-flight read too, so concurrent cold requests share the same directory.
    const value = fs.readFile(file, 'utf8').then(text => {
      const data = JSON.parse(text) as OzonPvzPublication
      if (data.schemaVersion !== 1 || data.brand !== brand || !Number.isFinite(Date.parse(data.publishedAt)) ||
        !data.cities || typeof data.cities !== 'object' || Array.isArray(data.cities)) throw new Error('Invalid Ozon manifest')
      return data
    }).catch(error => {
      if (manifestCache.get(brand)?.key === key) manifestCache.delete(brand)
      throw error
    })
    cached = { key, value }
    manifestCache.set(brand, cached)
  }
  const publication = await cached.value
  const normalized = normalizeOzonPvzCity(city)
  const cutoff = Date.now() - MAX_AGE_MS
  const published = Date.parse(publication.publishedAt) >= cutoff
  const suggestions = suggestCities && published ? await suggest(publication, normalized) : undefined
  let cityKey = hash(normalized)
  if (!publication.cities[cityKey] && suggestions?.length) {
    const key = suggestionKey(normalized)
    const exact = suggestions.find(name => suggestionKey(normalizeOzonPvzCity(name)) === key)
    if (exact) cityKey = hash(normalizeOzonPvzCity(exact))
  }
  const entry = publication.cities[cityKey]
  const fresh = published && entry && Date.parse(entry.updatedAt) >= cutoff
  return { schemaVersion: 1, brand, publishedAt: publication.publishedAt, city: normalized, cityKey, entry: fresh ? entry : null, suggestions }
}

export async function readOzonPvzSnapshot(brand: string, version: string, cityFile: string): Promise<string | null> {
  if (!isBrandId(brand) || !/^[a-f0-9]{64}$/.test(version) || !/^[a-f0-9]{64}\.json$/.test(cityFile)) return null
  try { return await fs.readFile(path.join(publicationRoot(brand), 'cities', version, cityFile), 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
