import 'server-only'
import { orderSummary, type WholesaleLine } from '@/lib/wholesale/order'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { BrandId } from '@/lib/brand/brand'
import { normalizeBrandId } from '@/lib/brand/brand'
import { resolveDbBrand } from '@/lib/brand/brand-db'

export type LeadSource = 'partnership' | 'tilda' | 'quick_order' | 'b2b' | 'contact_help'

/** `all` — лиды обеих витрин; иначе фильтр по колонке `brand` в источниках. */
export type LeadsExportBrandScope = BrandId | 'all'

export interface LeadExportRow {
  source: LeadSource
  storefront: string
  name: string
  email: string
  phone: string
  address: string
  role: string
  messageComment: string
  product: string
  quantity: string
  promoCode: string
  delivery: string
  tildaTranId: string
  date: string
  id: string
}

export interface LeadExportFilter {
  from?: Date
  to?: Date
}

const CSV_HEADERS: (keyof LeadExportRow)[] = [
  'source',
  'storefront',
  'name',
  'email',
  'phone',
  'address',
  'role',
  'messageComment',
  'product',
  'quantity',
  'promoCode',
  'delivery',
  'tildaTranId',
  'date',
  'id',
]

const CSV_HEADER_LABELS: Record<keyof LeadExportRow, string> = {
  source: 'Источник',
  storefront: 'Витрина',
  name: 'ФИО',
  email: 'Email',
  phone: 'Телефон',
  address: 'Адрес',
  role: 'Роль',
  messageComment: 'Сообщение/Комментарий',
  product: 'Товар',
  quantity: 'Кол-во',
  promoCode: 'Промокод',
  delivery: 'Доставка',
  tildaTranId: 'ID в Тильде',
  date: 'Дата заявки',
  id: 'Внутренний ID',
}

