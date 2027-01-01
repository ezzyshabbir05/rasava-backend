'use server';

import { revalidatePath } from 'next/cache';
import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  masterStationEvents,
  masterStationTokens,
  outletLicenses,
  outletMasterStations,
  pairingRequests,
} from '@/db/schema';
import { notifyOutletEvent, recordAudit, withTenantTx } from '@/db/rls';
import { requireOutletPermission } from '@/lib/authz';
import { isValidPairingCode } from '@/lib/validators';
import { codePrefix, hashUserCode } from '@/lib/station/pairing-code';
import { deriveEffectiveStatus, parseLicenseStatus } from '@/lib/station/licensing';
import { checkPairingRateLimit, recordPairingAttempt } from '@/lib/station/station-ops';
import { StationError } from '@/lib/station/protocol';
import type { ActionResult } from './auth-actions';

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
  activeLanClientsCount: number;
}

export async function lookupPairingCodeAction(
  outletId: string,
  rawCode: string,
): Promise<ActionResult<PairingLookupDto>> {
  const { ctx } = await requireOutletPermission(outletId, 'web.devices.manage');
  const rateKey = `user:${ctx.userId}`;
  try {
    await checkPairingRateLimit(db, 'LOOKUP', rateKey, 10, 10, 25);
  } catch (err) {
    if (err instanceof StationError) {
      return { ok: false, error: err.message };
    }
    throw err;
  }

  if (!isValidPairingCode(rawCode)) {
    await recordPairingAttempt(db, 'LOOKUP', rateKey, null, 'BAD_FORMAT', outletId);
    return { ok: false, error: 'Pairing code must be 6 characters (XXX-XXX) without 0, O, 1, or I.' };
  }
  const hash = hashUserCode(rawCode);
  const prefix = codePrefix(rawCode);

  const [r] = await db
    .select({
      id: pairingRequests.id,
      userCodeMasked: pairingRequests.userCodeMasked,
      hostname: pairingRequests.hostname,
      osInfo: pairingRequests.osInfo,
      appVersion: pairingRequests.appVersion,
      ipAddress: pairingRequests.ipAddress,
      status: pairingRequests.status,
      expiresAt: pairingRequests.expiresAt,
    })
    .from(pairingRequests)
    .where(eq(pairingRequests.userCodeHash, hash))
    .limit(1);

  if (!r) {
    await recordPairingAttempt(db, 'LOOKUP', rateKey, prefix, 'NOT_FOUND', outletId);
    return { ok: false, error: 'Pairing code not found or expired.' };
  }
  if (r.status !== 'PENDING' || r.expiresAt.getTime() <= Date.now()) {
    await recordPairingAttempt(db, 'LOOKUP', rateKey, prefix, 'INACTIVE', outletId);
    return { ok: false, error: `This pairing code is no longer active (${r.status}).` };
  }
  await recordPairingAttempt(db, 'LOOKUP', rateKey, prefix, 'SUCCESS', outletId);

  const st = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        status: outletMasterStations.status,
        stationCode: outletMasterStations.stationCode,
        lanClientsSnapshot: outletMasterStations.lanClientsSnapshot,
      })
      .from(outletMasterStations)
      .where(eq(outletMasterStations.outletId, outletId))
      .limit(1);
    return row ?? null;
  });

  const activeLanClientsCount = Array.isArray(st?.lanClientsSnapshot)
    ? st.lanClientsSnapshot.filter(
        (c) => c && typeof c === 'object' && (c as { status?: string }).status === 'ACTIVE',
      ).length
    : 0;

  return {
    ok: true,
    data: {
      requestId: r.id,
      userCodeMasked: r.userCodeMasked,
      hostname: r.hostname,
      osInfo: r.osInfo,
      appVersion: r.appVersion,
      ipAddress: r.ipAddress,
      expiresAt: r.expiresAt.toISOString(),
      currentStationStatus: st?.status ?? null,
      currentStationCode: st?.stationCode ?? null,
      activeLanClientsCount,
    },
  };
}

