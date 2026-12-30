import { recordAudit, withAdminTx } from '@/db/rls';
import { generateDeviceToken } from '@/lib/station/crypto';
import { getStationConfig } from '@/lib/station/env';
import { emitOutletEvent } from '@/lib/station/events';
import {
  fetchOutletLicense,
  issueSignedLease,
  loadOutletSnapshot,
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
import { recordStationEvent } from '@/lib/station/station-ops';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    checkProtocolCompat(req.headers);
    const body = await readJsonBodyLimited<{ poll_secret?: string }>(req);
    const ip = extractClientIp(req.headers);
    const pollRaw = (body.poll_secret ?? '').trim();
    if (!pollRaw) {
      throw StationError.badRequest('MISSING_SESSION_TOKEN', 'Pairing session token is missing.');
    }
    const pollHash = hashPollSecret(pollRaw);
    const now = new Date();
    const cfg = getStationConfig();

    const outcome = await withAdminTx(async (client) => {
      const res = await client.query<{
        id: string;
        status: string;
        device_pubkey_b64: string;
        hardware_id_hash: string | null;
        hostname: string | null;
        os_info: string | null;
        app_version: string | null;
        approved_tenant_id: string | null;
        approved_outlet_id: string | null;
        approved_by_user_id: string | null;
        rejected_reason: string | null;
        expires_at: Date;
      }>(
        `SELECT id, status::text AS status, device_pubkey_b64, hardware_id_hash, hostname, os_info, app_version,
                approved_tenant_id, approved_outlet_id, approved_by_user_id, rejected_reason, expires_at
         FROM pairing_requests
         WHERE poll_secret_hash = $1
         FOR UPDATE`,
        [pollHash],
      );
      const row = res.rows[0];
      if (!row) {
        throw StationError.notFound('PAIRING_NOT_FOUND', 'Pairing session not found.');
      }
      if (row.status === 'CONSUMED') {
        throw StationError.conflict('PAIRING_ALREADY_CONSUMED', 'Pairing session already completed.');
      }
      if (row.status === 'REJECTED') {
        return {
          payload: {
            status: 'REJECTED',
            reason: row.rejected_reason ?? 'Link request was declined from Rasava Meridian.',
          },
          revokedOutletId: null as string | null,
        };
      }
      if (row.status === 'EXPIRED' || new Date(row.expires_at).getTime() <= now.getTime()) {
        if (row.status !== 'EXPIRED') {
          await client.query("UPDATE pairing_requests SET status = 'EXPIRED' WHERE id = $1", [row.id]);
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

      if (!row.approved_tenant_id || !row.approved_outlet_id) {
        throw StationError.internal('approved pairing request missing outlet_id');
      }
      const tenantId = row.approved_tenant_id;
      const outletId = row.approved_outlet_id;

      await client.query('SELECT id FROM outlet_licenses WHERE outlet_id = $1 FOR UPDATE', [outletId]);
      const stRes = await client.query<{ id: string; station_code: string; status: string }>(
        'SELECT id, station_code, status::text AS status FROM outlet_master_stations WHERE outlet_id = $1 FOR UPDATE',
        [outletId],
      );
      const st = stRes.rows[0];
      if (!st) throw StationError.internal('outlet master station missing');

      const conflict = await client.query<{ id: string }>(
        "SELECT id FROM outlet_master_stations WHERE device_pubkey_b64 = $1 AND status = 'ACTIVE' AND id <> $2",
        [row.device_pubkey_b64, st.id],
      );
      if (conflict.rows.length > 0) {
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

      await client.query(
        `UPDATE outlet_master_stations
         SET status = 'ACTIVE',
             device_pubkey_b64 = $2,
             hardware_id_hash = $3,
             hostname = $4,
             os_info = $5,
             app_version = $6,
             last_ip = $7,
             last_seen_at = now(),
             paired_at = now()
         WHERE id = $1`,
        [st.id, row.device_pubkey_b64, row.hardware_id_hash, row.hostname, row.os_info, row.app_version, ip],
      );

      if (prevStatus === 'ACTIVE') {
        await client.query(
          'UPDATE outlet_licenses SET license_version = license_version + 1 WHERE outlet_id = $1',
          [outletId],
        );
      }

      const { raw: stationToken, hash: tokenHash } = generateDeviceToken();
      await client.query(
        `INSERT INTO master_station_tokens (station_id, token_hash, prev_token_hash, prev_token_grace_until, rotated_at)
         VALUES ($1, $2, NULL, NULL, now())
         ON CONFLICT (station_id) DO UPDATE SET
           token_hash = EXCLUDED.token_hash,
           prev_token_hash = NULL,
           prev_token_grace_until = NULL,
           rotated_at = now()`,
        [st.id, tokenHash],
      );

      await client.query(
        "UPDATE pairing_requests SET status = 'CONSUMED', consumed_at = now() WHERE id = $1",
        [row.id],
      );

      await recordStationEvent(client, {
        tenantId,
        outletId,
        stationId: st.id,
        eventType,
        hostname: row.hostname,
        hardwareIdHash: row.hardware_id_hash,
        ipAddress: ip,
        actorUserId: row.approved_by_user_id,
        actorRole: 'STATION',
        reason,
      });

      await recordAudit(client, {
        tenantId,
        outletId,
        actorUserId: row.approved_by_user_id,
        actorRole: 'STATION',
        action: eventType,
        entityType: 'master_station',
        entityId: st.id,
        metadata: { station_code: st.station_code, hostname: row.hostname },
        ipAddress: ip,
      });

      const outlet = await loadOutletSnapshot(client, outletId);
      const license = await fetchOutletLicense(client, outletId, now);
      const leaseJwt = issueSignedLease(cfg, st.id, st.station_code, tenantId, outletId, license, now);

      return {
        payload: {
          status: 'APPROVED',
          station_id: st.id,
          station_code: st.station_code,
          station_token: stationToken,
          server_ed25519_kid: cfg.licenseSigningKid,
          server_ed25519_pubkey_b64: cfg.licensePublicKeyB64,
          outlet,
          license,
          license_lease_jwt: leaseJwt,
          server_time_utc: now.toISOString(),
        },
        revokedOutletId: prevStatus === 'ACTIVE' ? outletId : null,
      };
    });

    if (outcome.revokedOutletId) {
      emitOutletEvent(outcome.revokedOutletId, 'STATION_REVOKED');
    }
    return stationJson(outcome.payload, 200, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
