import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { getOzonDeliveryConfig } from '@/lib/ozon-delivery/config'
import { ozonErrorResponse, ozonRateLimit } from '@/lib/ozon-delivery/http'
import { OzonCheckoutError } from '@/lib/ozon-delivery/parcel'
import { ozonAddressSearchWords, ozonCityAddressPattern, ozonCitySearchName } from '@/lib/ozon-delivery/search'
import { readOzonPvzCityManifest, readOzonPvzSnapshot } from '@/lib/ozon-pvz-publication'
import type { OzonPublicPoint, OzonPvzCityManifest } from '@/lib/ozon-pvz-types'
import { getYandexMapsApiKey } from '@/services/settings.service'
import { normalizeOzonPvzCity, ozonPvzAddressCities } from '@/lib/ozon-pvz-city'

async function publishedPoints(manifest: OzonPvzCityManifest): Promise<OzonPublicPoint[] | null> {
  if (!manifest.entry) return manifest.suggestions ? [] : null
  try {
    const version = manifest.entry.path.split('/')[5]
    const raw = await readOzonPvzSnapshot(manifest.brand, version, manifest.cityKey + '.json')
    if (!raw || createHash('sha256').update(raw).digest('hex') !== version) return null
    const points = JSON.parse(raw)
    if (!Array.isArray(points) || points.length !== manifest.entry.totalCount ||
        !points.every(p => Number.isSafeInteger(p?.id) && p.id > 0 && typeof p.address === 'string' && typeof p.name === 'string')) return null
    return points
  } catch {
    // A missing or damaged snapshot must not disable the live database fallback.
    return null
  }
}

export async function GET(request: Request) {
  const limited = await ozonRateLimit(request)
  if (limited) return limited
  const params = new URL(request.url).searchParams
  const parsed = z.object({
    city: z.string().trim().min(2).max(100).refine(value => {
      const name = ozonCitySearchName(value)
      return name.length >= 2 && /\p{L}/u.test(name)
    }).optional(),
    query: z.string().trim().max(100).optional(),
    suggestCities: z.enum(['true']).optional(),
    view: z.enum(['map', 'list']).optional(),
  }).refine(value => Boolean(value.city) || (value.query?.length ?? 0) >= 2)
    .refine(value => value.view !== 'map' || Boolean(value.city && ozonPvzAddressCities(value.city).includes(normalizeOzonPvzCity(value.city))))
    .safeParse({
    city: params.get('city') ?? undefined, query: params.get('query') ?? undefined,
    suggestCities: params.get('suggestCities') ?? undefined,
    view: params.get('view') ?? undefined,
  })
  if (!parsed.success) return NextResponse.json({ error: 'Укажите город доставки (от 2 до 100 символов)' }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  try {
    const brand = resolveBrandOrDefaultFromRequest(request)
    if (!await getOzonDeliveryConfig(brand)) throw new OzonCheckoutError('Доставка Ozon пока не подключена', 503)
    const freshConditions = [Prisma.sql`"brand" = ${brand}`, Prisma.sql`"syncedAt" >= ${new Date(Date.now() - 48 * 3600000)}`]
    const mapView = parsed.data.view === 'map'
    const words = ozonAddressSearchWords(parsed.data.query || '')
    const citiesRequested = !!parsed.data.suggestCities
    let cities: string[] | undefined
    if (parsed.data.city) {
      // Also serve older storefront clients and the no-CDN fallback from published files.
      const manifest = await readOzonPvzCityManifest(brand, parsed.data.city, citiesRequested).catch(() => null)
      cities = manifest?.suggestions
      const points = manifest ? await publishedPoints(manifest) : null
      if (points) {
        const matches = words.length ? points.filter(p => {
          const address = p.address.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е')
          return words.every(word => address.includes(word))
        }) : points
        const mapApiKey = matches.length ? await getYandexMapsApiKey({ brandId: brand }).catch(() => undefined) : undefined
        return NextResponse.json({ points: mapView ? matches : matches.slice(0, 30),
          hasMore: !mapView && matches.length > 30, mapApiKey, cities }, { headers: { 'Cache-Control': 'no-store' } })
      }
    }
    const conditions = [...freshConditions]
    if (parsed.data.city) conditions.push(Prisma.sql`address ~* ${ozonCityAddressPattern(parsed.data.city)}`)
    for (const word of words) {
      const escaped = word.replace(/[\\%_]/g, '\\$&')
      conditions.push(Prisma.sql`translate(lower(address), 'ё', 'е') ILIKE ${`%${escaped}%`}`)
    }
    const points = await prisma.$queryRaw<Array<{ pointId: string; name: string; address: string; latitude: number | null; longitude: number | null }>>(Prisma.sql`
      SELECT "pointId", name, address, latitude, longitude FROM "OzonDeliveryPointCache"
      WHERE ${Prisma.join(conditions, ' AND ')} ORDER BY address, "pointId" ${mapView ? Prisma.empty : Prisma.sql`LIMIT 31`}
    `)
    const mapApiKey = await getYandexMapsApiKey({ brandId: brand }).catch(() => undefined)
    return NextResponse.json({
      points: (mapView ? points : points.slice(0, 30)).map(p => ({
        id: Number(p.pointId), name: p.name, address: p.address,
        ...(p.latitude != null && p.longitude != null ? { coordinates: { latitude: p.latitude, longitude: p.longitude } } : {}),
      })),
      hasMore: !mapView && points.length > 30, mapApiKey, ...(cities ? { cities } : {}),
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return ozonErrorResponse(error) }
}
