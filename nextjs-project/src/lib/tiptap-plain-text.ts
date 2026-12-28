import 'server-only'

import { stripHtmlToPlainText } from '@/lib/plain-text'

interface TipTapNode {
  type?: string
  content?: TipTapNode[]
  text?: string
}

const DEFAULT_MAX_CHARS = 50_000

/**
 * Flattens TipTap/ProseMirror JSON to plain text with block boundaries for GEO / articleBody.
 */
export function extractPlainTextFromTipTap(root: unknown, maxChars: number = DEFAULT_MAX_CHARS): string {
  function fromNode(node: unknown): string {
    if (!node || typeof node !== 'object') return ''
    const n = node as TipTapNode
    if (n.type === 'text') return n.text ?? ''
    if (n.type === 'hardBreak') return '\n'
    if (!Array.isArray(n.content)) return ''

    const inner = n.content.map(fromNode).join('')

    switch (n.type) {
      case 'doc':
        return inner
      case 'paragraph':
      case 'heading':
      case 'blockquote':
        return inner.trim() ? `${inner.trim()}\n\n` : ''
      case 'listItem':
        return inner.trim() ? `• ${inner.trim()}\n` : ''
      case 'bulletList':
      case 'orderedList':
        return inner.trim() ? `${inner}\n` : ''
      case 'image':
        return ''
      default:
        return inner
    }
  }

  let parsed: unknown = root
  if (typeof root === 'string') {
    const t = root.trim()
    if (!t) return ''
    try {
      parsed = JSON.parse(t) as unknown
    } catch {
      return stripHtmlToPlainText(t, maxChars)
    }
  }

  if (!parsed || typeof parsed !== 'object') return ''

  const out = fromNode(parsed).replace(/\n{3,}/g, '\n\n').trim()
  if (out.length <= maxChars) return out
  return `${out.slice(0, maxChars - 1).trimEnd()}…`
}

/**
 * Normalizes stored post.content (TipTap doc JSON, JSON string, or HTML/plain string) to plain text.
 */
export function extractPlainTextFromPostContent(raw: unknown, maxChars: number = DEFAULT_MAX_CHARS): string {
  if (raw == null) return ''
  if (typeof raw === 'string') {
    const t = raw.trim()
    if (!t) return ''
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        return extractPlainTextFromTipTap(JSON.parse(t) as unknown, maxChars)
      } catch {
        return stripHtmlToPlainText(t, maxChars)
      }
    }
    return stripHtmlToPlainText(t, maxChars)
  }
  if (typeof raw === 'object') {
    const obj = raw as TipTapNode
    if (obj.type === 'doc') {
      return extractPlainTextFromTipTap(raw, maxChars)
    }
  }
  return ''
}

/** Use the first substantive paragraph when the editor left the excerpt blank. */
export function postDescriptionFromContent(content: unknown, title: string): string {
  const paragraphs = extractPlainTextFromPostContent(content)
    .split(/\n+/)
    .map(line => line.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim())
    .filter(line => line && line.toLowerCase() !== title.trim().toLowerCase() && !line.startsWith('•'))
  const lead = paragraphs.find(line => line.length >= 50) || paragraphs.join(' ') || title.trim()
  if (lead.length <= 160) return lead
  const prefix = lead.slice(0, 159)
  const end = Math.max(prefix.lastIndexOf('. '), prefix.lastIndexOf('? '), prefix.lastIndexOf('! '))
  if (end >= 60) return prefix.slice(0, end + 1)
  return prefix.replace(/\s+\S*$/, '').replace(/[,;:—–-]+$/, '').trimEnd() + '…'
}
