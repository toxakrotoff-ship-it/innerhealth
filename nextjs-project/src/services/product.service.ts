import 'server-only';
import { Prisma } from '@prisma/client';
import { cache } from 'react';
import { searchCatalog } from '@/lib/catalog-search';
import { prisma } from '@/lib/prisma';
import type { BrandId } from '@/lib/brand/brand';
import { resolveDbBrand } from '@/lib/brand/brand-db';
import {
  isSprintPowerBrand,
  normalizeProductBrandForScope,
  productBelongsToBrandScope,
  SPRINT_POWER_PRODUCT_BRAND,
} from '@/lib/brand/brand-scope';
import {
  applyPersistedCatalogOrder,
  parsePersistedCatalogOrder,
} from '@/lib/persisted-catalog-order';
import type { ProductVariantForListing } from '@/lib/product-grouping';

/** Select only fields needed for admin list — do NOT fetch photos Json or long text. */
const adminListSelect = {
  id: true,
  tildaUid: true,
  slug: true,
  title: true,
  brand: true,
  sku: true,
  quantity: true,
  price: true,
  priceOld: true,
  photo: true,
  category: true,
  createdAt: true,
  isDraft: true,
  categories: {
    select: {
      categoryId: true,
      sortOrder: true,
      category: { select: { id: true, title: true, slug: true } },
    },
  },
} as const;

const GLOBAL_CATALOG_ORDER_KEY_PREFIX = 'catalog-global-product-order';

function getGlobalCatalogOrderStorageKey(brandId?: BrandId | null): string {
  return `${GLOBAL_CATALOG_ORDER_KEY_PREFIX}:${resolveDbBrand(brandId)}`;
}

async function getPersistedGlobalCatalogOrderIds(brandId?: BrandId | null): Promise<string[]> {
  const row = await prisma.siteSetting.findUnique({
    where: { key: getGlobalCatalogOrderStorageKey(brandId) },
    select: { value: true },
  });
  return parsePersistedCatalogOrder(row?.value);
}

export async function saveGlobalCatalogOrder(
  orderedProductIds: readonly string[],
  brandId?: BrandId | null
): Promise<void> {
  const deduplicated = Array.from(new Set(orderedProductIds));
  await prisma.siteSetting.upsert({
    where: { key: getGlobalCatalogOrderStorageKey(brandId) },
    create: {
      key: getGlobalCatalogOrderStorageKey(brandId),
      value: JSON.stringify(deduplicated),
    },
    update: {
      value: JSON.stringify(deduplicated),
    },
  });
}

/** Get product by id with categories (for admin edit form). */
export async function getProductById(id: string, brandId?: BrandId | null) {
  const product = await prisma.product.findUnique({
    where: { id },
    include: { categories: true },
  });
  if (!product) return null;
  if (!productBelongsToBrandScope(product.brand, brandId)) return null;
  return product;
}

/** Get all products with categories for admin list (no photos Json, no long text). */
export async function getProductsWithCategories(brandId?: BrandId | null) {
  const where: Prisma.ProductWhereInput | undefined = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] };
  const products = await prisma.product.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    select: adminListSelect,
  });
  const persistedOrderIds = await getPersistedGlobalCatalogOrderIds(brandId);
  return applyPersistedCatalogOrder(products, persistedOrderIds);
}

/** Fields for catalog/home product cards — no photos JSON to reduce payload (use `photo` for image). */
export const productCardSelect = {
  id: true,
  parentUid: true,
  title: true,
  brand: true,
  sku: true,
  weight: true,
  price: true,
  priceOld: true,
  quantity: true,
  photo: true,
  slug: true,
  isPromoEligible: true,
  discountPrice: true,
  isPreorderEnabled: true,
  isFeaturedInNewArrivals: true,
  isPartner: true,
} as const;

const promotionListingProductSelect = Prisma.validator<Prisma.ProductSelect>()({
  ...productCardSelect,
  photos: true,
  isDraft: true,
});

export interface CatalogQueryOptions {
  page: number;
  pageSize: number;
  q?: string;
  brands?: string[];
  minPrice?: number;
  maxPrice?: number;
  promoOnly?: boolean;
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'name_asc';
  brandId?: BrandId | null;
}

