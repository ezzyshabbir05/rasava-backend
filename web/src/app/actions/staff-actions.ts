'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { pool } from '@/db';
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
    const exists = await pool.query('SELECT 1 FROM users WHERE username = $1', [candidate]);
    if (exists.rowCount === 0) return candidate;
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
  const res = await pool.query<{ is_owner: boolean }>(
    'SELECT is_owner FROM users WHERE id = $1 AND tenant_id = $2',
    [userId, tenantId],
  );
  if (!res.rows[0]) {
    return { ok: true, isOwner: false, found: false };
  }
  return { ok: true, isOwner: res.rows[0].is_owner, found: true };
}

/**
 * Verifies non-owner actor holds `web.staff.manage` on every outlet the target user belongs to.
 * Required before global account mutations (multi-outlet toggle, password reset, global suspend).
 */
async function canAdminTargetGlobally(
  ctx: Awaited<ReturnType<typeof requireWebAccess>>,
  targetUserId: string,
): Promise<boolean> {
  if (ctx.isOwner) return true;
  const targetOutlets = await withTenantTx(ctx.tenantId, async (tc) => {
    const res = await tc.query<{ outlet_id: string }>(
      'SELECT outlet_id FROM user_outlet_access WHERE tenant_id = $1 AND user_id = $2',
      [ctx.tenantId, targetUserId],
    );
    return res.rows.map((r) => r.outlet_id);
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
    const dup = await pool.query('SELECT 1 FROM users WHERE username = $1', [username]);
    if ((dup.rowCount ?? 0) > 0) {
      return { ok: false, error: `Username "@${username}" is already taken.` };
    }
  }

  const hasRealEmail = Boolean(rawEmail && z.string().email().safeParse(rawEmail).success);
  if (rawEmail && !hasRealEmail) {
    return { ok: false, error: 'Enter a valid email address or leave it blank for POS-only staff.' };
  }
  const email = hasRealEmail ? rawEmail : buildSyntheticEmail(username);
  if (hasRealEmail) {
    const dupEmail = await pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
    if ((dupEmail.rowCount ?? 0) > 0) {
      return { ok: false, error: `Email "${email}" is already registered.` };
    }
  }

  const phone = parsed.data.phone ? normalizePhone(parsed.data.phone) : null;
  const passwordHash = await hashPasswordArgon2(password);

  const client = await pool.connect();
  let userId = '';
  try {
    await client.query('BEGIN');
    const uIns = await client.query<{ id: string }>(
      `INSERT INTO users (
         tenant_id, email, has_real_email, email_verified, username, display_username,
         phone, full_name, platform_role, is_owner, can_access_multiple_outlets,
         primary_outlet_id, is_active
       )
       VALUES ($1, $2, $3, FALSE, $4, $4, $5, $6, 'USER', FALSE, $7, $8, TRUE)
       RETURNING id`,
      [ctx.tenantId, email, hasRealEmail, username, phone, fullName, canAccessMultipleOutlets, outletId],
    );
    userId = uIns.rows[0]!.id;

    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)`,
      [userId, userId, passwordHash],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      return { ok: false, error: 'Username or email is already taken.' };
    }
    throw err;
  } finally {
    client.release();
  }

  await withTenantTx(ctx.tenantId, async (tc) => {
    await tc.query(
      `INSERT INTO user_outlet_access (
         tenant_id, user_id, outlet_id, title, max_discount_bps, max_void_minor,
         is_active, updated_by_user_id
       )
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)`,
      [ctx.tenantId, userId, outletId, title, maxDiscountBps, maxVoidMinor, ctx.userId],
    );
    for (const code of validated.permissions) {
      await tc.query(
        `INSERT INTO user_outlet_permissions (user_id, outlet_id, permission_code, tenant_id)
         VALUES ($1, $2, $3, $4)`,
        [userId, outletId, code, ctx.tenantId],
      );
    }
    await bumpCursorAndNotify(tc, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tc, {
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

/**
 * Grants a user access to an outlet OR updates their per-outlet permissions/caps/status.
 * Strictly isolated to `outletId` — never mutates other outlets or wipes global sessions.
 */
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

  await withTenantTx(ctx.tenantId, async (tc) => {
    await tc.query(
      `INSERT INTO user_outlet_access (
         tenant_id, user_id, outlet_id, title, max_discount_bps, max_void_minor,
         is_active, updated_by_user_id, version
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)
       ON CONFLICT (user_id, outlet_id)
       DO UPDATE SET
         title = EXCLUDED.title,
         max_discount_bps = EXCLUDED.max_discount_bps,
         max_void_minor = EXCLUDED.max_void_minor,
         is_active = EXCLUDED.is_active,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         version = user_outlet_access.version + 1`,
      [ctx.tenantId, userId, outletId, title, maxDiscountBps, maxVoidMinor, isActive, ctx.userId],
    );

    await tc.query(
      'DELETE FROM user_outlet_permissions WHERE user_id = $1 AND outlet_id = $2 AND tenant_id = $3',
      [userId, outletId, ctx.tenantId],
    );
    for (const code of validated.permissions) {
      await tc.query(
        `INSERT INTO user_outlet_permissions (user_id, outlet_id, permission_code, tenant_id)
         VALUES ($1, $2, $3, $4)`,
        [userId, outletId, code, ctx.tenantId],
      );
    }

    await bumpCursorAndNotify(tc, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tc, {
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

  // Backfill primary_outlet_id if the user did not have one yet
  await pool.query(
    'UPDATE users SET primary_outlet_id = COALESCE(primary_outlet_id, $2) WHERE id = $1 AND tenant_id = $3',
    [userId, outletId, ctx.tenantId],
  );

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

  await withTenantTx(ctx.tenantId, async (tc) => {
    await tc.query(
      'DELETE FROM user_outlet_access WHERE tenant_id = $1 AND user_id = $2 AND outlet_id = $3',
      [ctx.tenantId, userId, outletId],
    );
    await bumpCursorAndNotify(tc, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tc, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'OUTLET_ACCESS_REMOVE',
      entityType: 'user',
      entityId: userId,
    });
  });

  // If removed outlet was their primary outlet, move primary pointer to another remaining active outlet
  await pool.query(
    `UPDATE users u
     SET primary_outlet_id = (
       SELECT uoa.outlet_id FROM user_outlet_access uoa
       WHERE uoa.user_id = u.id AND uoa.tenant_id = u.tenant_id AND uoa.is_active = TRUE
       ORDER BY uoa.created_at ASC
       LIMIT 1
     )
     WHERE u.id = $1 AND u.tenant_id = $2 AND u.primary_outlet_id = $3`,
    [userId, ctx.tenantId, outletId],
  );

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
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users
       SET full_name = COALESCE($2, full_name),
           phone = CASE WHEN $3::boolean THEN $4 ELSE phone END,
           can_access_multiple_outlets = COALESCE($5, can_access_multiple_outlets),
           primary_outlet_id = CASE WHEN $6::boolean THEN $7 ELSE primary_outlet_id END
       WHERE id = $1 AND tenant_id = $8`,
      [
        userId,
        fullName ?? null,
        phone !== undefined,
        phone ? normalizePhone(phone) : null,
        canAccessMultipleOutlets ?? null,
        primaryOutletId !== undefined,
        primaryOutletId ?? null,
        ctx.tenantId,
      ],
    );
    if (newHash) {
      await client.query(
        `UPDATE auth_accounts SET password = $2, updated_at = now()
         WHERE user_id = $1 AND provider_id = 'credential'`,
        [userId, newHash],
      );
      await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [userId]);
    }
    await recordAudit(client, {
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
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // Sync updated profile/hash to every outlet where this user has access
  await withTenantTx(ctx.tenantId, async (tc) => {
    const outs = await tc.query<{ outlet_id: string }>(
      'SELECT outlet_id FROM user_outlet_access WHERE tenant_id = $1 AND user_id = $2',
      [ctx.tenantId, userId],
    );
    for (const o of outs.rows) {
      await tc.query(
        'UPDATE user_outlet_access SET version = version + 1 WHERE user_id = $1 AND outlet_id = $2',
        [userId, o.outlet_id],
      );
      await bumpCursorAndNotify(tc, ctx.tenantId, o.outlet_id, 'staff_version', 'STAFF_UPDATED');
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
      error: 'Only the Owner or an admin across all of this user\'s outlets can suspend them globally.',
    };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'UPDATE users SET is_active = $2 WHERE id = $1 AND tenant_id = $3',
      [userId, isActive, ctx.tenantId],
    );
    if (!isActive) {
      await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [userId]);
    }
    await recordAudit(client, {
      tenantId: ctx.tenantId,
      outletId: ctx.activeOutlet.outletId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: isActive ? 'STAFF_GLOBAL_REACTIVATE' : 'STAFF_GLOBAL_SUSPEND',
      entityType: 'user',
      entityId: userId,
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // Push immediate POS purge/restore to every outlet this user belongs to
  await withTenantTx(ctx.tenantId, async (tc) => {
    const outs = await tc.query<{ outlet_id: string }>(
      'SELECT outlet_id FROM user_outlet_access WHERE tenant_id = $1 AND user_id = $2',
      [ctx.tenantId, userId],
    );
    for (const o of outs.rows) {
      await tc.query(
        'UPDATE user_outlet_access SET version = version + 1 WHERE user_id = $1 AND outlet_id = $2',
        [userId, o.outlet_id],
      );
      await bumpCursorAndNotify(tc, ctx.tenantId, o.outlet_id, 'staff_version', 'STAFF_UPDATED');
    }
  });

  revalidatePath('/staff');
  revalidatePath('/');
  return {
    ok: true,
    message: isActive ? 'Account reactivated.' : 'Account suspended globally & signed out.',
  };
}
