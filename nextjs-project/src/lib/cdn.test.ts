// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCdnFallbackScript } from './cdn-fallback'

const CDN = 'https://cdn.example.test'

async function loadCdnModules(cdnUrl: string) {
  vi.resetModules()
  vi.stubEnv('NEXT_PUBLIC_CDN_URL', cdnUrl)
  return import('./cdn')
}

afterEach(() => {
  vi.unstubAllEnvs()
})

it('keeps imported originals local to the optimizer when the CDN serves the optimized image', async () => {
  const { localStaticImageSrc } = await loadCdnModules(CDN)
  const file = '/_next/static/media/sprint-power-mockup.hash.png'
  expect(localStaticImageSrc(CDN + file)).toBe(file)
  expect(localStaticImageSrc(file)).toBe(file)
  expect(localStaticImageSrc('https://other.test' + file)).toBe('https://other.test' + file)
})

describe('toCdnUrl', () => {
  it('prefixes /uploads/* with the CDN origin and trims trailing slash', async () => {
    const { toCdnUrl } = await loadCdnModules(`${CDN}/`)
    expect(toCdnUrl('/uploads/products/a.png')).toBe(`${CDN}/uploads/products/a.png`)
  })

  it('serves public images for both brands and the wholesale catalog via CDN', async () => {
    const { toCdnUrl } = await loadCdnModules(CDN)
    for (const path of [
      '/hero-portrait.png?v=2',
      '/images/sprint-power/sprint-power-promo-hero.jpg',
      '/images/partners/logo.svg',
      '/wholesale/v37/base.png',
      '/wholesale/v37/img/0.webp',
    ]) {
      expect(toCdnUrl(path)).toBe(CDN + path)
    }
  })

  it('leaves other paths, external URLs and empty values untouched', async () => {
    const { toCdnUrl } = await loadCdnModules(CDN)
    expect(toCdnUrl('/wholesale/v37/deck.pdf')).toBe('/wholesale/v37/deck.pdf')
    expect(toCdnUrl('/api/image.png')).toBe('/api/image.png')
    expect(toCdnUrl(CDN + '/uploads/test.png')).toBe(CDN + '/uploads/test.png')
    expect(toCdnUrl('https://static.tildacdn.com/x.png')).toBe('https://static.tildacdn.com/x.png')
    expect(toCdnUrl(null)).toBeNull()
    expect(toCdnUrl(undefined)).toBeUndefined()
  })

  it('is a no-op when NEXT_PUBLIC_CDN_URL is empty', async () => {
    const { toCdnUrl } = await loadCdnModules('')
    expect(toCdnUrl('/uploads/a.png')).toBe('/uploads/a.png')
  })
})

