import { withAdminTx } from '@/db/rls';
import {
  authenticateStation,
  requireStationActive,
  verifyStationPop,
} from '@/lib/station/auth';
import { generateDeviceToken } from '@/lib/station/crypto';
import { getStationConfig } from '@/lib/station/env';
import {
  evaluateAppUpdate,
  fetchOutletLicense,
  issueSignedLease,
  loadOutletSnapshot,
} from '@/lib/station/licensing';
import {
  checkProtocolCompat,
  extractClientIp,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  readJsonBodyLimited,
  SERVER_CAPABILITIES,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';
import { cleanOpt } from '@/lib/station/station-ops';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TOKEN_ROTATE_DAYS = 30;
const TOKEN_GRACE_MINUTES = 10;

interface HeartbeatBody {
  app_version?: string | null;
  os_info?: string | null;
  hostname?: string | null;
}

export async function POST(req: Request) {
  try {
    const ip = extractClientIp(req.headers);
    const now = new Date();
    const compat = checkProtocolCompat(req.headers);
    const station = await authenticateStation(req.headers);
    verifyStationPop(req.headers, station.stationId, station.pubkeyB64, Math.floor(now.getTime() / 1000));
    requireStationActive(station);

    const body = await readJsonBodyLimited<HeartbeatBody>(req);
    const reportedAppVersion = cleanOpt(body.app_version ?? compat.clientAppVersion, 40);
    const osInfo = cleanOpt(body.os_info, 120);
    const hostname = cleanOpt(body.hostname, 80);
    const cfg = getStationConfig();

    const result = await withAdminTx(async (client) => {
      await client.query(
        `UPDATE outlet_master_stations
         SET last_seen_at = now(),
             last_ip = COALESCE($2, last_ip),
             app_version = COALESCE($3, app_version),
             os_info = COALESCE($4, os_info),
             hostname = COALESCE($5, hostname),
             protocol_version = $6,
             last_compat_status = $7
         WHERE id = $1`,
        [
          station.stationId,
          ip,
          reportedAppVersion,
          osInfo,
          hostname,
          compat.clientProto,
          compat.serverIsOlder ? 'SERVER_OLDER' : 'COMPATIBLE',
        ],
      );

      const ageMs = now.getTime() - station.rotatedAt.getTime();
      const needsRotation =
        station.usedPreviousToken || ageMs >= TOKEN_ROTATE_DAYS * 86_400_000;
      let newStationToken: string | undefined;
      if (needsRotation) {
        const { raw, hash } = generateDeviceToken();
        const graceUntil = new Date(now.getTime() + TOKEN_GRACE_MINUTES * 60_000);
        await client.query(
          `UPDATE master_station_tokens
           SET prev_token_hash = token_hash,
               prev_token_grace_until = $3,
               token_hash = $2,
               rotated_at = now()
           WHERE station_id = $1`,
          [station.stationId, hash, graceUntil],
        );
        newStationToken = raw;
      }

      const outlet = await loadOutletSnapshot(client, station.outletId);
      const license = await fetchOutletLicense(client, station.outletId, now);
      const curRes = await client.query<{
        settings_version: string;
        staff_version: string;
        catalog_version: string;
        tables_version: string;
        inventory_version: string;
      }>(
        `SELECT settings_version::text AS settings_version,
                staff_version::text AS staff_version,
                catalog_version::text AS catalog_version,
                tables_version::text AS tables_version,
                inventory_version::text AS inventory_version
         FROM outlet_sync_cursors
         WHERE outlet_id = $1`,
        [station.outletId],
      );
      const cur = curRes.rows[0];
      const syncCursors = {
        settings_version: Number(cur?.settings_version ?? 0),
        staff_version: Number(cur?.staff_version ?? 0),
        catalog_version: Number(cur?.catalog_version ?? 0),
        tables_version: Number(cur?.tables_version ?? 0),
        inventory_version: Number(cur?.inventory_version ?? 0),
      };

      const leaseJwt = issueSignedLease(
        cfg,
        station.stationId,
        station.stationCode,
        station.tenantId,
        station.outletId,
        license,
        now,
      );

      return { outlet, license, syncCursors, leaseJwt, newStationToken };
    });

    const appUpdate = evaluateAppUpdate(
      reportedAppVersion,
      cfg.minPosAppVersion,
      cfg.latestPosAppVersion,
      cfg.posDownloadUrl,
    );

    const payload: Record<string, unknown> = {
      station_id: station.stationId,
      station_code: station.stationCode,
      station_status: station.status,
      outlet: result.outlet,
      license: result.license,
      license_lease_jwt: result.leaseJwt,
      server_time_utc: now.toISOString(),
      protocol_version: PROTOCOL_VERSION,
      min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
      capabilities: SERVER_CAPABILITIES,
      app_update: appUpdate,
      sync_cursors: result.syncCursors,
    };
    if (result.newStationToken) {
      payload.new_station_token = result.newStationToken;
    }

    return stationJson(payload, 200, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