export async function approvePairingCodeAction(params: {
  outletId: string;
  rawCode: string;
  replaceExisting: boolean;
}): Promise<ActionResult<{ stationCode: string }>> {
  const { ctx, outlet } = await requireOutletPermission(params.outletId, 'web.devices.manage');
  const rateKey = `user:${ctx.userId}`;
  try {
    await checkPairingRateLimit(db, 'APPROVE', rateKey, 10, 10, 25);
  } catch (err) {
    if (err instanceof StationError) {
      return { ok: false, error: err.message };
    }
    throw err;
  }

  if (!isValidPairingCode(params.rawCode)) {
    await recordPairingAttempt(db, 'APPROVE', rateKey, null, 'BAD_FORMAT', params.outletId);
    return { ok: false, error: 'Invalid pairing code format.' };
  }
  const hash = hashUserCode(params.rawCode);
  const prefix = codePrefix(params.rawCode);

  const result = await withTenantTx(ctx.tenantId, async (tx) => {
    // Lock order matches /pairing/poll: pairing_requests -> outlet_licenses -> outlet_master_stations.
    const [req] = await tx
      .select({
        id: pairingRequests.id,
        status: pairingRequests.status,
        expiresAt: pairingRequests.expiresAt,
      })
      .from(pairingRequests)
      .where(eq(pairingRequests.userCodeHash, hash))
      .for('update');

    if (!req || req.status !== 'PENDING' || req.expiresAt.getTime() <= Date.now()) {
      return { ok: false as const, error: 'Pairing code expired or already used.', outcome: 'NOT_FOUND' };
    }

    const [lic] = await tx
      .select({
        status: outletLicenses.status,
        validUntil: outletLicenses.validUntil,
        graceUntil: outletLicenses.graceUntil,
      })
      .from(outletLicenses)
      .where(eq(outletLicenses.outletId, params.outletId))
      .for('update');

    const effectiveStatus = lic
      ? deriveEffectiveStatus(
          parseLicenseStatus(lic.status),
          lic.validUntil,
          lic.graceUntil,
          new Date(),
        )
      : 'PENDING_ACTIVATION';
    const allowsPos = effectiveStatus === 'ACTIVE' || effectiveStatus === 'GRACE_PERIOD';

    if (!allowsPos) {
      return { ok: false as const, error: 'Activate outlet licensing before linking a Host Terminal.', outcome: 'LICENSE_INACTIVE' };
    }

    const [st] = await tx
      .select({
        id: outletMasterStations.id,
        stationCode: outletMasterStations.stationCode,
        status: outletMasterStations.status,
      })
      .from(outletMasterStations)
      .where(eq(outletMasterStations.outletId, params.outletId))
      .for('update');

    if (!st) {
      return { ok: false as const, error: 'Outlet Master Station record missing.', outcome: 'MISSING_STATION' };
    }
    if (st.status === 'ACTIVE' && !params.replaceExisting) {
      return {
        ok: false as const,
        error: `Host Terminal ${st.stationCode} is already active. Confirm replacement to continue.`,
        outcome: 'NEEDS_REPLACE',
      };
    }

    await tx
      .update(pairingRequests)
      .set({ status: 'EXPIRED' })
      .where(
        and(
          eq(pairingRequests.approvedOutletId, params.outletId),
          eq(pairingRequests.status, 'APPROVED'),
          ne(pairingRequests.id, req.id),
        ),
      );

    await tx
      .update(pairingRequests)
      .set({
        status: 'APPROVED',
        approvedTenantId: ctx.tenantId,
        approvedOutletId: params.outletId,
        approvedByUserId: ctx.userId,
        approvedAt: sql`now()`,
      })
      .where(eq(pairingRequests.id, req.id));

    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId: params.outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action:
        st.status === 'ACTIVE'
          ? 'STATION_PAIRING_APPROVE_REPLACE'
          : 'STATION_PAIRING_APPROVE',
      entityType: 'pairing_request',
      entityId: req.id,
      metadata: { stationCode: st.stationCode },
    });

    return { ok: true as const, stationCode: st.stationCode };
  });

  if (!result.ok) {
    await recordPairingAttempt(db, 'APPROVE', rateKey, prefix, result.outcome, params.outletId);
    return { ok: false, error: result.error };
  }
  await recordPairingAttempt(db, 'APPROVE', rateKey, prefix, 'SUCCESS', params.outletId);

  revalidatePath('/devices');
  return {
    ok: true,
    data: { stationCode: result.stationCode },
    message: `Approved link for ${result.stationCode}.`,
  };
}

