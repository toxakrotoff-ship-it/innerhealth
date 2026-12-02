import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { getYcpReadiness } from '@/services/ycp-readiness.service'

export const dynamic = 'force-dynamic'
export async function GET() {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  return NextResponse.json(await getYcpReadiness(), { headers: { 'Cache-Control': 'no-store' } })
}
