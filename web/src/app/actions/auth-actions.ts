'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { auth, hashPasswordArgon2, verifyPasswordArgon2 } from '@/lib/auth';
import { ACTIVE_OUTLET_COOKIE, requireWebAccess } from '@/lib/authz';
import { pool } from '@/db';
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
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users
       SET full_name = $2,
           phone = COALESCE($3, phone),
           must_change_password = FALSE,
           setup_completed_at = COALESCE(setup_completed_at, now())
       WHERE id = $1`,
      [ctx.userId, parsed.data.fullName, phoneVal],
    );
    await client.query(
      `INSERT INTO auth_accounts (user_id, account_id, provider_id, password)
       VALUES ($1, $2, 'credential', $3)
       ON CONFLICT (provider_id, account_id)
       DO UPDATE SET password = EXCLUDED.password, updated_at = now()`,
      [ctx.userId, ctx.userId, newHash],
    );
    // Revoke other active sessions after password change
    await client.query(
      'DELETE FROM auth_sessions WHERE user_id = $1 AND id <> $2',
      [ctx.userId, ctx.sessionId],
    );
    await recordAudit(client, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: 'ACCOUNT_SETUP_COMPLETE',
      entityType: 'user',
      entityId: ctx.userId,
      metadata: { passwordChanged: true },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // Sync updated Argon2id hash to all relevant outlets so POS offline login updates too
  await withTenantTx(ctx.tenantId, async (tc) => {
    if (ctx.isOwner) {
      const outs = await tc.query<{ id: string }>(
        'SELECT id FROM outlets WHERE tenant_id = $1 AND is_active = TRUE',
        [ctx.tenantId],
      );
      for (const o of outs.rows) {
        await bumpCursorAndNotify(tc, ctx.tenantId, o.id, 'staff_version', 'STAFF_UPDATED');
      }
    } else {
      const outs = await tc.query<{ outlet_id: string }>(
        'SELECT outlet_id FROM user_outlet_access WHERE user_id = $1 AND tenant_id = $2 AND is_active = TRUE',
        [ctx.userId, ctx.tenantId],
      );
      for (const o of outs.rows) {
        await tc.query(
          'UPDATE user_outlet_access SET version = version + 1 WHERE user_id = $1 AND outlet_id = $2',
          [ctx.userId, o.outlet_id],
        );
        await bumpCursorAndNotify(tc, ctx.tenantId, o.outlet_id, 'staff_version', 'STAFF_UPDATED');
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

  const accRes = await pool.query<{ password: string | null }>(
    `SELECT password FROM auth_accounts WHERE user_id = $1 AND provider_id = 'credential'`,
    [ctx.userId],
  );
  const existingHash = accRes.rows[0]?.password;
  if (!existingHash || !(await verifyPasswordArgon2({ hash: existingHash, password: parsed.data.currentPassword }))) {
    return { ok: false, error: 'Current password is incorrect.' };
  }

  const newHash = await hashPasswordArgon2(parsed.data.newPassword);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE auth_accounts SET password = $2, updated_at = now()
       WHERE user_id = $1 AND provider_id = 'credential'`,
      [ctx.userId, newHash],
    );
    await client.query(
      'UPDATE users SET must_change_password = FALSE WHERE id = $1',
      [ctx.userId],
    );
    const revoked = await client.query(
      'DELETE FROM auth_sessions WHERE user_id = $1 AND id <> $2',
      [ctx.userId, ctx.sessionId],
    );
    await recordAudit(client, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      actorRole: ctx.activeOutlet.title,
      action: 'USER_PASSWORD_CHANGE',
      entityType: 'user',
      entityId: ctx.userId,
      metadata: { otherSessionsRevoked: revoked.rowCount ?? 0 },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  await withTenantTx(ctx.tenantId, async (tc) => {
    if (ctx.isOwner) {
      const outs = await tc.query<{ id: string }>(
        'SELECT id FROM outlets WHERE tenant_id = $1 AND is_active = TRUE',
        [ctx.tenantId],
      );
      for (const row of outs.rows) {
        await bumpCursorAndNotify(tc, ctx.tenantId, row.id, 'staff_version', 'STAFF_UPDATED');
      }
    } else {
      const outs = await tc.query<{ outlet_id: string }>(
        'SELECT outlet_id FROM user_outlet_access WHERE user_id = $1 AND tenant_id = $2 AND is_active = TRUE',
        [ctx.userId, ctx.tenantId],
      );
      for (const row of outs.rows) {
        await tc.query(
          'UPDATE user_outlet_access SET version = version + 1 WHERE user_id = $1 AND outlet_id = $2',
          [ctx.userId, row.outlet_id],
        );
        await bumpCursorAndNotify(tc, ctx.tenantId, row.outlet_id, 'staff_version', 'STAFF_UPDATED');
      }
    }
  });

  revalidatePath('/settings');
  return { ok: true, message: 'Password updated and other sessions signed out.' };
}

export async function revokeSessionAction(sessionId: string): Promise<ActionResult> {
  const ctx = await requireWebAccess();
  const res = await pool.query(
    'DELETE FROM auth_sessions WHERE id = $1 AND user_id = $2',
    [sessionId, ctx.userId],
  );
  if ((res.rowCount ?? 0) === 0) {
    return { ok: false, error: 'Session not found.' };
  }
  revalidatePath('/settings');
  return { ok: true, message: 'Session signed out.' };
}
