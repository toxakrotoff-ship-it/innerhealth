import { redirect, notFound } from 'next/navigation'
import { getServerBrandContext } from '@/lib/brand/brand-server'
import { packingUser } from '@/lib/packing-access'
import { UnfError } from '@/services/unf-stock.service'
import { PackingClient } from './packing-client'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Сборка · учебный режим', robots: { index: false, follow: false } }

export default async function PackingPage() {
  if ((await getServerBrandContext()).brandId !== 'inner') notFound()
  try {
    await packingUser()
  } catch (error) {
    if (!(error instanceof UnfError)) throw error
    if (error.status === 401) redirect('/login?callbackUrl=%2Fpacking')
    notFound()
  }
  return <PackingClient />
}
