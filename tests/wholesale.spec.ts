import { expect, test } from '@playwright/test'

test('wholesale images load when the image CDN is unavailable', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const blocked = new Set<string>()
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin && (url.pathname === '/_next/image' || url.pathname.startsWith('/wholesale/'))) {
      blocked.add(url.searchParams.get('url') ?? url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  await page.goto('/b2b/catalog')
  const catalog = page.locator('.ih-wholesale')
  await expect(catalog.locator('.model image')).toHaveCount(1)
  const first = catalog.locator('button.product').first()
  await expect(first.locator('.thumb image, img.thumb')).toHaveCount(1)
  // SVG <image> keeps its dimensions on failure. Decode its URL via the portable HTML image API.
  const images = catalog.locator('.mast image, .mast img, .product image, .product img')
  const photos = catalog.locator('.mast img, .product img')
  await photos.evaluateAll((nodes: HTMLImageElement[]) => nodes.forEach((img) => { img.loading = 'eager' }))
  await expect.poll(() => photos.evaluateAll((nodes: HTMLImageElement[]) =>
    nodes.every((img) => img.complete && img.naturalWidth > 0),
  )).toBe(true)
  const cdnEnabled = await page.locator('script[src*="/_next/static/"]').evaluateAll((scripts) =>
    scripts.some((script) => new URL((script as HTMLScriptElement).src).origin !== location.origin),
  )
  if (cdnEnabled) {
    expect(blocked).toContain('/wholesale/v37/model.png')
    expect(blocked).toContain('/wholesale/v37/base.png')
  }
  await images.evaluateAll(async (nodes) => {
    await Promise.all(nodes.map((node) => {
      const src = node instanceof HTMLImageElement ? node.currentSrc || node.src : node.getAttribute('href')
      if (!src || new URL(src, location.href).origin !== location.origin) {
        throw new Error(`Expected a storefront image, received ${src}`)
      }
      const image = new Image()
      image.src = src
      return image.decode()
    }))
  })
  await first.click()
  const photo = catalog.locator('#detail img.big')
  await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  expect(await photo.evaluate((img: HTMLImageElement) => new URL(img.currentSrc).origin)).toBe(origin)
})
