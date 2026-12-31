'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auth, hashPasswordArgon2, verifyPasswordArgon2 } from '@/lib/auth';
import { ACTIVE_OUTLET_COOKIE, requireWebAccess } from '@/lib/authz';
import { db } from '@/db';
import {
  authAccounts,
  authSessions,
  outlets,
  userOutletAccess,
  users,
} from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { normalizePhone } from '@/lib/validators';

export type ActionResult<T = void> =
  | { ok: true; data?: T; message?: string }
  | { ok: false; error: string };

export async function switchActiveOutlet(outletId: string): Promise<ActionResult> {
  const ctx = await requireWebAccess();
  if (!ctx.canAccessMultipleOutlets && outletId !== ctx.activeOutlet.outletId) {
    return { ok: false, error: 'Multi-outlet access is not enabled for your account.' };
  }
  if (!ctx.assignments.some((a) => a.outletId === outletId)) {
    return { ok: false, error: 'You do not have dashboard access to that outlet.' };
  }
  const jar = await cookies();
  jar.set(ACTIVE_OUTLET_COOKIE, outletId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  });
  revalidatePath('/', 'layout');
  return { ok: true };
}

export async function signOutAction(): Promise<void> {
  const hdrs = await headers();
  await auth.api.signOut({ headers: hdrs }).catch(() => undefined);
  redirect('/login');
}

const setupSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name').max(100),
  phone: z.string().trim().optional(),
  newPassword: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export async function completeAccountSetupAction(
  input: z.infer<typeof setupSchema>,
): Promise<ActionResult> {
  const ctx = await requireWebAccess({ allowPasswordChangePending: true });
  const parsed = setupSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  }

  let phoneVal: string | null = ctx.phone;
  if (parsed.data.phone && parsed.data.phone.trim()) {
    const normalized = normalizePhone(parsed.data.phone);
    if (!normalized) {
      return { ok: false, error: 'Enter a valid phone number.' };
    }
    phoneVal = normalized;
  }

  const newHash = await hashPasswordArgon2(parsed.data.newPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({
        name: parsed.data.fullName,
        phone: phoneVal ?? sql`${users.phone}`,
        mustChangePassword: false,
        setupCompletedAt: sql`COALESCE(${users.setupCompletedAt}, now())`,
      })
      .where(eq(users.id, ctx.userId));

    await tx
      .insert(authAccounts)
      .values({
        userId: ctx.userId,
        accountId: ctx.userId,
        providerId: 'credential',
        password: newHash,
      })
      .onConflictDoUpdate({
        target: [authAccounts.providerId, authAccounts.accountId],
        set: { password: newHash, updatedAt: sql`now()` },
      });

    await tx
      .delete(authSessions)
      .where(and(eq(authSessions.userId, ctx.userId), ne(authSessions.id, ctx.sessionId)));

    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: 'ACCOUNT_SETUP_COMPLETE',
      entityType: 'user',
      entityId: ctx.userId,
      metadata: { passwordChanged: true },
    });
  });

  // Sync updated Argon2id hash to all relevant outlets so POS offline login updates too
  await withTenantTx(ctx.tenantId, async (tx) => {
    if (ctx.isOwner) {
      const outs = await tx
        .select({ id: outlets.id })
        .from(outlets)
        .where(and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)));
      for (const o of outs) {
        await bumpCursorAndNotify(tx, ctx.tenantId, o.id, 'staff_version', 'STAFF_UPDATED');
      }
    } else {
      const outs = await tx
        .select({ outletId: userOutletAccess.outletId })
        .from(userOutletAccess)
        .where(
          and(
            eq(userOutletAccess.userId, ctx.userId),
            eq(userOutletAccess.tenantId, ctx.tenantId),
            eq(userOutletAccess.isActive, true),
          ),
        );
      for (const o of outs) {
        await tx
          .update(userOutletAccess)
          .set({ version: sql`${userOutletAccess.version} + 1` })
          .where(and(eq(userOutletAccess.userId, ctx.userId), eq(userOutletAccess.outletId, o.outletId)));
        await bumpCursorAndNotify(tx, ctx.tenantId, o.outletId, 'staff_version', 'STAFF_UPDATED');
      }
    }
  });

  revalidatePath('/', 'layout');
  return { ok: true, message: 'Account setup completed.' };
}

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

export async function changePasswordAction(
  input: z.infer<typeof changePasswordSchema>,
): Promise<ActionResult> {
  const ctx = await requireWebAccess();
  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  }

  const [acc] = await db
    .select({ password: authAccounts.password })
    .from(authAccounts)
    .where(and(eq(authAccounts.userId, ctx.userId), eq(authAccounts.providerId, 'credential')))
    .limit(1);

  const existingHash = acc?.password;
  if (!existingHash || !(await verifyPasswordArgon2({ hash: existingHash, password: parsed.data.currentPassword }))) {
    return { ok: false, error: 'Current password is incorrect.' };
  }

  const newHash = await hashPasswordArgon2(parsed.data.newPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(authAccounts)
      .set({ password: newHash, updatedAt: sql`now()` })
      .where(and(eq(authAccounts.userId, ctx.userId), eq(authAccounts.providerId, 'credential')));

    await tx
      .update(users)
      .set({ mustChangePassword: false })
      .where(eq(users.id, ctx.userId));

    const revoked = await tx
      .delete(authSessions)
      .where(and(eq(authSessions.userId, ctx.userId), ne(authSessions.id, ctx.sessionId)))
      .returning({ id: authSessions.id });

    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: 'USER_PASSWORD_CHANGE',
      entityType: 'user',
      entityId: ctx.userId,
      metadata: { otherSessionsRevoked: revoked.length },
    });
  });

  await withTenantTx(ctx.tenantId, async (tx) => {
    if (ctx.isOwner) {
      const outs = await tx
        .select({ id: outlets.id })
        .from(outlets)
        .where(and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)));
      for (const row of outs) {
        await bumpCursorAndNotify(tx, ctx.tenantId, row.id, 'staff_version', 'STAFF_UPDATED');
      }
    } else {
      const outs = await tx
        .select({ outletId: userOutletAccess.outletId })
        .from(userOutletAccess)
        .where(
          and(
            eq(userOutletAccess.userId, ctx.userId),
            eq(userOutletAccess.tenantId, ctx.tenantId),
            eq(userOutletAccess.isActive, true),
          ),
        );
      for (const row of outs) {
        await tx
          .update(userOutletAccess)
          .set({ version: sql`${userOutletAccess.version} + 1` })
          .where(and(eq(userOutletAccess.userId, ctx.userId), eq(userOutletAccess.outletId, row.outletId)));
        await bumpCursorAndNotify(tx, ctx.tenantId, row.outletId, 'staff_version', 'STAFF_UPDATED');
      }
    }
  });

  revalidatePath('/settings');
  return { ok: true, message: 'Password updated and other sessions signed out.' };
}

export async function revokeSessionAction(sessionId: string): Promise<ActionResult> {
  const ctx = await requireWebAccess();
  const deleted = await db
    .delete(authSessions)
    .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, ctx.userId)))
    .returning({ id: authSessions.id });
  if (deleted.length === 0) {
    return { ok: false, error: 'Session not found.' };
  }
  revalidatePath('/settings');
  return { ok: true, message: 'Session signed out.' };
}
