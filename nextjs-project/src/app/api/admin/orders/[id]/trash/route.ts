import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requireAdminSession } from '@/lib/require-admin';
import * as orderService from '@/services/order.service';
import { resolveAdminBrandFromRequest } from '@/lib/brand/brand-request';

const paramsSchema = z.object({
  id: z.string().min(1),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;
  const brandId = resolveAdminBrandFromRequest(request);

  const parsedParams = paramsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return NextResponse.json(
      { error: 'Некорректный ID заказа' },
      { status: 400 }
    );
  }

  const { id } = parsedParams.data;

  try {
    const order = await orderService.getOrderDetailForAdmin(id, brandId);
    if (!order) {
      return NextResponse.json(
        { error: 'Заказ не найден в выбранном бренде' },
        { status: 404 }
      );
    }
    if (order.status === 'payment_review') {
      return NextResponse.json(
        { error: 'Сначала завершите сверку полученной оплаты' },
        { status: 409 }
      );
    }

    const updated = await prisma.order.updateMany({
      where: {
        id,
        deletedAt: null,
        // Recheck under the update lock if payment confirmation raced this request.
        status: { not: 'payment_review' },
      },
      data: {
        deletedAt: new Date(),
      },
    });

    if (updated.count === 0) {
      return NextResponse.json(
        { error: 'Заказ не найден или уже в корзине' },
        { status: 404 }
      );
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error moving order to trash:', error);
    return NextResponse.json(
      { error: 'Не удалось переместить заказ в корзину' },
      { status: 500 }
    );
  }
}

