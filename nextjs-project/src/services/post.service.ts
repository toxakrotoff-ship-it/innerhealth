import 'server-only';
import { getBrandSiteConfig } from '@/lib/brand/site-branding';
import { resolvePostSeo } from '@/lib/post-seo';
import { PostInputError } from '@/lib/post-editor-fields';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getPostPath } from '@/lib/post-url';
import type { BrandId } from '@/lib/brand/brand';

const SPRINT_POWER_SLUG_PREFIX = 'sp-';

function isSprintPowerBrand(brandId: BrandId | null | undefined): boolean {
  return brandId === 'sprint-power';
}

function isPostInBrandScope(slug: string, brandId: BrandId | null | undefined): boolean {
  if (isSprintPowerBrand(brandId)) {
    return slug.startsWith(SPRINT_POWER_SLUG_PREFIX);
  }
  return !slug.startsWith(SPRINT_POWER_SLUG_PREFIX);
}

function normalizeSlugForBrand(rawSlug: string, brandId: BrandId | null | undefined): string {
  const slug = rawSlug.trim();
  if (isSprintPowerBrand(brandId)) {
    return slug.startsWith(SPRINT_POWER_SLUG_PREFIX)
      ? slug
      : `${SPRINT_POWER_SLUG_PREFIX}${slug}`;
  }
  return slug.replace(new RegExp(`^${SPRINT_POWER_SLUG_PREFIX}`), '');
}

/** Get all posts for admin. */
export async function getPostsForAdmin(brandId?: BrandId | null) {
  const posts = await prisma.post.findMany({
    orderBy: { createdAt: 'desc' },
  });
  return posts.filter((post) => isPostInBrandScope(post.slug, brandId));
}

/** Get existing post slugs (for slugifyUnique). */
export async function getExistingPostSlugs(brandId?: BrandId | null) {
  const existing = await prisma.post.findMany({ select: { slug: true } });
  return existing
    .map((p) => p.slug)
    .filter((slug) => isPostInBrandScope(slug, brandId))
    .map((slug) => normalizeSlugForBrand(slug, brandId));
}

/** Find post by id. */
export async function findPostById(id: string, brandId?: BrandId | null) {
  const post = await prisma.post.findUnique({
    where: { id },
    include: { productLinks: { select: { productId: true }, orderBy: { sortOrder: 'asc' } } },
  });
  if (!post) return null;
  if (!isPostInBrandScope(post.slug, brandId)) return null;
  const { productLinks, ...fields } = post;
  return { ...fields, productIds: productLinks.map(link => link.productId) };
}

function availableProducts(brandId?: BrandId | null): Prisma.ProductWhereInput {
  return {
    isDraft: false,
    slug: { not: null },
    ...(isSprintPowerBrand(brandId)
      ? { brand: 'sprint-power' }
      : { OR: [{ brand: null }, { brand: { not: 'sprint-power' } }] }),
  };
}

export async function getPostEditorOptions(brandId: BrandId) {
  const [products, posts] = await Promise.all([
    prisma.product.findMany({
      where: availableProducts(brandId),
      select: { id: true, title: true }, orderBy: { title: 'asc' },
    }),
    prisma.post.findMany({
      where: { slug: isSprintPowerBrand(brandId) ? { startsWith: 'sp-' } : { not: { startsWith: 'sp-' } } },
      select: { id: true, title: true, excerpt: true, content: true, seoTitle: true, seoDescription: true },
    }),
  ]);
  const brand = getBrandSiteConfig(brandId).title;
  return { products, posts: posts.map(post => ({ id: post.id, ...resolvePostSeo(post, brand) })) };
}

async function prepareLinks(ids: string[], brandId?: BrandId | null) {
  if (!ids.length) return [];
  const count = await prisma.product.count({ where: { ...availableProducts(brandId), id: { in: ids } } });
  if (count !== ids.length) throw new PostInputError('Проверьте выбранные товары. Доступны только опубликованные товары этой витрины.');
  return ids.map((productId, sortOrder) => ({ productId, sortOrder }));
}

/** Create post. */
export async function createPost(data: Prisma.PostCreateInput, brandId?: BrandId | null, productIds: string[] = []) {
  if (!data.authorName && (data.authorRole || data.authorUrl)) throw new PostInputError('Укажите имя автора');
  const preparedData: Prisma.PostCreateInput = {
    ...data,
    slug: normalizeSlugForBrand(data.slug, brandId),
    productLinks: { create: await prepareLinks(productIds, brandId) },
  };
  return prisma.post.create({
    data: preparedData,
  });
}

/** Update post. */
export async function updatePost(id: string, data: Prisma.PostUpdateInput, brandId?: BrandId | null, productIds?: string[]) {
  const existing = await prisma.post.findUnique({ where: { id } });
  if (!existing || !isPostInBrandScope(existing.slug, brandId)) {
    throw new Error('Post not found in selected brand scope');
  }

  const preparedData: Prisma.PostUpdateInput = { ...data };
  if (typeof data.slug === 'string') {
    preparedData.slug = normalizeSlugForBrand(data.slug, brandId);
  }

  const authorName = data.authorName === undefined ? existing.authorName : data.authorName;
  if (!authorName) {
    if (data.authorRole || data.authorUrl) throw new PostInputError('Укажите имя автора');
    preparedData.authorRole = null;
    preparedData.authorUrl = null;
  }
  if (productIds !== undefined) {
    const links = await prepareLinks(productIds, brandId);
    preparedData.productLinks = { deleteMany: {}, create: links };
  }
  // Metadata and internal links should not change the displayed editorial date.
  const editorial = ['title', 'slug', 'type', 'excerpt', 'content', 'previewImage', 'published'] as const;
  const edited = editorial.some(key => data[key] !== undefined &&
    JSON.stringify(data[key]) !== JSON.stringify(existing[key]));
  if (!edited) preparedData.updatedAt = existing.updatedAt;
  if (['seoTitle', 'seoDescription', 'authorName', 'authorRole', 'authorUrl'].some(key => key in data)) {
    preparedData.seoUpdatedAt = new Date();
  }
  return prisma.post.update({
    where: { id, slug: existing.slug, updatedAt: existing.updatedAt },
    data: preparedData,
  });
}

/** Delete post. */
export async function deletePost(id: string, brandId?: BrandId | null) {
  const existing = await prisma.post.findUnique({ where: { id }, select: { slug: true } });
  if (!existing || !isPostInBrandScope(existing.slug, brandId)) {
    throw new Error('Post not found in selected brand scope');
  }
  return prisma.post.delete({
    where: { id },
  });
}

/** Suggest posts for internal links in the news editor (admin). */
export async function suggestPostsForLink(
  query: string,
  limit: number,
  brandId?: BrandId | null
) {
  const q = query.trim();
  const where =
    q.length === 0
      ? undefined
      : {
          OR: [
            { title: { contains: q, mode: 'insensitive' as const } },
            { slug: { contains: q, mode: 'insensitive' as const } },
          ],
        };

  const rows = await prisma.post.findMany({
    where,
    select: { id: true, title: true, slug: true, type: true },
    orderBy: { updatedAt: 'desc' },
    take: limit,
  });

  return rows
    .filter((post) => isPostInBrandScope(post.slug, brandId))
    .map((p) => ({
      id: p.id,
      title: p.title,
      slug: p.slug,
      type: p.type,
      href: getPostPath({ type: p.type, slug: p.slug }),
    }));
}
