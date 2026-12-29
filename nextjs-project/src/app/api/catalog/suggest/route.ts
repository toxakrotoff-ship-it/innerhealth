import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import * as productService from '@/services/product.service';
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request';
import { parseCatalogSearchParams } from '@/lib/catalog-list-path';
import { CATALOG_QUERY_LIMIT } from '@/lib/catalog-search';

const querySchema = z.object({
  q: z.string().trim().min(1).max(CATALOG_QUERY_LIMIT),
  limit: z.coerce.number().int().min(1).max(10).optional(),
});

export async function GET(request: NextRequest) {
  const brandId = resolveBrandOrDefaultFromRequest(request);
  const { searchParams } = new URL(request.url);
  const parsed = querySchema.safeParse({
    q: searchParams.get('q') ?? '',
    limit: searchParams.get('limit') ?? undefined,
  });

  if (!parsed.success) {
    return NextResponse.json({ error: 'Некорректный поисковый запрос' }, { status: 400 });
  }

  const { brands, minPrice, maxPrice, promoOnly, sort } = parseCatalogSearchParams({
    brand: searchParams.get('brandFilter') ?? undefined,
    minPrice: searchParams.get('minPrice') ?? undefined,
    maxPrice: searchParams.get('maxPrice') ?? undefined,
    promo: searchParams.get('promo') ?? undefined,
    sort: searchParams.get('sort') ?? undefined,
  });
  const suggestions = await productService.suggestProducts(
    parsed.data.q,
    parsed.data.limit ?? 8,
    brandId,
    { brands, minPrice, maxPrice, promoOnly, sort }
  );
  return NextResponse.json(suggestions);
}