const sprintCatalogProductSelect = Prisma.validator<Prisma.ProductSelect>()({
  ...productCardSelect,
  categories: {
    orderBy: [{ sortOrder: 'asc' }],
    take: 1,
    select: { category: { select: { slug: true } } },
  },
});

type CatalogProductRow = ProductVariantForListing & {
  readonly isFeaturedInNewArrivals: boolean;
};

type CatalogProductDbRow = Prisma.ProductGetPayload<{ select: typeof productCardSelect }>;
type SprintCatalogProductDbRow = Prisma.ProductGetPayload<{ select: typeof sprintCatalogProductSelect }>;

function attachPrimaryCategorySlug(rows: readonly SprintCatalogProductDbRow[]): CatalogProductRow[] {
  return rows.map((row) => {
    const primaryCategorySlug = row.categories[0]?.category?.slug ?? null;
    const { categories, ...rest } = row;
    void categories;
    return { ...(rest as CatalogProductDbRow), primaryCategorySlug };
  });
}

function buildCatalogOrderBy(sort: CatalogQueryOptions['sort']): Prisma.ProductOrderByWithRelationInput[] {
  if (sort === 'price_asc') return [{ price: 'asc' }, { createdAt: 'desc' }];
  if (sort === 'price_desc') return [{ price: 'desc' }, { createdAt: 'desc' }];
  if (sort === 'name_asc') return [{ title: 'asc' }, { createdAt: 'desc' }];
  return [{ createdAt: 'desc' }];
}

function buildCatalogWhere(options: Omit<CatalogQueryOptions, 'page' | 'pageSize'>): Prisma.ProductWhereInput {
  const andClauses: Prisma.ProductWhereInput[] = [];

  if (isSprintPowerBrand(options.brandId)) {
    andClauses.push({ brand: SPRINT_POWER_PRODUCT_BRAND });
  } else {
    andClauses.push({ OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] });
  }

  if (options.brands && options.brands.length > 0) {
    andClauses.push({ brand: { in: options.brands } });
  }

  if (options.minPrice != null || options.maxPrice != null) {
    andClauses.push({
      price: {
      gte: options.minPrice ?? undefined,
      lte: options.maxPrice ?? undefined,
      },
    });
  }

  if (options.promoOnly) {
    andClauses.push({ priceOld: { not: null } });
  }

  return { isDraft: false, AND: andClauses };
}

type SearchFilters = Omit<CatalogQueryOptions, 'page' | 'pageSize' | 'q' | 'brandId'>;

// The two small storefronts fit in a single narrow projection. Share it between
// metadata and results within one render, never across requests or brands.
const loadSearchRows = cache(async (
  brandId: BrandId, brands: string, minPrice?: number, maxPrice?: number,
  promoOnly?: boolean, sort?: CatalogQueryOptions['sort']
) => prisma.product.findMany({
  where: buildCatalogWhere({
    brandId, brands: brands ? brands.split(',') : [], minPrice, maxPrice, promoOnly,
  }),
  orderBy: buildCatalogOrderBy(sort),
  select: {
    id: true, title: true, sku: true, slug: true, seoTitle: true,
    price: true, quantity: true, isPreorderEnabled: true,
  },
}));

async function findCatalogMatches(query: string, brandId: BrandId | null | undefined, filters: SearchFilters) {
  const rows = await loadSearchRows(
    resolveDbBrand(brandId), filters.brands?.join(',') ?? '', filters.minPrice,
    filters.maxPrice, filters.promoOnly, filters.sort
  );
  return searchCatalog(rows, query, !!filters.sort && filters.sort !== 'newest');
}

function buildPromotionProductsWhere(brandId?: BrandId | null): Prisma.ProductWhereInput {
  const brandWhere: Prisma.ProductWhereInput = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] };

  return {
    isDraft: false,
    priceOld: { not: null },
    ...brandWhere,
  };
}

