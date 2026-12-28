import { describe, expect, it, vi } from 'vitest'
import { productSectionHtml } from './product-section-html'
import { postDescriptionFromContent } from './tiptap-plain-text'

vi.mock('server-only', () => ({}))

describe('Inner search markup', () => {
  it('keeps attributes, nested text, other headings and escaped tags', () => {
    expect(productSectionHtml('<H1 id="a"><strong>Бульон</strong></H1><h3>&lt;h1&gt;</h3>'))
      .toBe('<h2 id="a"><strong>Бульон</strong></h2><h3>&lt;h1&gt;</h3>')
  })

  it('skips a repeated title, standalone links and a short subtitle', () => {
    const lead = 'Как приготовить говяжий бульон и добавить его в любимый суп.'
    const content = ['Текст', 'https://example.com/', 'Введение', lead, 'Далее'].map(text => ({
      type: 'paragraph', content: [{ type: 'text', text }],
    }))
    expect(postDescriptionFromContent({ type: 'doc', content }, 'Текст')).toBe(lead)
  })

  it('prefers a complete sentence or cuts at a word boundary', () => {
    const sentence = 'Проба '.repeat(16).trim() + '.'
    expect(postDescriptionFromContent(sentence + ' ' + sentence, '')).toBe(sentence)
    const excerpt = postDescriptionFromContent('<p>' + 'Бульон '.repeat(42) + '</p>', '')
    expect(excerpt).toMatch(/Бульон…$/)
    expect(excerpt.length).toBeLessThanOrEqual(160)
  })

  it('separates a repeated heading and the first paragraph across leaf hard breaks', () => {
    const lead = 'Запечённая тыква даёт сладость, имбирь — лёгкую остроту, а бульон объединяет вкус.'
    const nodes = [
      { type: 'text', text: 'Тыквенный суп' },
      { type: 'hardBreak' },
      { type: 'hardBreak' },
      { type: 'text', text: lead },
    ]
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: nodes }] }
    expect(postDescriptionFromContent(doc, 'Тыквенный суп')).toBe(lead)
  })

  it('falls back to the post title for an empty document', () => {
    expect(postDescriptionFromContent(null, 'Рецепт')).toBe('Рецепт')
  })
})
