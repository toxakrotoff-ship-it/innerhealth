import { expect, test } from '@playwright/test'

test('wholesale images load when the image CDN is unavailable', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await page.route('**/_next/image?**', (route) => {
    const url = new URL(route.request().url())
    return url.origin === origin ? route.continue() : route.abort()
  })
  await page.goto('/b2b/catalog')
  const catalog = page.locator('.ih-wholesale')
  await expect(catalog.locator('.model image')).toHaveCount(1)
  const first = catalog.locator('button.product').first()
  await expect(first.locator('.thumb image, img.thumb')).toHaveCount(1)
  // SVG <image> keeps its dimensions on failure. Decode its URL via the portable HTML image API.
  const images = catalog.locator('.mast image, .mast img, .product image, .product img')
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
  await catalog.locator('#detail img.big').evaluate((image: HTMLImageElement) => image.decode())
})
