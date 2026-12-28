import { describe, expect, it, vi } from 'vitest'
import { POST } from './route'
import { GET, PUT } from './[id]/route'
import { GET as options } from './editor-options/route'
import { prisma } from '@/lib/prisma'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/require-admin', () => ({ requireAdminSession: async () => ({ user: { role: 'ADMIN' } }) }))

// Run only against a disposable local database prepared with prisma db push.
describe.skipIf(!process.env.DATABASE_URL?.startsWith('postgresql://localhost/ih_post_editor_test?host=/private/tmp/'))('post editor persistence', () => {
  it('round trips SEO and product order without touching publication text, dates or the other brand', async () => {
    const uid = crypto.randomUUID()
    const products = await Promise.all(['inner', 'inner', 'sprint-power'].map((brand, index) => {
      const slug = uid + index
      return prisma.product.create({ data: { tildaUid: slug, slug, title: slug, brand, price: 1, isDraft: false } })
    }))
    const req = (method: string, data?: unknown, brand = 'inner') =>
      new Request('http://localhost/api/admin/posts?brand=' + brand, { method, body: JSON.stringify(data) })
    const create = await POST(req('POST', {
      title: 'Тест', type: 'article', slug: uid, published: false, excerpt: 'Анонс',
      productIds: [products[0].id], seoTitle: 'Новый заголовок', authorName: 'Автор',
    }))
    expect(create.status).toBe(200)
    const post = await create.json()
    const ctx = { params: Promise.resolve({ id: post.id }) }
    const read = async () => (await GET(req('GET'), ctx)).json()
    expect((await read()).productIds).toEqual([products[0].id])
    expect((await GET(req('GET', undefined, 'sprint-power'), ctx)).status).toBe(404)
    expect((await PUT(req('PUT', { productIds: [products[2].id] }), ctx)).status).toBe(400)
    const productIds = [products[1].id, products[0].id]
    const save = await PUT(req('PUT', {
      productIds, seoTitle: null, seoDescription: 'Для поиска', authorRole: 'Редактор',
    }), ctx)
    expect(save.status).toBe(200)
    expect(await read()).toMatchObject({
      productIds, seoTitle: null, seoDescription: 'Для поиска', authorRole: 'Редактор',
      updatedAt: post.updatedAt, excerpt: post.excerpt, content: post.content, title: post.title,
    })
    const preview = await (await options(req('GET'))).json()
    expect(preview.posts.find((p: { id: string }) => p.id === post.id)).toMatchObject({ title: post.title, description: 'Для поиска' })
    expect(preview.products.map((p: { id: string }) => p.id)).not.toContain(products[2].id)
    expect((await PUT(req('PUT', { authorName: null, productIds: [] }), ctx)).status).toBe(200)
    expect(await read()).toMatchObject({ authorRole: null, productIds: [], updatedAt: post.updatedAt })
  })
})