export async function getCatalogProducts(
  options: CatalogQueryOptions
): Promise<{ items: CatalogProductRow[]; total: number; hasNextPage: boolean }> {
  const page = Math.max(1, options.page);
  const pageSize = Math.max(1, options.pageSize);
  const skip = (page - 1) * pageSize;
  const where = buildCatalogWhere(options);
  const orderBy = buildCatalogOrderBy(options.sort);
  const isSprintTheme = isSprintPowerBrand(options.brandId);

  if (options.q?.trim()) {
    const matches = await findCatalogMatches(options.q, options.brandId, options);
    const ids = matches.slice(skip, skip + pageSize).map(match => match.id);
    const rows = ids.length ? await prisma.product.findMany({
      where: { ...where, id: { in: ids } },
      select: isSprintTheme ? sprintCatalogProductSelect : productCardSelect,
    }) : [];
    const items: CatalogProductRow[] = isSprintTheme
      ? attachPrimaryCategorySlug(rows as SprintCatalogProductDbRow[])
      : (rows as CatalogProductDbRow[]);
    return {
      items: applyPersistedCatalogOrder(items, ids),
      total: matches.length,
      hasNextPage: skip + pageSize < matches.length,
    };
  }

  if (options.sort === 'newest') {
    const [allItems, total, persistedOrderIds] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        select: isSprintTheme ? sprintCatalogProductSelect : productCardSelect,
      }),
      prisma.product.count({ where }),
      getPersistedGlobalCatalogOrderIds(options.brandId),
    ]);
    const normalizedItems: CatalogProductRow[] = isSprintTheme
      ? attachPrimaryCategorySlug(allItems as SprintCatalogProductDbRow[])
      : (allItems as CatalogProductDbRow[]);
    const ordered = applyPersistedCatalogOrder<CatalogProductRow>(normalizedItems, persistedOrderIds);
    const pageItems = ordered.slice(skip, skip + pageSize) as CatalogProductRow[];
    return {
      items: pageItems,
      total,
      hasNextPage: skip + pageItems.length < total,
    };
  }

  const [items, total] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy,
      skip,
      take: pageSize,
      select: isSprintTheme ? sprintCatalogProductSelect : productCardSelect,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    items: isSprintTheme
      ? attachPrimaryCategorySlug(items as SprintCatalogProductDbRow[])
      : (items as CatalogProductDbRow[]),
    total,
    hasNextPage: skip + items.length < total,
  };
}

/** Count products matching catalog filters (SEO robots / thin URLs without loading rows). */
export async function countCatalogProducts(
  options: Omit<CatalogQueryOptions, 'page' | 'pageSize'>
): Promise<number> {
  if (options.q?.trim()) return (await findCatalogMatches(options.q, options.brandId, options)).length;
  return prisma.product.count({ where: buildCatalogWhere(options) });
}

export async function getPublicPromotionProducts(brandId?: BrandId | null) {
  const rows = await prisma.product.findMany({
    where: buildPromotionProductsWhere(brandId),
    orderBy: [{ createdAt: 'desc' }],
    select: promotionListingProductSelect,
  });

  return rows.filter((row) => row.priceOld != null && row.priceOld > row.price);
}

export async function countPublicPromotionProducts(brandId?: BrandId | null): Promise<number> {
  const rows = await prisma.product.findMany({
    where: buildPromotionProductsWhere(brandId),
    select: { price: true, priceOld: true },
  });

  return rows.filter((row) => row.priceOld != null && row.priceOld > row.price).length;
}

export async function getCatalogBrandOptions(): Promise<string[]> {
  const rows = await prisma.product.findMany({
    where: {
      isDraft: false,
      brand: {
        not: null,
      },
    },
    select: {
      brand: true,
    },
    distinct: ['brand'],
    orderBy: [{ brand: 'asc' }],
  });

  return rows.map((row) => row.brand).filter((brand): brand is string => Boolean(brand?.trim()));
}

export async function suggestProducts(query: string, limit = 8, brandId?: BrandId | null, filters: SearchFilters = {}) {
  const q = query.trim();
  if (!q) return [];

  const take = Math.max(1, Math.min(limit, 10));

  const matches = await findCatalogMatches(q, brandId, filters);
  return matches.slice(0, take).map(({ id, title, slug, sku, price, quantity, isPreorderEnabled }) => ({
    id, title, slug, sku, price, available: quantity == null || quantity > 0 || isPreorderEnabled === true,
  }));
}

export async function getProductsForCompare(productIds: string[]) {
  if (productIds.length === 0) return [];
  return prisma.product.findMany({
    where: { id: { in: productIds } },
    select: {
      id: true,
      title: true,
      slug: true,
      photo: true,
      price: true,
      priceOld: true,
      brand: true,
      sku: true,
      characteristicsComposition: true,
      characteristicsNutrition100g: true,
      characteristicsEnergyValue100g: true,
      characteristicsShelfLife: true,
    },
  });
}

