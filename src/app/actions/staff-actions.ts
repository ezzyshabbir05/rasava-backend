'use server';

import { revalidatePath } from 'next/cache';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/db';
import {
  authAccounts,
  authSessions,
  userOutletAccess,
  userOutletPermissions,
  users,
} from '@/db/schema';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { hashPasswordArgon2 } from '@/lib/auth';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import {
  findEscalatedPermissions,
  normalizeAndValidatePermissions,
} from '@/lib/permissions';
import {
  buildSyntheticEmail,
  deriveUsernameBase,
  isValidUsername,
  normalizePhone,
  normalizeUsername,
} from '@/lib/validators';
import type { ActionResult } from './auth-actions';

const createMemberSchema = z.object({
  outletId: z.string().uuid(),
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(100),
  username: z.string().trim().optional(),
  email: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  password: z.string().min(6, 'Password must be at least 6 characters.').max(128),
  canAccessMultipleOutlets: z.boolean().default(false),
  title: z.string().trim().min(1, 'Role title is required.').max(64).default('Staff'),
  permissions: z.array(z.string()),
  maxDiscountBps: z.number().int().min(0).max(10_000).default(0),
  maxVoidMinor: z.number().int().min(0).max(100_000_000).default(0),
});

async function allocateUniqueUsername(baseRaw: string): Promise<string> {
  const base = deriveUsernameBase(baseRaw);
  for (let i = 0; i < 8; i++) {
    const candidate =
      i === 0 ? base : `${base.slice(0, 38)}_${Math.random().toString(36).slice(2, 6)}`;
    const [exists] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, candidate))
      .limit(1);
    if (!exists) return candidate;
  }
  return `${base.slice(0, 34)}_${Date.now().toString(36)}`;
}

function checkCapsEscalation(
  actorIsOwner: boolean,
  actorMaxDiscountBps: number,
  actorMaxVoidMinor: number,
  reqDiscountBps: number,
  reqVoidMinor: number,
): string | null {
  if (actorIsOwner) return null;
  if (reqDiscountBps > actorMaxDiscountBps) {
    return `Discount cap cannot exceed your own limit (${actorMaxDiscountBps / 100}%).`;
  }
  if (reqVoidMinor > actorMaxVoidMinor) {
    return 'Void limit cannot exceed your own limit.';
  }
  return null;
}

async function assertNotOwnerUser(tenantId: string, userId: string): Promise<{
  ok: true;
  isOwner: boolean;
  found: boolean;
}> {
  const [row] = await db
    .select({ isOwner: users.isOwner })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.tenantId, tenantId)))
    .limit(1);
  if (!row) {
    return { ok: true, isOwner: false, found: false };
  }
  return { ok: true, isOwner: row.isOwner, found: true };
}

/**
 * Verifies non-owner actor holds `web.staff.manage` on every outlet the target user belongs to.
 */
async function canAdminTargetGlobally(
  ctx: Awaited<ReturnType<typeof requireWebAccess>>,
  targetUserId: string,
): Promise<boolean> {
  if (ctx.isOwner) return true;
  const targetOutlets = await withTenantTx(ctx.tenantId, async (tx) => {
    const rows = await tx
      .select({ outletId: userOutletAccess.outletId })
      .from(userOutletAccess)
      .where(and(eq(userOutletAccess.tenantId, ctx.tenantId), eq(userOutletAccess.userId, targetUserId)));
    return rows.map((r) => r.outletId);
  });
  const manageableSet = new Set(
    ctx.assignments
      .filter((a) => a.isOwner || a.permissions.includes('web.staff.manage'))
      .map((a) => a.outletId),
  );
  return targetOutlets.every((oid) => manageableSet.has(oid));
}

