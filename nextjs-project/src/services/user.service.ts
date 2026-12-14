import 'server-only';
import type { Role } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import type { BrandId } from '@/lib/brand/brand';
import { resolveDbBrand } from '@/lib/brand/brand-db';

/** Find user by id (for session callback). */
export async function findUserById(id: string) {
  return prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      role: true,
      canPack: true,
      mustChangePassword: true,
      name: true,
      lastName: true,
      emailVerifiedAt: true,
      sessionVersion: true,
    },
  });
}

/** Find user by id for auth (authorize return shape). */
export async function findUserByIdForAuth(id: string) {
  return prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      mustChangePassword: true,
      emailVerifiedAt: true,
      sessionVersion: true,
    },
  });
}

/** Find user by id for email verification flow. */
export async function findUserByIdForEmailVerification(id: string) {
  return prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      role: true,
      emailVerifiedAt: true,
    },
  });
}

/** Find user by email for email verification flow. */
export async function findUserByEmailForEmailVerification(email: string) {
  return prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: {
      id: true,
      email: true,
      role: true,
      emailVerifiedAt: true,
    },
  });
}

/** Find user by id for 2FA setup (password, totp, method). */
export async function findUserByIdFor2fa(id: string) {
  return prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      password: true,
      twoFactorEnabled: true,
      twoFactorMethod: true,
      totpSecretEncrypted: true,
    },
  });
}

/** Find user by email (for login, admin create). */
export async function findUserByEmail(email: string) {
  return prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
  });
}

/** Update user's last login timestamp. Call after successful sign-in. */
export async function updateLastLoginAt(userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { lastLoginAt: new Date() },
  });
}

/** Get all users for admin list, optionally filtered by role. */
export async function getUsersForAdmin(role?: Role) {
  return prisma.user.findMany({
    where: role ? { role } : undefined,
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      createdAt: true,
      lastLoginAt: true,
      canPack: true,
      partnerIncomeBase: true,
    },
    orderBy: { createdAt: 'desc' },
  });
}

/** Create user. */
export async function createUser(params: {
  email: string;
  password: string;
  name?: string | null;
  lastName?: string | null;
  phone?: string | null;
  role: Role;
  canPack?: boolean;
  mustChangePassword?: boolean;
}) {
  return prisma.user.create({
    data: {
      email: params.email.trim().toLowerCase(),
      password: params.password,
      name: params.name ?? undefined,
      lastName: params.lastName ?? undefined,
      phone: params.phone ?? undefined,
      role: params.role,
      canPack: params.role === 'WRITER' && params.canPack === true,
      mustChangePassword: params.mustChangePassword ?? false,
    },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      canPack: true,
      createdAt: true,
    },
  });
}

/** Role changes invalidate older sessions. Grant edits apply only to a current writer. */
export async function updateUserForAdmin(
  id: string,
  { name, role, canPack }: { name?: string | null; role?: Role; canPack?: boolean }
) {
  return prisma.user.update({
    where: { id, ...(canPack !== undefined && { role: 'WRITER' as const }) },
    data: {
      name,
      ...(role !== undefined ? { role, canPack: false, sessionVersion: { increment: 1 } } : { canPack }),
    },
    select: { id: true, email: true, name: true, role: true, canPack: true, createdAt: true },
  });
}

/** Update user (name, password, 2FA, profile, etc.). */
export async function updateUser(
  id: string,
  data: {
    name?: string | null;
    lastName?: string | null;
    phone?: string | null;
    password?: string;
    mustChangePassword?: boolean;
    twoFactorEnabled?: boolean;
    twoFactorMethod?: string | null;
    totpSecretEncrypted?: string | null;
    emailVerifiedAt?: Date | null;
    sessionVersion?: number;
  },
  select?: { id: true; email: true; name: true; role: true; createdAt: true }
) {
  return prisma.user.update({
    where: { id },
    data,
    select: select ?? { id: true, email: true, name: true, role: true, createdAt: true },
  });
}

export async function bumpSessionVersion(userId: string): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: {
      sessionVersion: {
        increment: 1,
      },
    },
  });
}

const CORE_ORDER_NOTIFICATIONS_EMAIL: Record<BrandId, string> = {
  inner: 'innerhealth@mail.ru',
  'sprint-power': 'sprintpower@bk.ru',
};

