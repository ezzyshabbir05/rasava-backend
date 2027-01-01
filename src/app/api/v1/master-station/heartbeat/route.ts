import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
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

const lanClientSummarySchema = z.object({
  id: z.string().trim().min(1).max(64),
  device_name: z.string().trim().min(1).max(64),
  status: z.enum(['ACTIVE', 'REVOKED']),
  app_version: z.string().trim().max(40).nullable().optional(),
  protocol_version: z.number().int().min(1).max(100).nullable().optional(),
  last_compat_status: z.string().trim().max(32).nullable().optional(),
  last_seen_at: z.number().int().min(0),
});

interface HeartbeatBody {
  app_version?: string | null;
  os_info?: string | null;
  hostname?: string | null;
  lan_clients?: unknown;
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

    const parsedLanClients = Array.isArray(body.lan_clients)
      ? z.array(lanClientSummarySchema).max(50).safeParse(body.lan_clients)
      : null;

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
          ...(parsedLanClients?.success ? { lanClientsSnapshot: parsedLanClients.data } : {}),
        })
        .where(eq(outletMasterStations.id, station.stationId));

      const ageMs = now.getTime() - station.rotatedAt.getTime();
      const needsRotation = ageMs >= TOKEN_ROTATE_DAYS * 86_400_000;
      let newStationToken: string | undefined;
      if (needsRotation) {
        const [tokRow] = await tx
          .select({ rotatedAt: masterStationTokens.rotatedAt })
          .from(masterStationTokens)
          .where(eq(masterStationTokens.stationId, station.stationId))
          .for('update');
        const currentAgeMs = tokRow ? now.getTime() - tokRow.rotatedAt.getTime() : ageMs;
        if (currentAgeMs >= TOKEN_ROTATE_DAYS * 86_400_000) {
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
