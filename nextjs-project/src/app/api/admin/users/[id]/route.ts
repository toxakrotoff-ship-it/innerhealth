import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminSession } from '@/lib/require-admin';
import * as userService from '@/services/user.service';

const patchUserSchema = z.object({
  name: z.string().max(255).transform((s) => s.trim() || null).nullable().optional(),
  role: z.enum(['USER', 'WRITER', 'ADMIN', 'PARTNER', 'PACKER']).optional(),
  canPack: z.boolean().optional(),
}).refine((u) => u.role === undefined || u.canPack === undefined, {
  message: 'Меняйте роль и доступ к сборке отдельно',
});

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: 'User id required' }, { status: 400 });
  }

  let body: z.infer<typeof patchUserSchema>;
  try {
    const raw = await request.json();
    body = patchUserSchema.parse(raw);
  } catch (err) {
    const msg = err instanceof z.ZodError ? err.issues.map((e) => e.message).join('; ') : 'Invalid payload';
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  try {
    if (body.name === undefined && body.role === undefined && body.canPack === undefined) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 });
    }
    if (session.user.id === id && (body.role !== undefined || body.canPack !== undefined)) {
      return NextResponse.json({ error: 'Нельзя менять свои права' }, { status: 403 });
    }
    const user = await userService.updateUserForAdmin(id, body);
    return NextResponse.json({ ...user, createdAt: user.createdAt.toISOString() });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
      if (body.canPack !== undefined) {
        return NextResponse.json({ error: 'Обновите список. Право на сборку доступно только редактору' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Пользователь не найден' }, { status: 404 });
    }
    console.error('Error updating user:', error);
    return NextResponse.json(
      { error: 'Failed to update user' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdminSession();
  if (session instanceof NextResponse) return session;

  const { id } = await params;
  if (!id) {
    return NextResponse.json({ error: 'User id required' }, { status: 400 });
  }

  if (session.user.id === id) {
    return NextResponse.json(
      { error: 'Нельзя удалить свой аккаунт' },
      { status: 403 }
    );
  }

  try {
    const user = await userService.findUserByIdMinimal(id);
    if (!user) {
      return NextResponse.json({ error: 'Пользователь не найден' }, { status: 404 });
    }

    await userService.deleteUserAndDetachOrders(id);

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error('Error deleting user:', error);
    return NextResponse.json(
      { error: 'Failed to delete user' },
      { status: 500 }
    );
  }
}
