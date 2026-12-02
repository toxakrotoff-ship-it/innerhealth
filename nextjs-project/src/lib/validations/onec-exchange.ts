import { z } from 'zod'
import { BRAND_IDS } from '@/lib/brand/brand'

export const onecListQuerySchema = z.object({
  brand: z.enum(BRAND_IDS).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
})

export const onecProductLinkSchema = z.object({
  productId: z.string().trim().min(1).max(128),
  externalId: z.string().trim().min(1).max(128),
}).strict()

export const onecEventsQuerySchema = onecListQuerySchema.extend({
  status: z.enum(['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED']).optional(),
  orderNumber: z.coerce.number().int().min(1).max(2147483647).optional(),
})

export const onecRetrySchema = z.object({
  expectedAttemptCount: z.number().int().min(0),
}).strict()