export async function createUserWithOutletAccessAction(
  input: z.infer<typeof createMemberSchema>,
): Promise<ActionResult<{ userId: string; username: string; email: string }>> {
  const parsed = createMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid user details.' };
  }
  const {
    outletId,
    fullName,
    password,
    canAccessMultipleOutlets,
    title,
    permissions,
    maxDiscountBps,
    maxVoidMinor,
  } = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.staff.manage');

  const validated = normalizeAndValidatePermissions(permissions);
  if (!validated.ok) {
    return { ok: false, error: `Unknown permission(s): ${validated.invalid.join(', ')}` };
  }
  const escalated = findEscalatedPermissions(
    outlet.isOwner,
    outlet.permissions,
    validated.permissions,
  );
  if (escalated.length > 0) {
    return {
      ok: false,
      error: `Cannot grant permissions you do not hold on this outlet: ${escalated.join(', ')}`,
    };
  }
  const capErr = checkCapsEscalation(
    outlet.isOwner,
    outlet.maxDiscountBps,
    outlet.maxVoidMinor,
    maxDiscountBps,
    maxVoidMinor,
  );
  if (capErr) return { ok: false, error: capErr };

  if (canAccessMultipleOutlets && !ctx.canAccessMultipleOutlets) {
    return { ok: false, error: 'Only multi-outlet admins or the Owner can enable multi-outlet access.' };
  }

  let username = parsed.data.username ? normalizeUsername(parsed.data.username) : '';
  const rawEmail = parsed.data.email?.trim().toLowerCase() ?? '';

  if (username && !isValidUsername(username)) {
    return {
      ok: false,
      error: 'Username must be 2–50 lowercase letters, numbers, dots, underscores, or hyphens.',
    };
  }
  if (!username) {
    username = await allocateUniqueUsername(rawEmail || fullName);
  } else {
    const [dup] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, username))
      .limit(1);
    if (dup) {
      return { ok: false, error: `Username "@${username}" is already taken.` };
    }
  }

  const hasRealEmail = Boolean(rawEmail && z.string().email().safeParse(rawEmail).success);
  if (rawEmail && !hasRealEmail) {
    return { ok: false, error: 'Enter a valid email address or leave it blank for POS-only staff.' };
  }
  const email = hasRealEmail ? rawEmail : buildSyntheticEmail(username);
  if (hasRealEmail) {
    const [dupEmail] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    if (dupEmail) {
      return { ok: false, error: `Email "${email}" is already registered.` };
    }
  }

  const phone = parsed.data.phone ? normalizePhone(parsed.data.phone) : null;
  const passwordHash = await hashPasswordArgon2(password);

  let userId = '';
  try {
    userId = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(users)
        .values({
          tenantId: ctx.tenantId,
          email,
          hasRealEmail,
          emailVerified: false,
          username,
          displayUsername: username,
          phone,
          name: fullName,
          platformRole: 'USER',
          isOwner: false,
          canAccessMultipleOutlets,
          primaryOutletId: outletId,
          isActive: true,
        })
        .returning({ id: users.id });

      await tx.insert(authAccounts).values({
        userId: inserted!.id,
        accountId: inserted!.id,
        providerId: 'credential',
        password: passwordHash,
      });

      return inserted!.id;
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return { ok: false, error: 'Username or email is already taken.' };
    }
    throw err;
  }

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx.insert(userOutletAccess).values({
      tenantId: ctx.tenantId,
      userId,
      outletId,
      title,
      maxDiscountBps,
      maxVoidMinor,
      isActive: true,
      updatedByUserId: ctx.userId,
    });
    if (validated.permissions.length > 0) {
      await tx.insert(userOutletPermissions).values(
        validated.permissions.map((permissionCode) => ({
          userId,
          outletId,
          permissionCode,
          tenantId: ctx.tenantId,
        })),
      );
    }
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'STAFF_CREATE',
      entityType: 'user',
      entityId: userId,
      metadata: {
        username,
        title,
        hasRealEmail,
        canAccessMultipleOutlets,
        permissionsCount: validated.permissions.length,
      },
    });
  });

  revalidatePath('/staff');
  revalidatePath('/');
  return {
    ok: true,
    data: { userId, username, email },
    message: `Created @${username} (${title}).`,
  };
}

