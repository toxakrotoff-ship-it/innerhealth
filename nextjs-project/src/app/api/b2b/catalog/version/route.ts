import { NextResponse } from 'next/server'
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { prisma } from '@/lib/prisma'

export async function GET(request: Request) {
  if (resolveBrandOrDefaultFromRequest(request) !== 'inner') return new NextResponse(null, { status: 404 })
  const catalog = await prisma.wholesaleCatalog.findUniqueOrThrow({
    where: { brand: 'inner' },
    select: { version: true },
  })
  return NextResponse.json(catalog, { headers: { 'Cache-Control': 'no-store' } })
}
