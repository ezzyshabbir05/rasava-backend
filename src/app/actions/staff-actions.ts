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
  isValidPosPin,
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
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128).optional().or(z.literal('')),
  posPin: z.string().trim().optional().or(z.literal('')),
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
 * Verifies non-owner actor holds `web.staff.manage` on every outlet the target user belongs to,
 * and dominates the target's permissions and discount/void caps on each of those outlets.
 */
async function canAdminTargetGlobally(
  ctx: Awaited<ReturnType<typeof requireWebAccess>>,
  targetUserId: string,
): Promise<boolean> {
  if (ctx.isOwner) return true;
  const targetAccessRows = await withTenantTx(ctx.tenantId, async (tx) => {
    const accessRows = await tx
      .select({
        outletId: userOutletAccess.outletId,
        maxDiscountBps: userOutletAccess.maxDiscountBps,
        maxVoidMinor: userOutletAccess.maxVoidMinor,
      })
      .from(userOutletAccess)
      .where(and(eq(userOutletAccess.tenantId, ctx.tenantId), eq(userOutletAccess.userId, targetUserId)));
    const permRows = await tx
      .select({
        outletId: userOutletPermissions.outletId,
        permissionCode: userOutletPermissions.permissionCode,
      })
      .from(userOutletPermissions)
      .where(
        and(
          eq(userOutletPermissions.tenantId, ctx.tenantId),
          eq(userOutletPermissions.userId, targetUserId),
        ),
      );
    const permsByOutlet = new Map<string, string[]>();
    for (const p of permRows) {
      const list = permsByOutlet.get(p.outletId) ?? [];
      list.push(p.permissionCode);
      permsByOutlet.set(p.outletId, list);
    }
    return accessRows.map((r) => ({
      ...r,
      permissions: permsByOutlet.get(r.outletId) ?? [],
    }));
  });
  if (targetAccessRows.length === 0) return false;
  const actorByOutlet = new Map(ctx.assignments.map((a) => [a.outletId, a]));
  return targetAccessRows.every((t) => {
    const actor = actorByOutlet.get(t.outletId);
    if (!actor || (!actor.isOwner && !actor.permissions.includes('web.staff.manage'))) {
      return false;
    }
    if (findEscalatedPermissions(actor.isOwner, actor.permissions, t.permissions).length > 0) {
      return false;
    }
    if (
      checkCapsEscalation(
        actor.isOwner,
        actor.maxDiscountBps,
        actor.maxVoidMinor,
        Number(t.maxDiscountBps),
        Number(t.maxVoidMinor),
      ) !== null
    ) {
      return false;
    }
    return true;
  });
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
    posPin,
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
      return { ok: false, error: 'That username is unavailable. Choose a different username.' };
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
      return { ok: false, error: 'That email address is unavailable. Choose a different email.' };
    }
  }

  const rawPhone = parsed.data.phone?.trim() ?? '';
  const phone = rawPhone ? normalizePhone(rawPhone) : null;
  if (rawPhone && !phone) {
    return { ok: false, error: 'Enter a valid phone number.' };
  }
  const wantsWebAccess = validated.permissions.includes('web.access');
  const wantsPosAccess = validated.permissions.includes('pos.access');
  if (!wantsWebAccess && !wantsPosAccess) {
    return { ok: false, error: 'Grant Web Dashboard access, POS Terminal access, or both.' };
  }
  const cleanWebPassword = (password ?? '').trim();
  const cleanPosPin = (posPin ?? '').trim();
  if (wantsWebAccess && cleanWebPassword.length < 8) {
    return { ok: false, error: 'Web dashboard password must be at least 8 characters.' };
  }
  if (wantsPosAccess && !isValidPosPin(cleanPosPin)) {
    return { ok: false, error: 'POS PIN must be strictly 6 numeric digits.' };
  }
  if (cleanPosPin && !isValidPosPin(cleanPosPin)) {
    return { ok: false, error: 'POS PIN must be strictly 6 numeric digits.' };
  }

  const passwordHash = cleanWebPassword ? await hashPasswordArgon2(cleanWebPassword) : null;
  const posPinHash = cleanPosPin ? await hashPasswordArgon2(cleanPosPin) : null;

  let userId = '';
  try {
    userId = await withTenantTx(ctx.tenantId, async (tx) => {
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
          posPinHash,
          posPinUpdatedAt: posPinHash ? sql`now()` : null,
          isActive: true,
        })
        .returning({ id: users.id });

      const newUserId = inserted!.id;

      if (passwordHash) {
        await tx.insert(authAccounts).values({
          userId: newUserId,
          accountId: newUserId,
          providerId: 'credential',
          password: passwordHash,
        });
      }

      await tx.insert(userOutletAccess).values({
        tenantId: ctx.tenantId,
        userId: newUserId,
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
            userId: newUserId,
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
        entityId: newUserId,
        metadata: {
          username,
          title,
          hasRealEmail,
          canAccessMultipleOutlets,
          permissionsCount: validated.permissions.length,
        },
      });

      return newUserId;
    });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return { ok: false, error: 'Username or email is already taken.' };
    }
    throw err;
  }

  revalidatePath('/members');
  revalidatePath('/roles');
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
  if (
    userId === ctx.userId &&
    !outlet.isOwner &&
    (!permissions.includes('web.access') || !permissions.includes('web.staff.manage'))
  ) {
    return {
      ok: false,
      error: 'You cannot remove your own web.access or web.staff.manage permission on this outlet.',
    };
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
    await tx
      .update(users)
      .set({ primaryOutletId: sql`COALESCE(${users.primaryOutletId}, ${outletId})` })
      .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId)));
  });

  revalidatePath('/members');
  revalidatePath('/roles');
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

  revalidatePath('/members');
  revalidatePath('/roles');
  revalidatePath('/');
  return { ok: true, message: `Removed access from ${outlet.tradeName}.` };
}