/** Get admins for notifications (email, per-brand notificationEmail), plus the brand's core address. */
export async function getAdminNotificationEmails(brandId: BrandId) {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      email: true,
      notificationEmails: {
        where: { brand: resolveDbBrand(brandId) },
        select: { email: true },
      },
    },
  });
  return Array.from(
    new Set(
      [
        ...admins.map((a) => (a.notificationEmails[0]?.email?.trim() || a.email).trim()),
        CORE_ORDER_NOTIFICATIONS_EMAIL[brandId],
      ]
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

/** Delete user and nullify userId on orders. */
export async function deleteUserAndDetachOrders(userId: string) {
  return prisma.$transaction([
    prisma.order.updateMany({
      where: { userId },
      data: { userId: null },
    }),
    prisma.user.delete({
      where: { id: userId },
    }),
  ]);
}

/** Find user by id (minimal, for existence check). */
export async function findUserByIdMinimal(id: string) {
  return prisma.user.findUnique({
    where: { id },
    select: { id: true },
  });
}

/** Find user profile (email, name, lastName, phone) for admin profile/settings. */
export async function findUserProfile(id: string) {
  return prisma.user.findUnique({
    where: { id },
    select: { id: true, email: true, name: true, lastName: true, phone: true },
  });
}

/** Find first admin user (for telegram/settings). */
export async function findFirstAdminUser() {
  return prisma.user.findFirst({
    where: { role: 'ADMIN' },
  });
}

/** Find user by id only if they are ADMIN. */
export async function findAdminById(userId: string) {
  return prisma.user.findFirst({
    where: { id: userId, role: 'ADMIN' },
  });
}

/** Get admins with telegram whitelist (for settings/telegram GET). */
export async function getAdminsWithTelegramWhitelist(brandId?: BrandId | null) {
  return prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      id: true,
      email: true,
      name: true,
      lastName: true,
      infraAlertsEnabled: true,
      telegramWhitelist: {
        where: { brand: resolveDbBrand(brandId) },
        select: { telegramUserId: true, linkedAt: true },
      },
    },
    orderBy: { email: 'asc' },
  });
}

export async function getAdminsWithMaxWhitelist(brandId?: BrandId | null) {
  return prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      id: true,
      email: true,
      name: true,
      lastName: true,
      infraAlertsEnabled: true,
      maxWhitelist: {
        where: { brand: resolveDbBrand(brandId) },
        select: { maxUserId: true, linkedAt: true },
      },
    },
    orderBy: { email: 'asc' },
  });
}

/** Get admins for settings list (email, per-brand notificationEmail). */
export async function getAdminsForSettingsList(brandId?: BrandId | null) {
  return prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      id: true,
      email: true,
      name: true,
      lastName: true,
      notificationEmails: {
        where: { brand: resolveDbBrand(brandId) },
        select: { email: true },
      },
    },
    orderBy: { email: 'asc' },
  });
}

/** Set or clear the per-brand notification mailbox for an ADMIN user. */
export async function upsertAdminNotificationEmail(params: {
  userId: string;
  brandId: BrandId;
  email: string | null;
}) {
  const brand = resolveDbBrand(params.brandId);
  if (!params.email) {
    await prisma.adminNotificationEmail.deleteMany({
      where: { userId: params.userId, brand },
    });
    return null;
  }
  return prisma.adminNotificationEmail.upsert({
    where: { brand_userId: { brand, userId: params.userId } },
    update: { email: params.email },
    create: { brand, userId: params.userId, email: params.email },
  });
}

export async function getInfraAlertTelegramChatIds(
  brandId?: BrandId | null
): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: { role: 'ADMIN', infraAlertsEnabled: true },
    select: {
      telegramWhitelist: {
        where: { brand: resolveDbBrand(brandId) },
        select: { telegramUserId: true },
      },
    },
    orderBy: { email: 'asc' },
  })
  return rows
    .map((r) => r.telegramWhitelist[0]?.telegramUserId)
    .filter((v): v is string => Boolean(v))
}

export async function getAdminTelegramChatIds(
  brandId?: BrandId | null
): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      telegramWhitelist: {
        where: { brand: resolveDbBrand(brandId) },
        select: { telegramUserId: true },
      },
    },
    orderBy: { email: 'asc' },
  })
  return rows
    .map((r) => r.telegramWhitelist[0]?.telegramUserId)
    .filter((v): v is string => Boolean(v))
}

export async function getInfraAlertMaxUserIds(
  brandId?: BrandId | null
): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: { role: 'ADMIN', infraAlertsEnabled: true },
    select: {
      maxWhitelist: {
        where: { brand: resolveDbBrand(brandId) },
        select: { maxUserId: true },
      },
    },
    orderBy: { email: 'asc' },
  })
  return rows
    .map((r) => r.maxWhitelist[0]?.maxUserId)
    .filter((v): v is string => Boolean(v))
}

export async function getAdminMaxUserIds(
  brandId?: BrandId | null
): Promise<string[]> {
  const rows = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      maxWhitelist: {
        where: { brand: resolveDbBrand(brandId) },
        select: { maxUserId: true },
      },
    },
    orderBy: { email: 'asc' },
  })
  return rows
    .map((r) => r.maxWhitelist[0]?.maxUserId)
    .filter((v): v is string => Boolean(v))
}

export async function updateAdminInfraAlertsEnabled(params: {
  userId: string
  infraAlertsEnabled: boolean
}): Promise<{ updated: boolean }> {
  const result = await prisma.user.updateMany({
    where: { id: params.userId, role: 'ADMIN' },
    data: { infraAlertsEnabled: params.infraAlertsEnabled },
  })
  return { updated: result.count > 0 }
}