const upsertOutletAccessSchema = z.object({
  userId: z.string().uuid(),
  outletId: z.string().uuid(),
  title: z.string().trim().min(1, 'Role title is required.').max(64),
  maxDiscountBps: z.number().int().min(0).max(10_000),
  maxVoidMinor: z.number().int().min(0).max(100_000_000),
  isActive: z.boolean().default(true),
  permissions: z.array(z.string()),
});

export async function upsertOutletAccessAction(
  input: z.infer<typeof upsertOutletAccessSchema>,
): Promise<ActionResult> {
  const parsed = upsertOutletAccessSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid access settings.' };
  }
  const { userId, outletId, title, maxDiscountBps, maxVoidMinor, isActive, permissions } =
    parsed.data;
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.staff.manage');

  const target = await assertNotOwnerUser(ctx.tenantId, userId);
  if (!target.found) return { ok: false, error: 'User not found.' };
  if (target.isOwner) {
    return { ok: false, error: 'The Owner account holds all permissions on every outlet and cannot be edited.' };
  }
  if (userId === ctx.userId && !isActive) {
    return { ok: false, error: 'You cannot revoke your own access on your active outlet.' };
  }

  const validated = normalizeAndValidatePermissions(permissions);
  if (!validated.ok) {
    return { ok: false, error: `Unknown permission(s): ${validated.invalid.join(', ')}` };
  }
  const escalated = findEscalatedPermissions(
    outlet.isOwner,
    outlet.permissions,
    validated.permissions,
  );
  if (escalated.length > 0) {
    return {
      ok: false,
      error: `Cannot grant permissions you do not hold on this outlet: ${escalated.join(', ')}`,
    };
  }
  const capErr = checkCapsEscalation(
    outlet.isOwner,
    outlet.maxDiscountBps,
    outlet.maxVoidMinor,
    maxDiscountBps,
    maxVoidMinor,
  );
  if (capErr) return { ok: false, error: capErr };

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .insert(userOutletAccess)
      .values({
        tenantId: ctx.tenantId,
        userId,
        outletId,
        title,
        maxDiscountBps,
        maxVoidMinor,
        isActive,
        updatedByUserId: ctx.userId,
        version: 1,
      })
      .onConflictDoUpdate({
        target: [userOutletAccess.userId, userOutletAccess.outletId],
        set: {
          title,
          maxDiscountBps,
          maxVoidMinor,
          isActive,
          updatedByUserId: ctx.userId,
          version: sql`${userOutletAccess.version} + 1`,
        },
      });

    await tx
      .delete(userOutletPermissions)
      .where(
        and(
          eq(userOutletPermissions.userId, userId),
          eq(userOutletPermissions.outletId, outletId),
          eq(userOutletPermissions.tenantId, ctx.tenantId),
        ),
      );
    if (validated.permissions.length > 0) {
      await tx.insert(userOutletPermissions).values(
        validated.permissions.map((permissionCode) => ({
          userId,
          outletId,
          permissionCode,
          tenantId: ctx.tenantId,
        })),
      );
    }

    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_ACCESS_UPSERT',
      entityType: 'user',
      entityId: userId,
      metadata: {
        title,
        isActive,
        permissionsCount: validated.permissions.length,
        hasWebAccess: validated.permissions.includes('web.access'),
        hasPosAccess: validated.permissions.includes('pos.access'),
      },
    });
  });

  await db
    .update(users)
    .set({ primaryOutletId: sql`COALESCE(${users.primaryOutletId}, ${outletId})` })
    .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId)));

  revalidatePath('/staff');
  revalidatePath('/');
  return { ok: true, message: `Saved ${outlet.tradeName} permissions & synced to POS.` };
}

