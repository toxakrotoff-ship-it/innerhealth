import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { editorFields } from './post-editor-fields'
import { postAuthor, resolvePostSeo } from './post-seo'
import { buildNewsArticleGeoStructuredData } from './schema-org'

vi.mock('server-only', () => ({}))

const brand = 'Inner Health'
const post = { title: 'Пятый вкус', excerpt: 'Короткий анонс', content: '<p>Как распознать умами?</p>' }

describe('post metadata', () => {
  it('keeps automatic values live and removes repeated brand suffixes', () => {
    expect(resolvePostSeo({ ...post, title: 'Пятый вкус | Inner Health' }, brand))
      .toEqual({ title: 'Пятый вкус', fullTitle: 'Пятый вкус | Inner Health', description: post.excerpt })
    expect(resolvePostSeo({ ...post, excerpt: '', seoDescription: '  ' }, brand).description)
      .toBe('Как распознать умами?')
  })
  it('keeps overrides separate from editorial fields', () => {
    const seo = resolvePostSeo({ ...post, seoTitle: 'Что такое умами', seoDescription: 'Отдельное описание' }, brand)
    expect(seo.fullTitle).toBe('Что такое умами | Inner Health')
    expect(seo.description).toBe('Отдельное описание')
    expect(post.title).toBe('Пятый вкус')
  })
  it('does not accept unsafe profile links or duplicate products', () => {
    const schema = z.object(editorFields)
    expect(schema.safeParse({ authorUrl: 'javascript:alert(1)' }).success).toBe(false)
    expect(schema.safeParse({ productIds: ['a', 'a'] }).success).toBe(false)
    expect(schema.parse({ seoTitle: '  ', productIds: [] })).toEqual({ seoTitle: null, productIds: [] })
  })
  it.each(['article', 'news'])('shares descriptions and credits in the %s graph', type => {
    const author = postAuthor({ authorName: 'Test', authorRole: 'Редактор' }, brand, 'https://example.org')
    const seo = resolvePostSeo(post, brand)
    const graph = buildNewsArticleGeoStructuredData({
      settings: {}, author, canonicalUrl: 'https://example.org/test', siteOrigin: 'https://example.org',
      post: { ...seo, type, createdAt: new Date(), updatedAt: new Date(), previewImage: null },
      articleBodyPlain: 'Текст',
    })['@graph'] as Record<string, unknown>[]
    expect(graph.map(item => item.description)).toEqual([seo.description, seo.description])
    expect(graph[1]).toMatchObject({ headline: seo.title, author: { '@type': 'Person', name: 'Test', jobTitle: 'Редактор' } })
    expect(graph[1]).not.toHaveProperty('publishingPrinciples')
    expect(postAuthor({}, brand, 'https://example.org')['@type']).toBe('Organization')
  })
})
