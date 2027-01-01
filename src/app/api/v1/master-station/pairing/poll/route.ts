import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  masterStationTokens,
  outletLicenses,
  outletMasterStations,
  pairingRequests,
} from '@/db/schema';
import { notifyOutletEvent, recordAudit, withAdminTx } from '@/db/rls';
import { generateDeviceToken } from '@/lib/station/crypto';
import { getStationConfig } from '@/lib/station/env';
import {
  deriveEffectiveStatus,
  fetchOutletLicense,
  issueSignedLease,
  loadOutletSnapshot,
  parseLicenseStatus,
} from '@/lib/station/licensing';
import { hashPollSecret } from '@/lib/station/pairing-code';
import {
  checkProtocolCompat,
  extractClientIp,
  readJsonBodyLimited,
  StationError,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';
import {
  checkPairingRateLimit,
  recordPairingAttempt,
  recordStationEvent,
} from '@/lib/station/station-ops';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    checkProtocolCompat(req.headers);
    const body = await readJsonBodyLimited<{ poll_secret?: string; device_pubkey_b64?: string }>(req);
    const ip = extractClientIp(req.headers);
    const ipKey = ip ?? 'unknown';

    await checkPairingRateLimit(db, 'POLL', ipKey, 5, 30, 180);

    const pollRaw = (body.poll_secret ?? '').trim();
    if (!pollRaw) {
      throw StationError.badRequest('MISSING_SESSION_TOKEN', 'Pairing session token is missing.');
    }
    const pubkeyClaim = (body.device_pubkey_b64 ?? '').trim();
    if (!pubkeyClaim) {
      await recordPairingAttempt(db, 'POLL', ipKey, null, 'BAD_PUBKEY', null);
      throw StationError.badRequest('INVALID_TERMINAL_KEY', 'Device public key is required to complete pairing.');
    }
    const pollHash = hashPollSecret(pollRaw);
    const now = new Date();
    const cfg = getStationConfig();

    const outcome = await withAdminTx(async (tx) => {
      const [row] = await tx
        .select({
          id: pairingRequests.id,
          status: pairingRequests.status,
          devicePubkeyB64: pairingRequests.devicePubkeyB64,
          hardwareIdHash: pairingRequests.hardwareIdHash,
          hostname: pairingRequests.hostname,
          osInfo: pairingRequests.osInfo,
          appVersion: pairingRequests.appVersion,
          approvedTenantId: pairingRequests.approvedTenantId,
          approvedOutletId: pairingRequests.approvedOutletId,
          approvedByUserId: pairingRequests.approvedByUserId,
          rejectedReason: pairingRequests.rejectedReason,
          expiresAt: pairingRequests.expiresAt,
        })
        .from(pairingRequests)
        .where(eq(pairingRequests.pollSecretHash, pollHash))
        .for('update');

      if (!row) {
        await recordPairingAttempt(db, 'POLL', ipKey, null, 'NOT_FOUND', null);
        throw StationError.notFound('PAIRING_NOT_FOUND', 'Pairing session not found.');
      }
      if (row.devicePubkeyB64 !== pubkeyClaim) {
        await recordPairingAttempt(db, 'POLL', ipKey, null, 'PUBKEY_MISMATCH', row.approvedOutletId);
        throw StationError.forbidden('PAIRING_KEY_MISMATCH', 'Device key does not match this pairing session.');
      }
      if (row.status === 'CONSUMED') {
        throw StationError.conflict('PAIRING_ALREADY_CONSUMED', 'Pairing session already completed.');
      }
      if (row.status === 'REJECTED') {
        return {
          payload: {
            status: 'REJECTED',
            reason: row.rejectedReason ?? 'Link request was declined from Rasava Meridian.',
          },
          revokedOutletId: null as string | null,
        };
      }
      if (row.status === 'EXPIRED' || new Date(row.expiresAt).getTime() <= now.getTime()) {
        if (row.status !== 'EXPIRED') {
          await tx
            .update(pairingRequests)
            .set({ status: 'EXPIRED' })
            .where(eq(pairingRequests.id, row.id));
        }
        return {
          payload: {
            status: 'EXPIRED',
            reason: 'Pairing code expired. Generate a new code.',
          },
          revokedOutletId: null as string | null,
        };
      }
      if (row.status === 'PENDING') {
        return {
          payload: { status: 'PENDING' },
          revokedOutletId: null as string | null,
        };
      }

      if (!row.approvedTenantId || !row.approvedOutletId) {
        throw StationError.internal('approved pairing request missing outlet_id');
      }
      const tenantId = row.approvedTenantId;
      const outletId = row.approvedOutletId;

      const [licRow] = await tx
        .select({
          id: outletLicenses.id,
          status: outletLicenses.status,
          validUntil: outletLicenses.validUntil,
          graceUntil: outletLicenses.graceUntil,
        })
        .from(outletLicenses)
        .where(eq(outletLicenses.outletId, outletId))
        .for('update');

      if (!licRow) {
        throw StationError.conflict('LICENSE_NOT_ACTIVE', 'Outlet licensing is not active.');
      }
      const effLic = deriveEffectiveStatus(
        parseLicenseStatus(licRow.status),
        licRow.validUntil,
        licRow.graceUntil,
        now,
      );
      if (effLic !== 'ACTIVE' && effLic !== 'GRACE_PERIOD') {
        await tx
          .update(pairingRequests)
          .set({ status: 'EXPIRED' })
          .where(eq(pairingRequests.id, row.id));
        throw StationError.conflict('LICENSE_NOT_ACTIVE', 'Outlet licensing is no longer active.');
      }

      const [st] = await tx
        .select({
          id: outletMasterStations.id,
          stationCode: outletMasterStations.stationCode,
          status: outletMasterStations.status,
        })
        .from(outletMasterStations)
        .where(eq(outletMasterStations.outletId, outletId))
        .for('update');
      if (!st) throw StationError.internal('outlet master station missing');

      const conflicts = await tx
        .select({ id: outletMasterStations.id })
        .from(outletMasterStations)
        .where(
          and(
            eq(outletMasterStations.devicePubkeyB64, row.devicePubkeyB64),
            eq(outletMasterStations.status, 'ACTIVE'),
            ne(outletMasterStations.id, st.id),
          ),
        );
      if (conflicts.length > 0) {
        throw StationError.conflict(
          'STATION_KEY_ALREADY_ACTIVE',
          "This PC's key is already linked to another outlet.",
        );
      }

      const prevStatus = st.status;
      const eventType = prevStatus === 'ACTIVE' ? 'REPLACED' : 'LINKED';
      const reason =
        prevStatus === 'ACTIVE'
          ? 'Replaced previous PC'
          : prevStatus === 'REVOKED'
            ? 'PC re-linked'
            : 'Initial link';

      await tx
        .update(outletMasterStations)
        .set({
          status: 'ACTIVE',
          devicePubkeyB64: row.devicePubkeyB64,
          hardwareIdHash: row.hardwareIdHash,
          hostname: row.hostname,
          osInfo: row.osInfo,
          appVersion: row.appVersion,
          lastIp: ip,
          lastSeenAt: sql`now()`,
          pairedAt: sql`now()`,
        })
        .where(eq(outletMasterStations.id, st.id));

      if (prevStatus === 'ACTIVE') {
        await tx
          .update(outletLicenses)
          .set({ licenseVersion: sql`${outletLicenses.licenseVersion} + 1` })
          .where(eq(outletLicenses.outletId, outletId));
      }

      const { raw: stationToken, hash: tokenHash } = generateDeviceToken();
      await tx
        .insert(masterStationTokens)
        .values({
          stationId: st.id,
          tokenHash,
          prevTokenHash: null,
          prevTokenGraceUntil: null,
          rotatedAt: sql`now()`,
        })
        .onConflictDoUpdate({
          target: masterStationTokens.stationId,
          set: {
            tokenHash,
            prevTokenHash: null,
            prevTokenGraceUntil: null,
            rotatedAt: sql`now()`,
          },
        });

      await tx
        .update(pairingRequests)
        .set({ status: 'CONSUMED', consumedAt: sql`now()` })
        .where(eq(pairingRequests.id, row.id));

      await recordStationEvent(tx, {
        tenantId,
        outletId,
        stationId: st.id,
        eventType,
        hostname: row.hostname,
        hardwareIdHash: row.hardwareIdHash,
        ipAddress: ip,
        actorUserId: row.approvedByUserId,
        actorRole: 'STATION',
        reason,
      });

      await recordAudit(tx, {
        tenantId,
        outletId,
        actorUserId: row.approvedByUserId,
        actorRole: 'STATION',
        action: eventType,
        entityType: 'master_station',
        entityId: st.id,
        metadata: { station_code: st.stationCode, hostname: row.hostname },
        ipAddress: ip,
      });

      const outlet = await loadOutletSnapshot(tx, outletId);
      const license = await fetchOutletLicense(tx, outletId, now);
      const leaseJwt = issueSignedLease(cfg, st.id, st.stationCode, tenantId, outletId, license, now);

      if (prevStatus === 'ACTIVE') {
        await notifyOutletEvent(tx, outletId, 'STATION_REVOKED');
      }

      return {
        payload: {
          status: 'APPROVED',
          station_id: st.id,
          station_code: st.stationCode,
          station_token: stationToken,
          server_ed25519_kid: cfg.licenseSigningKid,
          server_ed25519_pubkey_b64: cfg.licensePublicKeyB64,
          outlet,
          license,
          license_lease_jwt: leaseJwt,
          server_time_utc: now.toISOString(),
        },
      };
    });

    return stationJson(outcome.payload, 200, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
