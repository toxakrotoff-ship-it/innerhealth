import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { AdminBrandProvider } from '@/app/admin/context/admin-brand'
import { EditNewsPageClient } from '../edit/[id]/EditNewsPageClient'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('./RichTextEditor', () => ({ RichTextEditor: () => null }))
vi.mock('./CoverImageDropzone', () => ({ CoverImageDropzone: () => null }))

it('previews overrides, warns of duplicates and submits only changed fields', async () => {
  const post = { id: 'a', title: 'Обед', slug: 'obed', type: 'article', published: true, productIds: [],
    content: { type: 'doc', content: [] }, excerpt: 'Исходный анонс' }
  const requests: unknown[] = []
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (init?.method === 'PUT') requests.push(JSON.parse(String(init.body)))
    return Response.json(String(input).includes('editor-options') ? {
      products: [{ id: 'first', title: 'Булгур' }],
      posts: [{ id: 'b', title: 'Рецепт', description: 'Другой анонс' }],
    } : post)
  })
  try {
    render(<AdminBrandProvider value="inner"><EditNewsPageClient postId="a" /></AdminBrandProvider>)
    expect(await screen.findByText('Обед | Inner Health')).toBeVisible()
    fireEvent.change(screen.getByLabelText('SEO Title'), { target: { value: 'Рецепт' } })
    expect(await screen.findByText(/Такой заголовок уже есть/)).toBeVisible()
    fireEvent.click(screen.getByText('Вернуть автоматические значения'))
    expect(screen.getByText('Обед | Inner Health')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Meta description'), { target: { value: 'Новое описание' } })
    fireEvent.change(screen.getByLabelText('Имя и фамилия'), { target: { value: 'Тест' } })
    fireEvent.click(screen.getByText(/Связанные товары/))
    fireEvent.click(await screen.findByText('+ Булгур'))
    fireEvent.click(screen.getByText('Сохранить изменения'))
    await waitFor(() => expect(requests).toEqual([{
      seoDescription: 'Новое описание', authorName: 'Тест', productIds: ['first'],
    }]))
  } finally { fetchMock.mockRestore() }
})
