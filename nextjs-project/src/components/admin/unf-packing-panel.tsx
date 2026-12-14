'use client'

import Link from 'next/link'
import { useAdminBrand } from '@/app/admin/context/admin-brand'
import type { BrandId } from '@/lib/brand/brand'

interface PackingOrder {
  id: string
  brand: BrandId
  status: string
  deletedAt?: string | null
  ycpCheckout?: unknown
}

export function UnfPackingPanel({ order }: { order: PackingOrder }) {
  if (order.brand !== 'inner' || order.status !== 'paid' || order.deletedAt || order.ycpCheckout) return null
  return <PackingPanel key={order.id} orderId={order.id} />
}

function PackingPanel({ orderId }: { orderId: string }) {
  const brand = useAdminBrand()
  if (brand !== 'inner') return null
  return <Link href={`/packing?order=${encodeURIComponent(orderId)}`} prefetch={false}
    className="mt-4 flex min-h-11 items-center justify-between rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm font-medium text-teal-900">
    Открыть учебную сборку <span aria-hidden>→</span>
  </Link>
}