export async function getProductQuickViewSummary(productId: string) {
  return prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      title: true,
      slug: true,
      photo: true,
      price: true,
      priceOld: true,
      brand: true,
      sku: true,
      description: true,
      isPromoEligible: true,
      discountPrice: true,
      quantity: true,
      isPreorderEnabled: true,
    },
  });
}

/** Get products for catalog page (paginated). Does not fetch photos Json. */
export async function getProductsForCatalog(skip: number, take: number) {
  return prisma.product.findMany({
    where: { isDraft: false },
    orderBy: { createdAt: 'desc' },
    skip,
    take,
    select: productCardSelect,
  });
}

/** Get products for home "new products" block. Does not fetch photos Json. */
export async function getProductsForHome(take: number) {
  const safeTake = Math.max(1, take);
  return getProductsForHomeInBrandScope(safeTake, null);
}

export async function getProductsForHomeInBrandScope(take: number, brandId?: BrandId | null) {
  const safeTake = Math.max(1, take);
  const brandFilter: Prisma.ProductWhereInput = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] };
  return prisma.product.findMany({
    where: {
      slug: { not: null },
      isDraft: false,
      isFeaturedInNewArrivals: true,
      ...brandFilter,
    },
    orderBy: { createdAt: 'desc' },
    take: safeTake,
    select: productCardSelect,
  });
}

/** Get products for home "Хиты продаж" block. Does not fetch photos Json. */
export async function getHitsProductsInBrandScope(take: number, brandId?: BrandId | null) {
  const safeTake = Math.max(1, take);
  const brandFilter: Prisma.ProductWhereInput = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] };
  return prisma.product.findMany({
    where: {
      slug: { not: null },
      isDraft: false,
      isFeaturedInHits: true,
      ...brandFilter,
    },
    orderBy: { createdAt: 'desc' },
    take: safeTake,
    select: productCardSelect,
  });
}

/** Get products by ids with price/promo fields (for order creation). */
export async function getProductsForOrder(productIds: string[], brandId?: BrandId | null) {
  const where: Prisma.ProductWhereInput = {
    id: { in: productIds },
    ...(isSprintPowerBrand(brandId)
      ? { brand: SPRINT_POWER_PRODUCT_BRAND }
      : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] }),
  };
  return prisma.product.findMany({
    where,
    select: {
      id: true,
      price: true,
      priceOld: true,
      discountPrice: true,
      isPromoEligible: true,
    },
  });
}

/** Get products by ids with dimensions (for CDEK calculator). */
export async function getProductsForCdek(productIds: string[]) {
  return prisma.product.findMany({
    where: { id: { in: productIds } },
    select: {
      id: true,
      weight: true,
      length: true,
      width: true,
      height: true,
    },
  });
}

/** Get minimal product fields for cart display (enrichment after rehydration). */
export async function getProductsForCart(productIds: string[], brandId?: BrandId | null) {
  if (productIds.length === 0) return []
  const brandWhere: Prisma.ProductWhereInput = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] }

  return prisma.product.findMany({
    where: { id: { in: productIds }, ...brandWhere },
    select: {
      id: true,
      title: true,
      brand: true,
      sku: true,
      weight: true,
      price: true,
      priceOld: true,
      photo: true,
      slug: true,
      isPromoEligible: true,
      discountPrice: true,
      quantity: true,
      isPreorderEnabled: true,
      isPartner: true,
    },
  });
}

/** Get related products by categories (MVP for PDP). */
export async function getRelatedProductsByCategory(
  productId: string,
  categoryIds: string[],
  take: number,
  brandId?: BrandId | null
) {
  if (categoryIds.length === 0) return []
  const brandWhere: Prisma.ProductWhereInput = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] }

  return prisma.product.findMany({
    where: {
      id: { not: productId },
      isDraft: false,
      ...brandWhere,
      categories: {
        some: {
          categoryId: { in: categoryIds },
        },
      },
    },
    take,
    orderBy: { createdAt: 'desc' },
    select: productCardSelect,
  })
}