function formatExportDate(date: Date): string {
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function labelForLeadBrand(brand: string | null | undefined): string {
  const id = normalizeBrandId(brand) ?? 'inner'
  return id === 'sprint-power' ? 'Sprint Power' : 'Inner Health'
}

function emptyRow(source: LeadSource, id: string, date: string): LeadExportRow {
  return {
    source,
    storefront: '',
    name: '',
    email: '',
    phone: '',
    address: '',
    role: '',
    messageComment: '',
    product: '',
    quantity: '',
    promoCode: '',
    delivery: '',
    tildaTranId: '',
    date,
    id,
  }
}

/** Escape a CSV cell: wrap in quotes if contains comma, quote or newline; double internal quotes. */
function escapeCsvCell(value: string): string {
  const s = String(value ?? '').trim()
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

/** Build CSV string from rows. UTF-8, comma-separated. */
export function buildLeadsCsv(rows: LeadExportRow[]): string {
  const headerLine = CSV_HEADERS.map((h) => CSV_HEADER_LABELS[h]).map(escapeCsvCell).join(',')
  const dataLines = rows.map((row) =>
    CSV_HEADERS.map((h) => escapeCsvCell(row[h] ?? '')).join(',')
  )
  return [headerLine, ...dataLines].join('\r\n')
}

function brandSliceWhere(brandScope: LeadsExportBrandScope): { brand: string } | Record<string, never> {
  if (brandScope === 'all') return {}
  return { brand: resolveDbBrand(brandScope) }
}

function partnershipWhereClause(
  filter: LeadExportFilter | undefined,
  brandScope: LeadsExportBrandScope
): Prisma.PartnershipLeadWhereInput {
  const brandWhere = brandSliceWhere(brandScope)
  if (filter && (filter.from || filter.to)) {
    return {
      ...brandWhere,
      createdAt: {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      },
    }
  }
  return { ...brandWhere }
}

function tildaWhereClause(
  filter: LeadExportFilter | undefined,
  brandScope: LeadsExportBrandScope
): Prisma.TildaLeadWhereInput {
  const brandWhere = brandSliceWhere(brandScope)
  if (filter && (filter.from || filter.to)) {
    return {
      ...brandWhere,
      tildaDate: {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      },
    }
  }
  return { ...brandWhere }
}

function quickOrderWhereClause(
  filter: LeadExportFilter | undefined,
  brandScope: LeadsExportBrandScope
): Prisma.QuickOrderWhereInput {
  const brandWhere = brandSliceWhere(brandScope)
  if (filter && (filter.from || filter.to)) {
    return {
      ...brandWhere,
      createdAt: {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      },
    }
  }
  return { ...brandWhere }
}

function b2bWhereClause(
  filter: LeadExportFilter | undefined,
  brandScope: LeadsExportBrandScope
): Prisma.B2bLeadWhereInput {
  const brandWhere = brandSliceWhere(brandScope)
  if (filter && (filter.from || filter.to)) {
    return {
      ...brandWhere,
      createdAt: {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      },
    }
  }
  return { ...brandWhere }
}

function contactHelpWhereClause(
  filter: LeadExportFilter | undefined,
  brandScope: LeadsExportBrandScope
): Prisma.ContactHelpLeadWhereInput {
  const brandWhere = brandSliceWhere(brandScope)
  if (filter && (filter.from || filter.to)) {
    return {
      ...brandWhere,
      createdAt: {
        ...(filter.from ? { gte: filter.from } : {}),
        ...(filter.to ? { lte: filter.to } : {}),
      },
    }
  }
  return { ...brandWhere }
}

/** Fetch all leads from PartnershipLead, TildaLead, QuickOrder, B2bLead, ContactHelpLead and map to unified export rows. */
export async function getAllLeadsForExport(
  filter: LeadExportFilter | undefined,
  brandScope: LeadsExportBrandScope
): Promise<LeadExportRow[]> {
  const partnershipWhere = partnershipWhereClause(filter, brandScope)
  const tildaWhere = tildaWhereClause(filter, brandScope)
  const quickOrderWhere = quickOrderWhereClause(filter, brandScope)
  const b2bWhere = b2bWhereClause(filter, brandScope)
  const contactHelpWhere = contactHelpWhereClause(filter, brandScope)

  const [partnershipLeads, tildaLeads, quickOrders, b2bLeads, contactHelpLeads] = await Promise.all([
    prisma.partnershipLead.findMany({
      where: partnershipWhere,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.tildaLead.findMany({
      where: tildaWhere,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.quickOrder.findMany({
      where: quickOrderWhere,
      orderBy: { createdAt: 'desc' },
      include: {
        product: { select: { title: true, slug: true } },
      },
    }),
    prisma.b2bLead.findMany({
      where: b2bWhere,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.contactHelpLead.findMany({
      where: contactHelpWhere,
      orderBy: { createdAt: 'desc' },
    }),
  ])

  const partnershipRows: LeadExportRow[] = partnershipLeads.map((l) => ({
    ...emptyRow('partnership', l.id, formatExportDate(l.createdAt)),
    storefront: labelForLeadBrand(l.brand),
    name: l.name ?? '',
    email: l.email ?? '',
    phone: l.phone ?? '',
    role: l.role ?? '',
    messageComment: l.message ?? '',
  }))

  const tildaRows: LeadExportRow[] = tildaLeads.map((l) => ({
    ...emptyRow('tilda', l.id, formatExportDate(l.tildaDate)),
    storefront: labelForLeadBrand(l.brand),
    name: l.name ?? '',
    email: l.email ?? '',
    phone: l.phone ?? '',
    address: l.deliveryAddress ?? '',
    messageComment: l.comment ?? '',
    promoCode: l.promoCode ?? '',
    delivery: l.delivery ?? '',
    tildaTranId: l.tildaTranId ?? '',
  }))

  const quickOrderRows: LeadExportRow[] = quickOrders.map((o) => ({
    ...emptyRow('quick_order', o.id, formatExportDate(o.createdAt)),
    storefront: labelForLeadBrand(o.brand),
    name: o.name ?? '',
    phone: o.phone ?? '',
    messageComment: o.comment ?? '',
    product: o.product ? `${o.product.title} (${o.product.slug})` : '',
    quantity: String(o.quantity),
  }))

  const b2bRows: LeadExportRow[] = b2bLeads.map((l) => ({
    ...emptyRow('b2b', l.id, formatExportDate(l.createdAt)),
    storefront: labelForLeadBrand(l.brand),
    name: l.name ?? '',
    email: l.email ?? '',
    phone: l.phone ?? '',
    role: l.format ?? '',
    address: l.city ?? '',
    messageComment: Array.isArray(l.orderItems) && l.orderTotal != null
      ? orderSummary(l.orderItems as WholesaleLine[], l.orderTotal) : '',
  }))

  const contactHelpRows: LeadExportRow[] = contactHelpLeads.map((l) => ({
    ...emptyRow('contact_help', l.id, formatExportDate(l.createdAt)),
    storefront: labelForLeadBrand(l.brand),
    name: l.name ?? '',
    email: l.email ?? '',
    phone: l.phone ?? '',
    messageComment: l.message ?? '',
  }))

  return [...partnershipRows, ...tildaRows, ...quickOrderRows, ...b2bRows, ...contactHelpRows]
}