export async function rejectPairingCodeAction(
  outletId: string,
  rawCode: string,
): Promise<ActionResult> {
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.devices.manage');
  const rateKey = `user:${ctx.userId}`;
  try {
    await checkPairingRateLimit(db, 'REJECT', rateKey, 10, 10, 25);
  } catch (err) {
    if (err instanceof StationError) {
      return { ok: false, error: err.message };
    }
    throw err;
  }

  if (!isValidPairingCode(rawCode)) {
    await recordPairingAttempt(db, 'REJECT', rateKey, null, 'BAD_FORMAT', outletId);
    return { ok: false, error: 'Invalid pairing code format.' };
  }
  const hash = hashUserCode(rawCode);
  const prefix = codePrefix(rawCode);
  const rejected = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .update(pairingRequests)
      .set({ status: 'REJECTED', rejectedReason: 'Declined from dashboard' })
      .where(and(eq(pairingRequests.userCodeHash, hash), eq(pairingRequests.status, 'PENDING')))
      .returning({ id: pairingRequests.id });
    if (!row) return null;
    await recordAudit(tx, {
      tenantId: ctx.tenantId,
      outletId,
      actorUserId: ctx.userId,
      actorRole: outlet.title,
      action: 'STATION_PAIRING_REJECT',
      entityType: 'pairing_request',
      entityId: row.id,
    });
    return row;
  });
  if (!rejected) {
    await recordPairingAttempt(db, 'REJECT', rateKey, prefix, 'NOT_FOUND', outletId);
    return { ok: false, error: 'Pairing code expired or already processed.' };
  }
  await recordPairingAttempt(db, 'REJECT', rateKey, prefix, 'SUCCESS', outletId);
  return { ok: true, message: 'Pairing request rejected.' };
}

export async function revokeStationAction(outletId: string): Promise<ActionResult> {
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.devices.manage');
  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      const [prev] = await tx
        .select({
          id: outletMasterStations.id,
          stationCode: outletMasterStations.stationCode,
          hostname: outletMasterStations.hostname,
          hardwareIdHash: outletMasterStations.hardwareIdHash,
        })
        .from(outletMasterStations)
        .where(and(eq(outletMasterStations.outletId, outletId), eq(outletMasterStations.status, 'ACTIVE')))
        .for('update');

      if (!prev) throw new Error('STATION_NOT_ACTIVE');

      await tx
        .update(outletMasterStations)
        .set({ status: 'REVOKED', hardwareIdHash: null, devicePubkeyB64: null })
        .where(eq(outletMasterStations.id, prev.id));

      await tx.delete(masterStationTokens).where(eq(masterStationTokens.stationId, prev.id));
      await tx
        .update(pairingRequests)
        .set({ status: 'EXPIRED' })
        .where(
          and(
            eq(pairingRequests.approvedOutletId, outletId),
            eq(pairingRequests.status, 'APPROVED'),
          ),
        );
      await tx
        .update(outletLicenses)
        .set({ licenseVersion: sql`${outletLicenses.licenseVersion} + 1` })
        .where(eq(outletLicenses.outletId, outletId));
      await tx.insert(masterStationEvents).values({
        tenantId: ctx.tenantId,
        outletId,
        stationId: prev.id,
        eventType: 'REVOKED',
        actorUserId: ctx.userId,
        actorRole: outlet.title,
        hostname: prev.hostname,
        hardwareIdHash: prev.hardwareIdHash,
        reason: 'Revoked from dashboard',
      });
      await notifyOutletEvent(tx, outletId, 'STATION_REVOKED');
      await recordAudit(tx, {
        tenantId: ctx.tenantId,
        outletId,
        actorUserId: ctx.userId,
        actorRole: outlet.title,
        action: 'STATION_REVOKE',
        entityType: 'master_station',
        entityId: prev.id,
        metadata: { stationCode: prev.stationCode },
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
