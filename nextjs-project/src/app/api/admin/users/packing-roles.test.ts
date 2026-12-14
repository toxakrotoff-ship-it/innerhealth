import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authOptions } from '@/lib/auth'
import { POST } from './route'
import { PATCH } from './[id]/route'
import { POST as register } from '@/app/api/auth/register/route'

const { auth, update, create, findUnique } = vi.hoisted(() => ({
  auth: vi.fn(), update: vi.fn(), create: vi.fn(), findUnique: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('next-auth', () => ({ getServerSession: auth }))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { update, create, findUnique } } }))
vi.mock('@/lib/two-factor', () => ({ consumeGrant: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), getClientIdentifier: () => 'local' }))
vi.mock('@/lib/security/public-email-domain', () => ({ validatePublicEmailDomain: () => ({ valid: true }) }))
vi.mock('@/services/email-verification.service', () => ({ issueEmailVerificationToken: () => ({ token: 'test' }) }))
vi.mock('@/lib/password', () => ({ hashPassword: () => 'hash' }))
vi.mock('@/lib/email', () => ({
  sendInitialPasswordLinkEmail: () => ({ ok: true }),
  sendEmailVerificationLinkEmail: () => ({ ok: true }),
  getBaseUrlForEmails: () => 'https://test.invalid',
}))
vi.mock('@/services/auth-tokens.service', () => ({ createSetInitialPasswordToken: () => ({ id: 'record' }) }))
vi.mock('@/services/partner.service', () => ({}))

const request = (body: unknown) => new Request('https://test.invalid', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})
const patch = (body: unknown, id = 'other') => PATCH(request(body), { params: Promise.resolve({ id }) })
const email = 'employee@example.org'

describe('Packing permissions in user management', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.mockResolvedValue({ user: { id: 'admin', role: 'ADMIN' } })
    findUnique.mockResolvedValue(null)
    for (const fn of [update, create]) {
      fn.mockImplementation(({ data }) => ({ id: 'other', email, ...data, createdAt: new Date() }))
    }
  })

  it('assigns the dedicated role or an explicit writer grant on creation', async () => {
    expect((await POST(request({ email, role: 'PACKER' }))).status).toBe(200)
    expect(create.mock.calls[0][0].data).toMatchObject({ role: 'PACKER', canPack: false })
    expect((await POST(request({ email, role: 'WRITER', canPack: true }))).status).toBe(200)
    expect(create.mock.calls[1][0].data).toMatchObject({ role: 'WRITER', canPack: true })
  })

  it.each(['USER', 'PARTNER', 'PACKER', 'ADMIN'])('rejects a separate grant for %s', async role => {
    expect((await POST(request({ email, role, canPack: true }))).status).toBe(400)
    expect((await patch({ role, canPack: true })).status).toBe(400)
    expect(update).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('constrains the update itself to a current writer and handles concurrent role changes', async () => {
    expect((await patch({ canPack: true })).status).toBe(200)
    expect(update.mock.calls[0][0]).toMatchObject({ where: { id: 'other', role: 'WRITER' }, data: { canPack: true } })
    update.mockRejectedValueOnce({ code: 'P2025' })
    expect((await patch({ canPack: true })).status).toBe(409)
  })

  it('resets packing and revokes outdated sessions upon role change', async () => {
    expect((await patch({ role: 'USER' })).status).toBe(200)
    expect(update.mock.calls[0][0].data).toMatchObject({ role: 'USER', canPack: false, sessionVersion: { increment: 1 } })
  })

  it('cannot change own privileges or edit staff while not an admin', async () => {
    expect((await patch({ role: 'PACKER' }, 'admin')).status).toBe(403)
    expect((await patch({ canPack: true }, 'admin')).status).toBe(403)
    for (const role of ['USER', 'PARTNER', 'WRITER', 'PACKER']) {
      auth.mockResolvedValue({ user: { role, id: 'other' } })
      expect((await patch({ canPack: true })).status).toBe(403)
      expect((await POST(request({ role: 'PACKER', email }))).status).toBe(403)
    }
    expect(update).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('uses current DB permissions even in an open session and rejects stale roles', async () => {
    const check = (role: string) => authOptions.callbacks.session({
      token: { role, id: 'other', sessionVersion: 4 }, session: { user: {} },
    })
    findUnique.mockResolvedValue({ role: 'WRITER', canPack: true, sessionVersion: 4 })
    expect((await check('WRITER')).user.canPack).toBe(true)
    findUnique.mockResolvedValue({ role: 'WRITER', canPack: false, sessionVersion: 4 })
    expect((await check('WRITER')).user.canPack).toBe(false)
    expect((await check('ADMIN')).user).toBeNull()
    findUnique.mockResolvedValue({ role: 'WRITER', canPack: true, sessionVersion: 5 })
    expect((await check('WRITER')).user).toBeNull()
    for (const role of ['PARTNER', 'USER']) {
      findUnique.mockResolvedValue({ role, canPack: true, sessionVersion: 4 })
      expect((await check(role)).user.canPack).toBe(false)
    }
  })

  it('does not expose any staff grant through public registration', async () => {
    const response = await register(request({ email, password: 'password123', role: 'PACKER', canPack: true }))
    expect(response.status).toBe(201)
    expect(create.mock.calls[0][0].data).toMatchObject({ role: 'USER', canPack: false })
  })
})
