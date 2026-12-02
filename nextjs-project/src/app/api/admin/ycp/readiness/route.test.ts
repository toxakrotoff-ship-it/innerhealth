import { describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'
const mocks = vi.hoisted(() => ({ admin: vi.fn(), readiness: vi.fn() }))
vi.mock('@/lib/require-admin', () => ({ requireAdminSession: mocks.admin }))
vi.mock('@/services/ycp-readiness.service', () => ({ getYcpReadiness: mocks.readiness }))
import { GET } from './route'

describe('admin YCP readiness route', () => {
  it('does not inspect or disclose server configuration without an admin session', async () => {
    vi.clearAllMocks()
    mocks.admin.mockResolvedValue(NextResponse.json({ error: 'Unauthorized' }, { status: 401 }))
    expect((await GET()).status).toBe(401)
    expect(mocks.readiness).not.toHaveBeenCalled()
  })
  it('returns uncached readiness for an authenticated administrator', async () => {
    mocks.admin.mockResolvedValue({ user: { role: 'ADMIN' } })
    mocks.readiness.mockResolvedValue({ readyForCabinetTest: false, storefronts: [] })
    const response = await GET()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ readyForCabinetTest: false })
  })
})
