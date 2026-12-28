'use client'

import { useEffect, useState } from 'react'
import { useAdminBrand } from '@/app/admin/context/admin-brand'
import { getBrandSiteConfig, getBrandSiteUrl } from '@/lib/brand/site-branding'
import { slugify } from '@/lib/slugify'
import { getPostPathByType } from '@/lib/post-url'
import { resolvePostSeo, type PostSeoSource } from '@/lib/post-seo'

export const emptySearchFields = {
  seoTitle: '', seoDescription: '', authorName: '', authorRole: '', authorUrl: '', productIds: [] as string[],
}
export type SearchFields = typeof emptySearchFields

type Options = {
  products: { id: string; title: string }[]
  posts: { id: string; title: string; description: string }[]
}

type Props = {
  id?: string
  data: PostSeoSource & SearchFields & { slug: string; type: string }
  change: (fields: Partial<SearchFields>) => void
}

export function PostSearchPanel({ id, data, change }: Props) {
  const brand = useAdminBrand()
  const site = getBrandSiteConfig(brand)
  const [options, setOptions] = useState<Options>()
  const [failed, setFailed] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    fetch(`/api/admin/posts/editor-options?brand=${brand}`, { signal: abort.signal })
      .then(response => {
        if (!response.ok) throw new Error()
        return response.json()
      })
      .then(setOptions)
      .catch(() => { if (!abort.signal.aborted) setFailed(true) })
    return () => abort.abort()
  }, [brand])

  const seo = resolvePostSeo(data, site.title)
  const automatic = resolvePostSeo({ ...data, seoTitle: '', seoDescription: '' }, site.title)
  const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, ' ').trim()
  const duplicate = (key: 'title' | 'description') => seo[key] && options?.posts.some(
    post => post.id !== id && normalize(post[key]) === normalize(seo[key])
  )
  const slug = data.slug.trim() || (data.title.trim() ? slugify(data.title) : '…')
  const path = getPostPathByType(data.type, brand === 'sprint-power' && !slug.startsWith('sp-') ? 'sp-' + slug : slug)
  const matches = options?.products.filter(p => !data.productIds.includes(p.id) &&
    normalize(p.title).includes(normalize(query))) ?? []
  const move = (index: number, offset: number) => {
    const productIds = data.productIds.slice()
    productIds.splice(index + offset, 0, ...productIds.splice(index, 1))
    change({ productIds })
  }

  return (
    <section className="space-y-5 rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-800">
      <div>
        <h2 className="text-lg font-semibold">Поиск и соцсети</h2>
        <p className="mt-1 text-gray-600">Пустые поля заполняются автоматически. Название бренда добавится в конце Title.</p>
      </div>
      {failed && <p role="alert">Не удалось загрузить товары и проверить дубли. Обновите страницу.</p>}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4">
          <label className="block">SEO Title
            <input className="form-input mt-1 w-full" maxLength={180} placeholder={automatic.title}
              value={data.seoTitle} onChange={e => change({ seoTitle: e.target.value })} />
          </label>
          <p className="text-xs text-gray-600">{seo.title ? seo.fullTitle.length : 0} знаков с брендом
            {seo.fullTitle.length > 70 && ' · Заголовок может обрезаться'}
            {duplicate('title') && <strong className="text-amber-800"> · Такой заголовок уже есть</strong>}
          </p>
          <label className="block">Meta description
            <textarea className="form-input mt-1 w-full" rows={4} maxLength={320} placeholder={automatic.description}
              value={data.seoDescription} onChange={e => change({ seoDescription: e.target.value })} />
          </label>
          <p className="text-xs text-gray-600">{seo.description.length} знаков
            {seo.description.length > 160 && ' · Описание может обрезаться'}
            {duplicate('description') && <strong className="text-amber-800"> · Такое описание уже есть</strong>}
          </p>
          <button type="button" className="text-blue-700 underline" onClick={() => change({ seoTitle: '', seoDescription: '' })}>
            Вернуть автоматические значения
          </button>
        </div>
        <div className="min-w-0 self-start rounded-lg bg-slate-50 p-4 [overflow-wrap:anywhere]">
          <p className="mb-4 text-xs font-medium text-gray-500">Пример в поиске</p>
          <p className="text-xs text-green-800">{getBrandSiteUrl(brand)}{path}</p>
          <p className="my-1 text-lg text-blue-800">{seo.title ? seo.fullTitle : 'Заголовок публикации'}</p>
          <p>{seo.description || 'Добавьте анонс или текст публикации'}</p>
        </div>
      </div>
      <fieldset className="space-y-3 border-t pt-4">
        <legend className="pr-3 font-semibold">Автор</legend>
        <p>Без имени автором указан {site.title}. Указывайте только подтверждённые данные.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <label>Имя и фамилия
            <input className="form-input mt-1 w-full" maxLength={120} value={data.authorName}
              onChange={e => change({ authorName: e.target.value })} />
          </label>
          <label>Роль или должность
            <input className="form-input mt-1 w-full" maxLength={160} disabled={!data.authorName.trim()}
              value={data.authorRole} onChange={e => change({ authorRole: e.target.value })} />
          </label>
        </div>
        <label className="block">Ссылка на профиль
          <input className="form-input mt-1 w-full" type="url" pattern="https://.+" placeholder="https://"
            disabled={!data.authorName.trim()} value={data.authorUrl} onChange={e => change({ authorUrl: e.target.value })} />
        </label>
      </fieldset>
      <details className="border-t pt-4">
        <summary className="cursor-pointer font-semibold">Связанные товары · {data.productIds.length}</summary>
        <p className="my-3 text-gray-600">Видны только в редакторе. Можно выбрать до 30 товаров.</p>
        {options && data.productIds.map((productId, i) => (
          <div key={productId} className="flex flex-wrap items-center gap-3 border-b py-2">
            <span className="flex-1">{options.products.find(p => p.id === productId)?.title || 'Товар недоступен'}</span>
            <button type="button" aria-label="Выше" disabled={!i} onClick={() => move(i, -1)}>↑</button>
            <button type="button" aria-label="Ниже" disabled={i === data.productIds.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button type="button" onClick={() => change({ productIds: data.productIds.filter(x => x !== productId) })}>Убрать</button>
          </div>
        ))}
        <input className="form-input my-3 w-full" type="search" aria-label="Найти товар" placeholder="Найти товар"
          value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }} />
        <div className="max-h-52 overflow-auto">
          {options && !matches.length && 'Нет подходящих товаров'}
          {matches.map(p => <button key={p.id} type="button" className="block w-full p-2 text-left hover:bg-slate-50"
            disabled={data.productIds.length >= 30} onClick={() => change({ productIds: [...data.productIds, p.id] })}>+ {p.title}</button>)}
        </div>
      </details>
    </section>
  )
}
