'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { pool } from '@/db';
import { bumpCursorAndNotify, recordAudit, withTenantTx } from '@/db/rls';
import { hashPasswordArgon2 } from '@/lib/auth';
import { requireOutletPermission } from '@/lib/authz';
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
  roleId: z.string().uuid(),
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(100),
  username: z.string().trim().optional(),
  email: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  password: z.string().min(6, 'Password must be at least 6 characters.').max(128),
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

export async function createUniversalUserAction(
  input: z.infer<typeof createMemberSchema>,
): Promise<ActionResult<{ userId: string; username: string; email: string }>> {
  const parsed = createMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid user details.' };
  }
  const { outletId, roleId, fullName, password } = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.staff.manage');

  // Verify role belongs to tenant and non-owner cannot assign owner role
  const roleCheck = await withTenantTx(ctx.tenantId, async (client) => {
    const r = await client.query<{ id: string; name: string; is_owner_role: boolean }>(
      'SELECT id, name, is_owner_role FROM staff_roles WHERE id = $1 AND tenant_id = $2',
      [roleId, ctx.tenantId],
    );
    return r.rows[0] ?? null;
  });
  if (!roleCheck) {
    return { ok: false, error: 'Selected role was not found.' };
  }
  if (roleCheck.is_owner_role && !outlet.isOwnerRole) {
    return { ok: false, error: 'Only an Owner can assign the Owner role.' };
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
      `INSERT INTO users
         (tenant_id, email, has_real_email, email_verified, username, display_username, phone, full_name, platform_role, is_active)
       VALUES ($1, $2, $3, FALSE, $4, $4, $5, $6, 'USER', TRUE)
       RETURNING id`,
      [ctx.tenantId, email, hasRealEmail, username, phone, fullName],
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
      `INSERT INTO user_outlet_assignments (tenant_id, user_id, outlet_id, role_id, is_active)
       VALUES ($1, $2, $3, $4, TRUE)`,
      [ctx.tenantId, userId, outletId, roleId],
    );
    await bumpCursorAndNotify(tc, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tc, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.roleName,
      action: 'STAFF_CREATE',
      entityType: 'user',
      entityId: userId,
      metadata: { username, roleName: roleCheck.name, hasRealEmail },
    });
  });

  revalidatePath('/staff');
  return {
    ok: true,
    data: { userId, username, email },
    message: `Created @${username} (${roleCheck.name}).`,
  };
}

const updateMemberSchema = z.object({
  outletId: z.string().uuid(),
  userId: z.string().uuid(),
  roleId: z.string().uuid().optional(),
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().optional(),
  isActive: z.boolean().optional(),
  newPassword: z.string().min(6).max(128).optional().or(z.literal('')),
});