const accountSettingsSchema = z.object({
  userId: z.string().uuid(),
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().optional(),
  canAccessMultipleOutlets: z.boolean().optional(),
  primaryOutletId: z.string().uuid().optional().nullable(),
  newPassword: z.string().min(8, 'Password must be at least 8 characters.').max(128).optional().or(z.literal('')),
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

  if (userId === ctx.userId && newPassword) {
    return { ok: false, error: 'Use Account & Security to change your own password.' };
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
    const [assigned] = await withTenantTx(ctx.tenantId, async (tx) =>
      tx
        .select({ outletId: userOutletAccess.outletId })
        .from(userOutletAccess)
        .where(
          and(
            eq(userOutletAccess.tenantId, ctx.tenantId),
            eq(userOutletAccess.userId, userId),
            eq(userOutletAccess.outletId, primaryOutletId),
            eq(userOutletAccess.isActive, true),
          ),
        )
        .limit(1),
    );
    if (!assigned) {
      return { ok: false, error: 'Primary outlet must be one of the user’s assigned outlets.' };
    }
  }

  let normalizedPhone: string | null | undefined;
  if (phone !== undefined) {
    const trimmed = phone.trim();
    if (!trimmed) {
      normalizedPhone = null;
    } else {
      const p = normalizePhone(trimmed);
      if (!p) return { ok: false, error: 'Enter a valid phone number.' };
      normalizedPhone = p;
    }
  }

  const newHash = newPassword ? await hashPasswordArgon2(newPassword) : null;
  await withTenantTx(ctx.tenantId, async (tx) => {
    const patch: Partial<typeof users.$inferInsert> = {};
    if (fullName !== undefined) patch.name = fullName;
    if (normalizedPhone !== undefined) patch.phone = normalizedPhone;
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
        .insert(authAccounts)
        .values({
          userId,
          accountId: userId,
          providerId: 'credential',
          password: newHash,
        })
        .onConflictDoUpdate({
          target: [authAccounts.providerId, authAccounts.accountId],
          set: { password: newHash, updatedAt: sql`now()` },
        });
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    }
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

  revalidatePath('/members');
  revalidatePath('/roles');
  return { ok: true, message: 'Account settings updated.' };
}

const setPosPinSchema = z.object({
  userId: z.string().uuid(),
  pin: z.string().trim().refine(isValidPosPin, 'POS PIN must be strictly 6 numeric digits.'),
});

/**
 * Sets or resets a user's independent 6-digit POS PIN.
 * Intentionally performs NO uniqueness check across users so PINs are never disclosed.
 * Updates `users.pos_pin_hash` and bumps `staff_version` atomically in a single transaction.
 */
export async function setUserPosPinAction(
  input: z.infer<typeof setPosPinSchema>,
): Promise<ActionResult> {
  const parsed = setPosPinSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'POS PIN must be strictly 6 numeric digits.' };
  }
  const { userId, pin } = parsed.data;
  const ctx = await requireWebAccess();

  const target = await assertNotOwnerUser(ctx.tenantId, userId);
  if (!target.found) return { ok: false, error: 'User not found.' };
  if (target.isOwner) {
    return { ok: false, error: 'Manage the Owner POS PIN from Account & Security.' };
  }
  const canManageGlobally = await canAdminTargetGlobally(ctx, userId);
  if (!canManageGlobally) {
    return {
      ok: false,
      error: 'You can only set POS PINs for staff strictly within outlets you manage.',
    };
  }

  const posPinHash = await hashPasswordArgon2(pin);
  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(users)
      .set({
        posPinHash,
        posPinUpdatedAt: sql`now()`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId)));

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

    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: ctx.activeOutlet.outletId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: 'STAFF_POS_PIN_UPDATE',
      entityType: 'user',
      entityId: userId,
    });
  });

  revalidatePath('/members');
  revalidatePath('/roles');
  return { ok: true, message: 'POS PIN updated and synced to terminals.' };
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

  await withTenantTx(ctx.tenantId, async (tx) => {
    await tx
      .update(users)
      .set({ isActive })
      .where(and(eq(users.id, userId), eq(users.tenantId, ctx.tenantId)));
    if (!isActive) {
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    }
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

  revalidatePath('/members');
  revalidatePath('/roles');
  revalidatePath('/');
  return {
    ok: true,
    message: isActive ? 'Account reactivated.' : 'Account suspended globally & signed out.',
  };
}