const removeOutletAccessSchema = z.object({
  userId: z.string().uuid(),
  outletId: z.string().uuid(),
});

export async function removeOutletAccessAction(
  input: z.infer<typeof removeOutletAccessSchema>,
): Promise<ActionResult> {
  const parsed = removeOutletAccessSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: 'Invalid outlet removal request.' };
  }
  const { userId, outletId } = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.staff.manage');

  const target = await assertNotOwnerUser(ctx.tenantId, userId);
  if (!target.found) return { ok: false, error: 'User not found.' };
  if (target.isOwner) {
    return { ok: false, error: 'The Owner account cannot be removed from any outlet.' };
  }
  if (userId === ctx.userId) {
    return { ok: false, error: 'You cannot remove your own access on your active outlet.' };
  }

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .delete(userOutletAccess)
      .where(
        and(
          eq(userOutletAccess.tenantId, ctx.tenantId),
          eq(userOutletAccess.userId, userId),
          eq(userOutletAccess.outletId, outletId),
        ),
      );
    await bumpCursorAndNotify(tx, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_ACCESS_REMOVE',
      entityType: 'user',
      entityId: userId,
    });
  });

  const [fallback] = await withTenantTx(ctx.tenantId, async (tx) =>
    tx
      .select({ outletId: userOutletAccess.outletId })
      .from(userOutletAccess)
      .where(
        and(
          eq(userOutletAccess.userId, userId),
          eq(userOutletAccess.tenantId, ctx.tenantId),
          eq(userOutletAccess.isActive, true),
        ),
      )
      .orderBy(asc(userOutletAccess.createdAt))
      .limit(1),
  );

  await db
    .update(users)
    .set({ primaryOutletId: fallback?.outletId ?? null })
    .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId), eq(users.primaryOutletId, outletId)));

  revalidatePath('/staff');
  revalidatePath('/');
  return { ok: true, message: `Removed access from ${outlet.tradeName}.` };
}

const accountSettingsSchema = z.object({
  userId: z.string().uuid(),
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().optional(),
  canAccessMultipleOutlets: z.boolean().optional(),
  primaryOutletId: z.string().uuid().optional().nullable(),
  newPassword: z.string().min(6).max(128).optional().or(z.literal('')),
});

