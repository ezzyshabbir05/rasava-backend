'use server';

import { createHash } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { pool } from '@/db';
import { notifyOutletEvent, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import { isValidPairingCode } from '@/lib/validators';
import { normalizePairingCode } from '@/lib/format';
import type { ActionResult } from './auth-actions';

function hashUserCode(raw: string): string {
  const clean = normalizePairingCode(raw);
  return createHash('sha256').update(clean).digest('hex');
}

export interface PairingLookupDto {
  requestId: string;
  userCodeMasked: string;
  hostname: string | null;
  osInfo: string | null;
  appVersion: string | null;
  ipAddress: string | null;
  expiresAt: string;
  currentStationStatus: string | null;
  currentStationCode: string | null;
}

export async function lookupPairingCodeAction(
  outletId: string,
  rawCode: string,
): Promise<ActionResult<PairingLookupDto>> {
  const { ctx } = await requireOutletPermission(outletId, 'web.devices.manage');
  if (!isValidPairingCode(rawCode)) {
    return { ok: false, error: 'Pairing code must be 6 characters (XXX-XXX) without 0, O, 1, or I.' };
  }
  const hash = hashUserCode(rawCode);

  const reqRes = await pool.query<{
    id: string;
    user_code_masked: string;
    hostname: string | null;
    os_info: string | null;
    app_version: string | null;
    ip_address: string | null;
    status: string;
    expires_at: Date;
  }>(
    `SELECT id, user_code_masked, hostname, os_info, app_version, ip_address, status::text AS status, expires_at
     FROM pairing_requests WHERE user_code_hash = $1`,
    [hash],
  );
  const r = reqRes.rows[0];
  if (!r) return { ok: false, error: 'Pairing code not found or expired.' };
  if (r.status !== 'PENDING' || r.expires_at.getTime() <= Date.now()) {
    return { ok: false, error: `This pairing code is no longer active (${r.status}).` };
  }

  const st = await withTenantTx(ctx.tenantId, async (client) => {
    const res = await client.query<{ status: string; station_code: string }>(
      'SELECT status::text AS status, station_code FROM outlet_master_stations WHERE outlet_id = $1',
      [outletId],
    );
    return res.rows[0] ?? null;
  });

  return {
    ok: true,
    data: {
      requestId: r.id,
      userCodeMasked: r.user_code_masked,
      hostname: r.hostname,
      osInfo: r.os_info,
      appVersion: r.app_version,
      ipAddress: r.ip_address,
      expiresAt: r.expires_at.toISOString(),
      currentStationStatus: st?.status ?? null,
      currentStationCode: st?.station_code ?? null,
    },
  };
}

export async function approvePairingCodeAction(params: {
  outletId: string;
  rawCode: string;
  replaceExisting: boolean;
}): Promise<ActionResult<{ stationCode: string }>> {
  const { ctx, outlet } = await requireOutletPermission(params.outletId, 'web.devices.manage');
  if (!isValidPairingCode(params.rawCode)) {
    return { ok: false, error: 'Invalid pairing code format.' };
  }
  const hash = hashUserCode(params.rawCode);

  const readiness = await withTenantTx(ctx.tenantId, async (client) => {
    const licRes = await client.query<{
      status: string;
      valid_until: Date | null;
      grace_until: Date | null;
    }>(
      'SELECT status::text AS status, valid_until, grace_until FROM outlet_licenses WHERE outlet_id = $1',
      [params.outletId],
    );
    const lic = licRes.rows[0];
    const now = Date.now();
    const allowsPos =
      lic &&
      (lic.status === 'ACTIVE' || lic.status === 'GRACE_PERIOD') &&
      (!lic.grace_until || lic.grace_until.getTime() >= now);

    const stRes = await client.query<{ id: string; station_code: string; status: string }>(
      'SELECT id, station_code, status::text AS status FROM outlet_master_stations WHERE outlet_id = $1 FOR UPDATE',
      [params.outletId],
    );
    return { allowsPos: Boolean(allowsPos), station: stRes.rows[0] ?? null };
  });

  if (!readiness.allowsPos) {
    return { ok: false, error: 'Activate outlet licensing before linking a Host Terminal.' };
  }
  if (!readiness.station) {
    return { ok: false, error: 'Outlet Master Station record missing.' };
  }
  if (readiness.station.status === 'ACTIVE' && !params.replaceExisting) {
    return {
      ok: false,
      error: `Host Terminal ${readiness.station.station_code} is already active. Confirm replacement to continue.`,
    };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const reqRes = await client.query<{ id: string; status: string; expires_at: Date }>(
      'SELECT id, status::text AS status, expires_at FROM pairing_requests WHERE user_code_hash = $1 FOR UPDATE',
      [hash],
    );
    const req = reqRes.rows[0];
    if (!req || req.status !== 'PENDING' || req.expires_at.getTime() <= Date.now()) {
      await client.query('ROLLBACK');
      return { ok: false, error: 'Pairing code expired or already used.' };
    }

    await client.query(
      `UPDATE pairing_requests SET status = 'EXPIRED'
       WHERE approved_outlet_id = $1 AND status = 'APPROVED' AND id <> $2`,
      [params.outletId, req.id],
    );
    await client.query(
      `UPDATE pairing_requests
       SET status = 'APPROVED',
           approved_tenant_id = $2,
           approved_outlet_id = $3,
           approved_by_user_id = $4,
           approved_at = now()
       WHERE id = $1`,
      [req.id, ctx.tenantId, params.outletId, ctx.userId],
    );
    await recordAudit(client, {
      tenantId: ctx.tenantId,
      outletId: params.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.roleName,
      action:
        readiness.station.status === 'ACTIVE'
          ? 'STATION_PAIRING_APPROVE_REPLACE'
          : 'STATION_PAIRING_APPROVE',
      entityType: 'pairing_request',
      entityId: req.id,
      metadata: { stationCode: readiness.station.station_code },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  revalidatePath('/devices');
  return {
    ok: true,
    data: { stationCode: readiness.station.station_code },
    message: `Approved link for ${readiness.station.station_code}.`,
  };
}

export async function rejectPairingCodeAction(
  outletId: string,
  rawCode: string,
): Promise<ActionResult> {
  await requireOutletPermission(outletId, 'web.devices.manage');
  if (!isValidPairingCode(rawCode)) {
    return { ok: false, error: 'Invalid pairing code format.' };
  }
  const hash = hashUserCode(rawCode);
  await pool.query(
    `UPDATE pairing_requests
     SET status = 'REJECTED', rejected_reason = 'Declined from dashboard'
     WHERE user_code_hash = $1 AND status = 'PENDING'`,
    [hash],
  );
  return { ok: true, message: 'Pairing request rejected.' };
}

export async function revokeStationAction(outletId: string): Promise<ActionResult> {
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.devices.manage');
  try {
    await withTenantTx(ctx.tenantId, async (client) => {
      const res = await client.query<{ id: string; station_code: string }>(
        `UPDATE outlet_master_stations
         SET status = 'REVOKED', hardware_id_hash = NULL, device_pubkey_b64 = NULL
         WHERE outlet_id = $1 AND status = 'ACTIVE'
         RETURNING id, station_code`,
        [outletId],
      );
      const st = res.rows[0];
      if (!st) throw new Error('STATION_NOT_ACTIVE');

      await client.query('DELETE FROM master_station_tokens WHERE station_id = $1', [st.id]);
      await client.query(
        'UPDATE outlet_licenses SET license_version = license_version + 1 WHERE outlet_id = $1',
        [outletId],
      );
      await client.query(
        `INSERT INTO master_station_events (tenant_id, outlet_id, station_id, event_type, actor_user_id, actor_role, reason)
         VALUES ($1, $2, $3, 'REVOKED', $4, $5, 'Revoked from dashboard')`,
        [ctx.tenantId, outletId, st.id, ctx.userId, outlet.roleName],
      );
      await notifyOutletEvent(client, outletId, 'STATION_REVOKED');
      await recordAudit(client, {
        tenantId: ctx.tenantId,
        outletId,
        actorUserId: ctx.userId,
        actorRole: outlet.roleName,
        action: 'STATION_REVOKE',
        entityType: 'master_station',
        entityId: st.id,
        metadata: { stationCode: st.station_code },
      });
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'STATION_NOT_ACTIVE') {
      return { ok: false, error: 'No active Host Terminal to revoke.' };
    }
    throw e;
  }

  revalidatePath('/devices');
  return { ok: true, message: 'Host Terminal revoked and disconnected.' };
}
