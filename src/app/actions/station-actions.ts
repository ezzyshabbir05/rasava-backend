'use server';

import { createHash } from 'node:crypto';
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

  if (!r) return { ok: false, error: 'Pairing code not found or expired.' };
  if (r.status !== 'PENDING' || r.expiresAt.getTime() <= Date.now()) {
    return { ok: false, error: `This pairing code is no longer active (${r.status}).` };
  }

  const st = await withTenantTx(ctx.tenantId, async (tx) => {
    const [row] = await tx
      .select({ status: outletMasterStations.status, stationCode: outletMasterStations.stationCode })
      .from(outletMasterStations)
      .where(eq(outletMasterStations.outletId, outletId))
      .limit(1);
    return row ?? null;
  });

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

  const readiness = await withTenantTx(ctx.tenantId, async (tx) => {
    const [lic] = await tx
      .select({
        status: outletLicenses.status,
        validUntil: outletLicenses.validUntil,
        graceUntil: outletLicenses.graceUntil,
      })
      .from(outletLicenses)
      .where(eq(outletLicenses.outletId, params.outletId))
      .limit(1);

    const now = Date.now();
    const allowsPos =
      lic &&
      (lic.status === 'ACTIVE' || lic.status === 'GRACE_PERIOD') &&
      (!lic.graceUntil || lic.graceUntil.getTime() >= now);

    const [st] = await tx
      .select({
        id: outletMasterStations.id,
        stationCode: outletMasterStations.stationCode,
        status: outletMasterStations.status,
      })
      .from(outletMasterStations)
      .where(eq(outletMasterStations.outletId, params.outletId))
      .for('update');

    return { allowsPos: Boolean(allowsPos), station: st ?? null };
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
      error: `Host Terminal ${readiness.station.stationCode} is already active. Confirm replacement to continue.`,
    };
  }

  const result = await db.transaction(async (tx) => {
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
      return { ok: false as const, error: 'Pairing code expired or already used.' };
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
        readiness.station!.status === 'ACTIVE'
          ? 'STATION_PAIRING_APPROVE_REPLACE'
          : 'STATION_PAIRING_APPROVE',
      entityType: 'pairing_request',
      entityId: req.id,
      metadata: { stationCode: readiness.station!.stationCode },
    });

    return { ok: true as const };
  });

  if (!result.ok) return result;

  revalidatePath('/devices');
  return {
    ok: true,
    data: { stationCode: readiness.station.stationCode },
    message: `Approved link for ${readiness.station.stationCode}.`,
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
  await db
    .update(pairingRequests)
    .set({ status: 'REJECTED', rejectedReason: 'Declined from dashboard' })
    .where(and(eq(pairingRequests.userCodeHash, hash), eq(pairingRequests.status, 'PENDING')));
  return { ok: true, message: 'Pairing request rejected.' };
}

export async function revokeStationAction(outletId: string): Promise<ActionResult> {
  const { ctx, outlet } = await requireOutletPermission(outletId, 'web.devices.manage');
  try {
    await withTenantTx(ctx.tenantId, async (tx) => {
      const [st] = await tx
        .update(outletMasterStations)
        .set({ status: 'REVOKED', hardwareIdHash: null, devicePubkeyB64: null })
        .where(and(eq(outletMasterStations.outletId, outletId), eq(outletMasterStations.status, 'ACTIVE')))
        .returning({ id: outletMasterStations.id, stationCode: outletMasterStations.stationCode });

      if (!st) throw new Error('STATION_NOT_ACTIVE');

      await tx.delete(masterStationTokens).where(eq(masterStationTokens.stationId, st.id));
      await tx
        .update(outletLicenses)
        .set({ licenseVersion: sql`${outletLicenses.licenseVersion} + 1` })
        .where(eq(outletLicenses.outletId, outletId));
      await tx.insert(masterStationEvents).values({
        tenantId: ctx.tenantId,
        outletId,
        stationId: st.id,
        eventType: 'REVOKED',
        actorUserId: ctx.userId,
        actorRole: outlet.title,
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
        entityId: st.id,
        metadata: { stationCode: st.stationCode },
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
