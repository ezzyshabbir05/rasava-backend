import { sql } from 'drizzle-orm';
import { withTenantTx } from '@/db/rls';
import {
  authenticateStation,
  requireStationActive,
  verifyStationPop,
} from '@/lib/station/auth';
import { getStationConfig } from '@/lib/station/env';
import {
  MAX_SYNC_BATCH,
  processSyncPushBatch,
  type SyncOutboxEvent,
} from '@/lib/station/pos-sync';
import {
  checkProtocolCompat,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  readJsonBodyLimited,
  SERVER_CAPABILITIES,
  StationError,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface SyncPushBody {
  protocol_version?: number;
  app_version?: string;
  events?: SyncOutboxEvent[];
}

export async function POST(req: Request) {
  try {
    const now = new Date();
    const compat = checkProtocolCompat(req.headers);
    const station = await authenticateStation(req.headers);
    verifyStationPop(req.headers, station.stationId, station.pubkeyB64, Math.floor(now.getTime() / 1000));
    requireStationActive(station);

    const body = await readJsonBodyLimited<SyncPushBody>(req);
    const cfg = getStationConfig();

    if (typeof body.protocol_version === 'number' && body.protocol_version < MIN_SUPPORTED_PROTOCOL_VERSION) {
      throw StationError.upgradeRequired(
        'This terminal version is no longer supported. Please update the application.',
        {
          target: 'master',
          client_protocol_version: body.protocol_version,
          protocol_version: PROTOCOL_VERSION,
          min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
          min_app_version: cfg.minPosAppVersion,
          latest_app_version: cfg.latestPosAppVersion,
          download_url: cfg.posDownloadUrl,
        },
      );
    }

    const events = Array.isArray(body.events) ? body.events : [];
    if (events.length > MAX_SYNC_BATCH) {
      throw StationError.badRequest(
        'BATCH_TOO_LARGE',
        `Maximum ${MAX_SYNC_BATCH} outbox events per push request.`,
      );
    }

    const clientApp = body.app_version ?? compat.clientAppVersion ?? null;
    const protoVer = typeof body.protocol_version === 'number' ? body.protocol_version : compat.clientProto;

    const { results, inventoryTouched } = await withTenantTx(station.tenantId, async (client) => {
      const res = await processSyncPushBatch(client, station, events, clientApp, protoVer);
      if (res.inventoryTouched) {
        await client.execute(
          sql`SELECT pg_notify('outlet_events', ${JSON.stringify({
            outlet_id: station.outletId,
            event_type: 'INVENTORY_UPDATED',
            ts: Math.floor(Date.now() / 1000),
          })})`,
        );
      }
      return res;
    });
    void inventoryTouched;

    return stationJson(
      {
        protocol_version: PROTOCOL_VERSION,
        min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
        capabilities: SERVER_CAPABILITIES,
        results,
      },
      200,
      req,
    );
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
