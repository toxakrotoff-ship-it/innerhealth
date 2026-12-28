import { z } from 'zod'

const optionalText = (limit: number) => z.string().trim().max(limit)
  .transform(value => value || null).nullish()

export const editorFields = {
  seoTitle: optionalText(180),
  seoDescription: optionalText(320),
  authorName: optionalText(120),
  authorRole: optionalText(160),
  authorUrl: z.union([z.string().trim().url().regex(/^https:\/\//i), z.literal('')])
    .transform(value => value || null).nullish(),
  productIds: z.array(z.string().min(1)).max(30)
    .refine(ids => new Set(ids).size === ids.length, 'Товар указан дважды').optional(),
}

export class PostInputError extends Error {}