describe('buildCdnFallbackScript', () => {
  const originalSetAttribute = Element.prototype.setAttribute
  const originalGetAttribute = Element.prototype.getAttribute
  const descriptors = [
    [HTMLScriptElement.prototype, 'src'],
    [HTMLLinkElement.prototype, 'href'],
    [HTMLImageElement.prototype, 'src'],
    [HTMLImageElement.prototype, 'srcset'],
    [HTMLSourceElement.prototype, 'srcset'],
  ] as const
  const saved = descriptors.map(([proto, prop]) => Object.getOwnPropertyDescriptor(proto, prop)!)
  const cleanup: (() => void)[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  afterEach(() => {
    window.dispatchEvent(new Event('load')) // disconnect the initial scan's MutationObserver
    for (const remove of cleanup.splice(0)) remove()
    vi.useRealTimers()
    Element.prototype.setAttribute = originalSetAttribute
    Element.prototype.getAttribute = originalGetAttribute
    descriptors.forEach(([proto, prop], i) => Object.defineProperty(proto, prop, saved[i]))
  })

  function run() {
    // Each run installs capture handlers on the shared jsdom window and document.
    const win = vi.spyOn(window, 'addEventListener')
    const doc = vi.spyOn(document, 'addEventListener')
    new Function(buildCdnFallbackScript(CDN))()
    for (const args of win.mock.calls) cleanup.push(() => window.removeEventListener(...args))
    for (const args of doc.mock.calls) cleanup.push(() => document.removeEventListener(...args))
    win.mockRestore()
    doc.mockRestore()
  }

  it('retries only the failed SVG image, keeping optimizer parameters and clipping', () => {
    run()
    const path = '/_next/image?url=%2Fwholesale%2Fv37%2Fmodel.png&w=828&q=75'
    document.body.innerHTML = `<svg><image clip-path="url(#mask)"/><image href="${CDN}/wholesale/v37/img/1.webp"/></svg>`
    const [model, other] = document.querySelectorAll('image')
    model.setAttribute('href', CDN + path)
    model.dispatchEvent(new Event('error'))
    expect(model.getAttribute('href')).toBe(path)
    expect(model.getAttribute('clip-path')).toBe('url(#mask)')
    expect(other.getAttribute('href')).toBe(CDN + '/wholesale/v37/img/1.webp')
    const changes = new MutationObserver(() => {})
    changes.observe(model, { attributes: true })
    model.dispatchEvent(new Event('error'))
    expect(changes.takeRecords()).toHaveLength(0)
    changes.disconnect()
  })

  it('rewrites existing and dynamic SVG images while CDN is disabled', () => {
    localStorage.setItem('ih_cdn_off', String(Date.now()))
    document.body.innerHTML = `<svg><image href="${CDN}/wholesale/v37/img/1.webp"/></svg>`
    run()
    const image = document.querySelector('image')!
    expect(image.getAttribute('href')).toBe('/wholesale/v37/img/1.webp')
    image.setAttribute('href', CDN + '/wholesale/v37/img/2.webp')
    expect(image.getAttribute('href')).toBe('/wholesale/v37/img/2.webp')
  })

  it('retries a failed CDN image from origin and disables CDN when the probe fails', () => {
    run()
    const img = document.createElement('img')
    img.setAttribute('src', `${CDN}/uploads/a.png?w=640`)
    img.setAttribute('srcset', `${CDN}/uploads/a.png?w=640 1x, ${CDN}/uploads/a.png?w=1080 2x`)
    document.body.appendChild(img)

    img.dispatchEvent(new Event('error'))

    expect(img.getAttribute('src')).toBe('/uploads/a.png?w=640')
    expect(img.getAttribute('srcset')).toBe('/uploads/a.png?w=640 1x, /uploads/a.png?w=1080 2x')
    expect(localStorage.getItem('ih_cdn_off')).toBeNull()

    vi.advanceTimersByTime(5000) // probe times out → CDN unreachable
    expect(localStorage.getItem('ih_cdn_off')).not.toBeNull()

    const chunk = document.createElement('script')
    chunk.src = `${CDN}/_next/static/chunks/x.js`
    document.head.appendChild(chunk)
    expect(document.head.querySelector('script[src="/_next/static/chunks/x.js"]')).toBe(chunk)
  })

  it('replaces a failed CDN script with an origin copy', () => {
    run()
    const script = document.createElement('script')
    script.setAttribute('src', `${CDN}/_next/static/chunks/a.js`)
    script.setAttribute('async', '')
    const onerror = vi.fn()
    script.addEventListener('error', onerror)
    document.head.appendChild(script)

    script.dispatchEvent(new Event('error'))

    // Turbopack не должен увидеть ошибку CDN-скрипта, иначе чанк реджектится до ретрая с origin.
    expect(onerror).not.toHaveBeenCalled()

    const scripts = document.head.querySelectorAll('script[src="/_next/static/chunks/a.js"]')
    expect(scripts).toHaveLength(1)
    // Turbopack читает getAttribute('src') у currentScript — должен видеть исходный CDN-URL.
    expect(scripts[0].getAttribute('src')).toBe(`${CDN}/_next/static/chunks/a.js`)
    expect(scripts[0].hasAttribute('async')).toBe(true)
    // Turbopack опознаёт чанк по script.src с префиксом CDN — геттер должен вернуть исходный URL.
    expect((scripts[0] as HTMLScriptElement).src).toBe(`${CDN}/_next/static/chunks/a.js`)
  })

  it('keeps the CDN URL visible via script.src for dynamically created chunks when CDN is off', () => {
    localStorage.setItem('ih_cdn_off', String(Date.now()))
    run()
    const chunk = document.createElement('script')
    chunk.src = `${CDN}/_next/static/chunks/b.js`
    document.head.appendChild(chunk)
    expect(document.head.querySelector('script[src="/_next/static/chunks/b.js"]')).toBe(chunk)
    expect(chunk.getAttribute('src')).toBe(`${CDN}/_next/static/chunks/b.js`)
    expect(chunk.src).toBe(`${CDN}/_next/static/chunks/b.js`)
  })

  it('fixes a failed CDN stylesheet in place, keeping its onload handler', () => {
    run()
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.setAttribute('href', `${CDN}/_next/static/chunks/a.css`)
    const onload = vi.fn()
    link.onload = onload
    document.head.appendChild(link)

    link.dispatchEvent(new Event('error'))

    expect(document.head.querySelector('link')).toBe(link)
    expect(link.getAttribute('href')).toBe('/_next/static/chunks/a.css')
    link.dispatchEvent(new Event('load'))
    expect(onload).toHaveBeenCalled()
  })

  it('rewrites existing CDN tags on start when CDN was disabled recently', () => {
    localStorage.setItem('ih_cdn_off', String(Date.now()))
    document.head.innerHTML = `<link rel="stylesheet" href="${CDN}/_next/static/chunks/a.css">`
    run()
    expect(document.head.querySelector('link')!.getAttribute('href')).toBe('/_next/static/chunks/a.css')
  })

  it('does not touch non-CDN resources', () => {
    run()
    const img = document.createElement('img')
    img.setAttribute('src', '/images/a.png')
    document.body.appendChild(img)
    img.dispatchEvent(new Event('error'))
    vi.advanceTimersByTime(10000)
    expect(img.getAttribute('src')).toBe('/images/a.png')
    expect(localStorage.getItem('ih_cdn_off')).toBeNull()
  })
})
