import { eq, sql } from 'drizzle-orm';
import { masterStationTokens, outletMasterStations, outletSyncCursors } from '@/db/schema';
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

    const result = await withAdminTx(async (tx) => {
      await tx
        .update(outletMasterStations)
        .set({
          lastSeenAt: sql`now()`,
          lastIp: ip ?? sql`${outletMasterStations.lastIp}`,
          appVersion: reportedAppVersion ?? sql`${outletMasterStations.appVersion}`,
          osInfo: osInfo ?? sql`${outletMasterStations.osInfo}`,
          hostname: hostname ?? sql`${outletMasterStations.hostname}`,
          protocolVersion: compat.clientProto,
          lastCompatStatus: compat.serverIsOlder ? 'SERVER_OLDER' : 'COMPATIBLE',
        })
        .where(eq(outletMasterStations.id, station.stationId));

      const ageMs = now.getTime() - station.rotatedAt.getTime();
      const needsRotation =
        station.usedPreviousToken || ageMs >= TOKEN_ROTATE_DAYS * 86_400_000;
      let newStationToken: string | undefined;
      if (needsRotation) {
        const { raw, hash } = generateDeviceToken();
        const graceUntil = new Date(now.getTime() + TOKEN_GRACE_MINUTES * 60_000);
        await tx
          .update(masterStationTokens)
          .set({
            prevTokenHash: sql`${masterStationTokens.tokenHash}`,
            prevTokenGraceUntil: graceUntil,
            tokenHash: hash,
            rotatedAt: sql`now()`,
          })
          .where(eq(masterStationTokens.stationId, station.stationId));
        newStationToken = raw;
      }

      const outlet = await loadOutletSnapshot(tx, station.outletId);
      const license = await fetchOutletLicense(tx, station.outletId, now);
      const [cur] = await tx
        .select({
          settingsVersion: outletSyncCursors.settingsVersion,
          staffVersion: outletSyncCursors.staffVersion,
          catalogVersion: outletSyncCursors.catalogVersion,
          tablesVersion: outletSyncCursors.tablesVersion,
          inventoryVersion: outletSyncCursors.inventoryVersion,
        })
        .from(outletSyncCursors)
        .where(eq(outletSyncCursors.outletId, station.outletId))
        .limit(1);

      const syncCursors = {
        settings_version: Number(cur?.settingsVersion ?? 0),
        staff_version: Number(cur?.staffVersion ?? 0),
        catalog_version: Number(cur?.catalogVersion ?? 0),
        tables_version: Number(cur?.tablesVersion ?? 0),
        inventory_version: Number(cur?.inventoryVersion ?? 0),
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
