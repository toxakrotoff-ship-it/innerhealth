import { postDescriptionFromContent } from './tiptap-plain-text'
import { stripHtmlToPlainText } from './plain-text'

export interface PostSeoSource {
  title: string
  excerpt?: string | null
  content: unknown
  seoTitle?: string | null
  seoDescription?: string | null
}

export function resolvePostSeo(post: PostSeoSource, brand: string) {
  const clean = (value?: string | null) => stripHtmlToPlainText(value ?? '').trim()
  const headline = clean(post.title)
  const suffix = ' | ' + brand
  const withoutSuffix = (s: string) => s.toLowerCase().endsWith(suffix.toLowerCase())
    ? s.slice(0, -suffix.length).trim()
    : s
  // Keep complete phrases. A short first clause by itself can lose the subject.
  const base = withoutSuffix(headline)
  const first = base.split(/\s+[—–]\s+|:\s+/)[0]
  const automaticTitle = base.length + suffix.length > 70 && first.length >= 32 ? first : base
  const title = withoutSuffix(clean(post.seoTitle)) || automaticTitle
  const excerpt = clean(post.excerpt)
  const lead = postDescriptionFromContent(post.content, headline)
  const auto = excerpt && excerpt.toLowerCase() !== headline.toLowerCase() ? excerpt : lead
  const description = clean(post.seoDescription) || (auto.length <= 160 ? auto : postDescriptionFromContent(auto, headline))
  return { title, fullTitle: title + suffix, description }
}

export function postAuthor(post: {
  authorName?: string | null
  authorRole?: string | null
  authorUrl?: string | null
}, siteTitle: string, siteUrl: string) {
  const name = post.authorName?.trim()
  return name
    ? { '@type': 'Person', name, url: post.authorUrl || undefined, jobTitle: post.authorRole || undefined }
    : { '@type': 'Organization', name: siteTitle, url: siteUrl, jobTitle: undefined }
}