export async function updateUniversalUserAction(
  input: z.infer<typeof updateMemberSchema>,
): Promise<ActionResult> {
  const parsed = updateMemberSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' };
  }
  const { outletId, userId, roleId, fullName, phone, isActive, newPassword } = parsed.data;
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.staff.manage');

  if (roleId) {
    const r = await withTenantTx(ctx.tenantId, async (client) => {
      const res = await client.query<{ is_owner_role: boolean }>(
        'SELECT is_owner_role FROM staff_roles WHERE id = $1 AND tenant_id = $2',
        [roleId, ctx.tenantId],
      );
      return res.rows[0] ?? null;
    });
    if (!r) return { ok: false, error: 'Selected role not found.' };
    if (r.is_owner_role && !outlet.isOwnerRole) {
      return { ok: false, error: 'Only an Owner can assign the Owner role.' };
    }
  }

  // Prevent disabling yourself
  if (userId === ctx.userId && isActive === false) {
    return { ok: false, error: 'You cannot deactivate your own account.' };
  }

  await withTenantTx(ctx.tenantId, async (tc) => {
    await tc.query(
      `UPDATE user_outlet_assignments
       SET role_id = COALESCE($3, role_id),
           is_active = COALESCE($4, is_active),
           version = version + 1
       WHERE tenant_id = $1 AND outlet_id = $2 AND user_id = $5`,
      [ctx.tenantId, outletId, roleId ?? null, isActive ?? null, userId],
    );
    await bumpCursorAndNotify(tc, ctx.tenantId, outletId, 'staff_version', 'STAFF_UPDATED');
    await recordAudit(tc, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.roleName,
      action: 'STAFF_UPDATE',
      entityType: 'user',
      entityId: userId,
      metadata: { roleId, isActive, passwordReset: Boolean(newPassword) },
    });
  });

  if (fullName || phone !== undefined || isActive === false || newPassword) {
    const newHash = newPassword ? await hashPasswordArgon2(newPassword) : null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (fullName || phone !== undefined) {
        await client.query(
          `UPDATE users
           SET full_name = COALESCE($2, full_name),
               phone = CASE WHEN $3::boolean THEN $4 ELSE phone END
           WHERE id = $1 AND tenant_id = $5`,
          [
            userId,
            fullName ?? null,
            phone !== undefined,
            phone ? normalizePhone(phone) : null,
            ctx.tenantId,
          ],
        );
      }
      if (newHash) {
        await client.query(
          `UPDATE auth_accounts SET password = $2, updated_at = now()
           WHERE user_id = $1 AND provider_id = 'credential'`,
          [userId, newHash],
        );
        await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [userId]);
      }
      if (isActive === false) {
        await client.query('DELETE FROM auth_sessions WHERE user_id = $1', [userId]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  revalidatePath('/staff');
  return { ok: true, message: 'Team member updated.' };
}

const roleSchema = z.object({
  outletId: z.string().uuid(),
  roleId: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Role name is required.').max(64),
  description: z.string().trim().max(240).default(''),
  permissions: z.array(z.string()),
  maxDiscountBps: z.number().int().min(0).max(10_000),
  maxVoidMinor: z.number().int().min(0).max(100_000_000),
});

export async function saveRoleAction(input: z.infer<typeof roleSchema>): Promise<ActionResult> {
  const parsed = roleSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid role.' };
  }
  const { outletId, roleId, name, description, permissions, maxDiscountBps, maxVoidMinor } =
    parsed.data;
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.staff.manage');

  const validated = normalizeAndValidatePermissions(permissions);
  if (!validated.ok) {
    return { ok: false, error: `Unknown permission(s): ${validated.invalid.join(', ')}` };
  }
  const escalated = findEscalatedPermissions(
    outlet.isOwnerRole,
    outlet.permissions,
    validated.permissions,
  );
  if (escalated.length > 0) {
    return {
      ok: false,
      error: `Cannot grant permissions your own role does not hold: ${escalated.join(', ')}`,
    };
  }

  const affectedOutlets = await withTenantTx(ctx.tenantId, async (tc) => {
    let targetRoleId = roleId;
    if (targetRoleId) {
      const existing = await tc.query<{ is_owner_role: boolean }>(
        'SELECT is_owner_role FROM staff_roles WHERE id = $1 AND tenant_id = $2',
        [targetRoleId, ctx.tenantId],
      );
      const row = existing.rows[0];
      if (!row) throw new Error('ROLE_NOT_FOUND');
      if (row.is_owner_role) throw new Error('CANNOT_EDIT_OWNER_ROLE');

      await tc.query(
        `UPDATE staff_roles
         SET name = $2, description = $3, max_discount_bps = $4, max_void_minor = $5, version = version + 1
         WHERE id = $1 AND tenant_id = $6`,
        [targetRoleId, name, description, maxDiscountBps, maxVoidMinor, ctx.tenantId],
      );
      await tc.query(
        'DELETE FROM staff_role_permissions WHERE role_id = $1 AND tenant_id = $2',
        [targetRoleId, ctx.tenantId],
      );
    } else {
      const ins = await tc.query<{ id: string }>(
        `INSERT INTO staff_roles (tenant_id, name, description, is_owner_role, max_discount_bps, max_void_minor)
         VALUES ($1, $2, $3, FALSE, $4, $5)
         RETURNING id`,
        [ctx.tenantId, name, description, maxDiscountBps, maxVoidMinor],
      );
      targetRoleId = ins.rows[0]!.id;
    }

    for (const code of validated.permissions) {
      await tc.query(
        'INSERT INTO staff_role_permissions (role_id, permission_code, tenant_id) VALUES ($1, $2, $3)',
        [targetRoleId, code, ctx.tenantId],
      );
    }

    const outs = await tc.query<{ outlet_id: string }>(
      'SELECT DISTINCT outlet_id FROM user_outlet_assignments WHERE role_id = $1 AND tenant_id = $2',
      [targetRoleId, ctx.tenantId],
    );
    for (const o of outs.rows) {
      await bumpCursorAndNotify(tc, ctx.tenantId, o.outlet_id, 'staff_version', 'STAFF_UPDATED');
    }

    await recordAudit(tc, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.roleName,
      action: roleId ? 'ROLE_UPDATE' : 'ROLE_CREATE',
      entityType: 'staff_role',
      entityId: targetRoleId,
      metadata: { name, permissionsCount: validated.permissions.length },
    });

    return outs.rows.map((o) => o.outlet_id);
  }).catch((err: Error & { code?: string }) => {
    if (err.message === 'ROLE_NOT_FOUND') return { err: 'Role not found.' };
    if (err.message === 'CANNOT_EDIT_OWNER_ROLE') return { err: 'The Owner role is locked and holds all permissions.' };
    if (err.code === '23505') return { err: 'A role with that name already exists.' };
    throw err;
  });

  if (affectedOutlets && !Array.isArray(affectedOutlets)) {
    return { ok: false, error: affectedOutlets.err };
  }

  revalidatePath('/staff');
  return { ok: true, message: roleId ? 'Role updated and synced to POS.' : 'Role created.' };
}
