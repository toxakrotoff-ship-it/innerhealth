import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-auth/middleware', () => ({
  withAuth: (handler: typeof import('./proxy').default) => handler,
}))

describe('PVZ CDN CSP', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('allows browser fetches to the configured CDN origin', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NEXT_PUBLIC_CDN_URL', 'https://cdn.example.test')
    const { default: proxy } = await import('./proxy')
    const response = await proxy(new Request('https://innerhealth.ru/cart') as never)
    const connect = response?.headers.get('Content-Security-Policy')?.split('; ').find(value => value.startsWith('connect-src'))
    expect(connect).toContain('https://cdn.example.test')
  })
})

describe('applyRedirectIfMatched', () => {
  const originalNodeEnv = process.env.NODE_ENV
  const fetchMock = vi.fn()

  beforeEach(() => {
    process.env.NODE_ENV = 'production'
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('preserves exact 302 redirects from redirect-check for SEO redirects', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          destination: '/catalog/nutrienty',
          statusCode: 302,
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      )
    )

    const { applyRedirectIfMatched } = await import('./proxy')
    const response = await applyRedirectIfMatched(
      new Request('https://innerhealth.ru/nutrienty')
    )

    expect(response?.status).toBe(302)
    expect(response?.headers.get('location')).toBe('https://innerhealth.ru/catalog/nutrienty')
  })

  it('preserves exact 301 redirects from redirect-check for permanent SEO redirects', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          destination: '/catalog/collagen',
          statusCode: 301,
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }
      )
    )

    const { applyRedirectIfMatched } = await import('./proxy')
    const response = await applyRedirectIfMatched(
      new Request('https://innerhealth.ru/collagen')
    )

    expect(response?.status).toBe(301)
    expect(response?.headers.get('location')).toBe('https://innerhealth.ru/catalog/collagen')
  })

  it.each([
    ['innerhealth.ru', 'inner'],
    ['sprintpower.ru', 'sprint-power'],
  ])('scopes the internal legacy lookup to %s behind the reverse proxy', async (host, brand) => {
    const { applyRedirectIfMatched } = await import('./proxy')
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
    await applyRedirectIfMatched(new Request('http://app:3000/o_nas', {
      headers: { 'x-forwarded-host': host, 'x-brand': 'inner' },
    }))
    expect(fetchMock).toHaveBeenCalledWith('http://app:3000/api/redirect-check?path=%2Fo_nas', {
      cache: 'no-store', headers: { 'x-brand': brand },
    })
  })
})

describe('admin brand propagation', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('ADMIN_SECRET_PATH', 'manage')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it.each(['inner', 'sprint-power'])('renders the URL brand %s despite conflicting proxy headers and cookies', async (brand) => {
    const otherBrand = brand === 'inner' ? 'sprint-power' : 'inner'
    const { default: proxy } = await import('./proxy')
    const response = await proxy(new Request(`https://sprintpower.ru/manage/${brand}/catalog?tab=products`, {
      headers: { 'x-brand': otherBrand, 'x-admin-url-brand': otherBrand, cookie: `ih_admin_brand=${otherBrand}`, 'x-request-id': 'preserved' },
    }) as never)

    expect(response?.headers.get('x-middleware-rewrite')).toBe('https://sprintpower.ru/admin/catalog?tab=products')
    expect(response?.headers.get('x-middleware-request-x-brand')).toBe(brand)
    expect(response?.headers.get('x-middleware-request-x-admin-url-brand')).toBe(brand)
    expect(response?.headers.get('x-middleware-request-x-request-id')).toBe('preserved')
    expect(response?.cookies.get('ih_admin_brand')?.value).toBe(brand)
  })

  it.each([
    ['admin', 'inner'], ['admin', 'sprint-power'], ['manage', 'inner'], ['manage', 'sprint-power'],
  ])('preserves the URL brand through both rewrite passes at /%s/%s', async (prefix, brand) => {
    vi.stubEnv('ADMIN_SECRET_PATH', prefix)
    const { default: proxy } = await import('./proxy')
    const otherBrand = brand === 'inner' ? 'sprint-power' : 'inner'
    const forwarded = new Headers({ cookie: `ih_admin_brand=${otherBrand}`, 'x-brand': otherBrand })
    function applyOverrides(response: Response) {
      for (const name of (response.headers.get('x-middleware-override-headers') ?? '').split(',')) {
        if (!name.trim()) continue
        const value = response.headers.get(`x-middleware-request-${name.trim()}`)
        if (value !== null) forwarded.set(name.trim(), value)
      }
    }
    const scoped = await proxy(new Request(`https://innerhealth.ru/${prefix}/${brand}/integrations/onec`, { headers: forwarded }) as never)
    applyOverrides(scoped!)
    const canonical = await proxy(new Request('https://innerhealth.ru/admin/integrations/onec', { headers: forwarded }) as never)
    applyOverrides(canonical!)
    expect(forwarded.get('x-brand')).toBe(brand)
    expect(forwarded.get('x-admin-url-brand')).toBe(brand)
  })

  it.each(['/manage', '/manage/catalog', '/api/admin/products'])('retains switched brand on unscoped navigation/API at %s', async (path) => {
    const { default: proxy } = await import('./proxy')
    const response = await proxy(new Request(`https://sprintpower.ru${path}`, {
      headers: { 'x-brand': 'sprint-power', cookie: 'ih_admin_brand=inner' },
    }) as never)

    expect(response?.headers.get('x-middleware-request-x-brand')).toBe('inner')
  })

  it('does not apply the admin cookie to storefront requests', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const { default: proxy } = await import('./proxy')
    const response = await proxy(new Request('https://sprintpower.ru/catalog', {
      headers: { 'x-brand': 'sprint-power', cookie: 'ih_admin_brand=inner' },
    }) as never)

    expect(response?.headers.get('x-middleware-request-x-brand')).toBeNull()
  })
})