export async function getProductFlavorVariantsByParentUid(
  parentUid: string,
  brandId?: BrandId | null
) {
  const normalized = parentUid.trim()
  if (!normalized) return []

  const brandWhere: Prisma.ProductWhereInput = isSprintPowerBrand(brandId)
    ? { brand: SPRINT_POWER_PRODUCT_BRAND }
    : { OR: [{ brand: null }, { brand: { not: SPRINT_POWER_PRODUCT_BRAND } }] }

  return prisma.product.findMany({
    where: {
      isDraft: false,
      parentUid: normalized,
      ...brandWhere,
    },
    orderBy: [{ createdAt: 'desc' }],
    select: productCardSelect,
  })
}

/** Get all product ids and quantities (for stock endpoint). */
export async function getStockMap() {
  const rows = await prisma.product.findMany({
    select: { id: true, quantity: true },
  });
  const stock: Record<string, number | null> = {};
  for (const row of rows) {
    stock[row.id] = row.quantity;
  }
  return stock;
}

/** Get existing slugs for slugifyUnique. */
export async function getExistingProductSlugs() {
  const existing = await prisma.product.findMany({ select: { slug: true } });
  return existing.map((p) => p.slug).filter(Boolean) as string[];
}

export async function updateProduct(
  id: string,
  data: Prisma.ProductUpdateInput,
  categoryIds?: string[]
) {
  if (categoryIds !== undefined) {
    await prisma.productCategory.deleteMany({ where: { productId: id } });
    if (categoryIds.length > 0) {
      await prisma.productCategory.createMany({
        data: categoryIds.map((categoryId, index) => ({
          productId: id,
          categoryId,
          sortOrder: index,
        })),
      });
    }
  }
  return prisma.product.update({
    where: { id },
    data,
  });
}

export async function patchProductPriceQuantity(
  id: string,
  data: { price?: number; quantity?: number; isDraft?: boolean }
) {
  return prisma.product.update({
    where: { id },
    data,
  });
}

export async function createProduct(
  data: Prisma.ProductCreateInput,
  categoryIds?: string[],
  brandId?: BrandId | null
) {
  const normalizedData: Prisma.ProductCreateInput = {
    ...data,
    brand: normalizeProductBrandForScope(
      typeof data.brand === 'string' ? data.brand : null,
      brandId
    ) ?? undefined,
  };
  const newProduct = await prisma.product.create({ data: normalizedData });
  if (categoryIds?.length) {
    await prisma.productCategory.createMany({
      data: categoryIds.map((categoryId: string) => ({
        productId: newProduct.id,
        categoryId,
        sortOrder: 0,
      })),
    });
  }
  return prisma.product.findUnique({
    where: { id: newProduct.id },
  });
}

export async function deleteProduct(id: string) {
  return prisma.product.delete({
    where: { id },
  });
}

export interface ProductDeleteDependencyStats {
  productCategories: number
  cartItems: number
  orderItems: number
  quickOrders: number
  giftPromotions: number
}

export async function getProductDeleteDependencyStats(
  productId: string
): Promise<ProductDeleteDependencyStats> {
  const [productCategories, cartItems, orderItems, quickOrders, giftPromotions] = await Promise.all([
    prisma.productCategory.count({ where: { productId } }),
    prisma.cartItem.count({ where: { productId } }),
    prisma.orderItem.count({ where: { productId } }),
    prisma.quickOrder.count({ where: { productId } }),
    prisma.giftPromotion.count({ where: { giftProductId: productId } }),
  ])

  return {
    productCategories,
    cartItems,
    orderItems,
    quickOrders,
    giftPromotions,
  }
}

export async function findProductById(id: string) {
  return prisma.product.findUnique({
    where: { id },
  });
}

export async function findProductByIdInBrandScope(id: string, brandId?: BrandId | null) {
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product) return null;
  return productBelongsToBrandScope(product.brand, brandId) ? product : null;
}

interface ReorderItemInput {
  productId: string;
  sortOrder: number;
}

/** Обновить порядок товаров внутри одной категории. */
export async function reorderProductsInCategory(
  categoryId: string,
  items: ReorderItemInput[]
) {
  if (!items.length) return;

  await prisma.$transaction(
    items.map((item) =>
      prisma.productCategory.update({
        where: {
          productId_categoryId: {
            productId: item.productId,
            categoryId,
          },
        },
        data: {
          sortOrder: item.sortOrder,
        },
      })
    )
  );
}