export async function updateUserAccountSettingsAction(
  input: z.infer<typeof accountSettingsSchema>,
): Promise<ActionResult> {
  const parsed = accountSettingsSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid account update.' };
  }
  const { userId, fullName, phone, canAccessMultipleOutlets, primaryOutletId, newPassword } =
    parsed.data;
  const ctx = await requireWebAccess();

  const target = await assertNotOwnerUser(ctx.tenantId, userId);
  if (!target.found) return { ok: false, error: 'User not found.' };
  if (target.isOwner) {
    return { ok: false, error: 'Manage the Owner account from Account & Security.' };
  }

  const canManageGlobally = await canAdminTargetGlobally(ctx, userId);
  if (!canManageGlobally) {
    return {
      ok: false,
      error: 'You can only update global account settings for users strictly within outlets you manage.',
    };
  }
  if (canAccessMultipleOutlets === true && !ctx.canAccessMultipleOutlets) {
    return { ok: false, error: 'Only multi-outlet admins or the Owner can enable multi-outlet access.' };
  }
  if (primaryOutletId) {
    const validOutlet = ctx.assignments.some((a) => a.outletId === primaryOutletId);
    if (!validOutlet && !ctx.isOwner) {
      return { ok: false, error: 'Selected primary outlet is outside your access.' };
    }
  }

  const newHash = newPassword ? await hashPasswordArgon2(newPassword) : null;
  await db.transaction(async (tx) => {
    const patch: Partial<typeof users.$inferInsert> = {};
    if (fullName !== undefined) patch.name = fullName;
    if (phone !== undefined) patch.phone = phone ? normalizePhone(phone) : null;
    if (canAccessMultipleOutlets !== undefined) {
      patch.canAccessMultipleOutlets = canAccessMultipleOutlets;
    }
    if (primaryOutletId !== undefined) patch.primaryOutletId = primaryOutletId ?? null;

    if (Object.keys(patch).length > 0) {
      await tx
        .update(users)
        .set(patch)
        .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId)));
    }
    if (newHash) {
      await tx
        .update(authAccounts)
        .set({ password: newHash, updatedAt: sql`now()` })
        .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, 'credential')));
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    }
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: ctx.activeOutlet.outletId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: 'STAFF_ACCOUNT_UPDATE',
      entityType: 'user',
      entityId: userId,
      metadata: {
        canAccessMultipleOutlets,
        primaryOutletId,
        passwordReset: Boolean(newPassword),
      },
    });
  });

  await withTenantTx(ctx.tenantId, async (tx) => {
    const outs = await tx
      .select({ outletId: userOutletAccess.outletId })
      .from(userOutletAccess)
      .where(and(eq(userOutletAccess.tenantId, ctx.tenantId), eq(userOutletAccess.userId, userId)));
    for (const o of outs) {
      await tx
        .update(userOutletAccess)
        .set({ version: sql`${userOutletAccess.version} + 1` })
        .where(and(eq(userOutletAccess.userId, userId), eq(userOutletAccess.outletId, o.outletId)));
      await bumpCursorAndNotify(tx, ctx.tenantId, o.outletId, 'staff_version', 'STAFF_UPDATED');
    }
  });

  revalidatePath('/staff');
  return { ok: true, message: 'Account settings updated.' };
}

const globalActiveSchema = z.object({
  userId: z.string().uuid(),
  isActive: z.boolean(),
});

export async function setUserGlobalActiveAction(
  input: z.infer<typeof globalActiveSchema>,
): Promise<ActionResult> {
  const parsed = globalActiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'Invalid request.' };
  const { userId, isActive } = parsed.data;
  const ctx = await requireWebAccess();

  const target = await assertNotOwnerUser(ctx.tenantId, userId);
  if (!target.found) return { ok: false, error: 'User not found.' };
  if (target.isOwner) {
    return { ok: false, error: 'The Owner account cannot be suspended.' };
  }
  if (userId === ctx.userId && !isActive) {
    return { ok: false, error: 'You cannot suspend your own account.' };
  }

  const canManageGlobally = await canAdminTargetGlobally(ctx, userId);
  if (!canManageGlobally) {
    return {
      ok: false,
      error: "Only the Owner or an admin across all of this user's outlets can suspend them globally.",
    };
  }

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ isActive })
      .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId)));
    if (!isActive) {
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    }
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: ctx.activeOutlet.outletId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: isActive ? 'STAFF_GLOBAL_REACTIVATE' : 'STAFF_GLOBAL_SUSPEND',
      entityType: 'user',
      entityId: userId,
    });
  });

  await withTenantTx(ctx.tenantId, async (tx) => {
    const outs = await tx
      .select({ outletId: userOutletAccess.outletId })
      .from(userOutletAccess)
      .where(and(eq(userOutletAccess.tenantId, ctx.tenantId), eq(userOutletAccess.userId, userId)));
    for (const o of outs) {
      await tx
        .update(userOutletAccess)
        .set({ version: sql`${userOutletAccess.version} + 1` })
        .where(and(eq(userOutletAccess.userId, userId), eq(userOutletAccess.outletId, o.outletId)));
      await bumpCursorAndNotify(tx, ctx.tenantId, o.outletId, 'staff_version', 'STAFF_UPDATED');
    }
  });

  revalidatePath('/staff');
  revalidatePath('/');
  return {
    ok: true,
    message: isActive ? 'Account reactivated.' : 'Account suspended globally & signed out.',
  };
}
