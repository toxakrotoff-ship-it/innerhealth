import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/require-admin'
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request'
import { getPostEditorOptions } from '@/services/post.service'

export async function GET(request: Request) {
  const session = await requireAdminSession()
  if (session instanceof NextResponse) return session
  return NextResponse.json(await getPostEditorOptions(resolveAdminBrandFromRequest(request)), {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
