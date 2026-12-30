import { withAdminTx } from '@/db/rls';
import {
  authenticateStation,
  requireStationActive,
  verifyStationPop,
} from '@/lib/station/auth';
import { emitOutletEvent } from '@/lib/station/events';
import { ensureOutletDefaults } from '@/lib/station/outlet-defaults';
import { parseTs, parseUuid } from '@/lib/station/pos-sync';
import {
  checkProtocolCompat,
  readJsonBodyLimited,
  StationError,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface AvailabilityBody {
  target_type?: string | null;
  item_id?: string | null;
  target_id?: string | null;
  is_available?: boolean;
  auto_turn_on_at?: string | null;
}

export async function POST(req: Request) {
  try {
    const now = new Date();
    checkProtocolCompat(req.headers);
    const station = await authenticateStation(req.headers);
    verifyStationPop(req.headers, station.stationId, station.pubkeyB64, Math.floor(now.getTime() / 1000));
    requireStationActive(station);

    const body = await readJsonBodyLimited<AvailabilityBody>(req);
    const targetId = parseUuid(body.target_id ?? body.item_id);
    if (!targetId) {
      throw StationError.badRequest('MISSING_TARGET', 'Valid UUID target_id is required.');
    }
    const targetType = (body.target_type ?? 'ITEM').trim().toUpperCase();
    const isAvailable = Boolean(body.is_available);
    let turnOnAt: Date | null = null;
    if (!isAvailable && body.auto_turn_on_at) {
      try {
        turnOnAt = parseTs(body.auto_turn_on_at);
      } catch {
        throw StationError.badRequest('INVALID_TIMESTAMP', 'Invalid auto_turn_on_at timestamp.');
      }
    }

    let sql: string;
    if (targetType === 'VARIATION') {
      sql = 'UPDATE menu_item_variations SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5';
    } else if (targetType === 'ADDON_OPTION') {
      sql = 'UPDATE addon_options SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5';
    } else if (targetType === 'ITEM') {
      sql = 'UPDATE menu_items SET is_available = $3, auto_turn_on_at = $4, version = version + 1 WHERE id = $1 AND outlet_id = $2 AND tenant_id = $5';
    } else {
      throw StationError.badRequest(
        'INVALID_TARGET_TYPE',
        `Unsupported target_type '${targetType}'. Expected ITEM, VARIATION, or ADDON_OPTION.`,
      );
    }

    const catalogVersion = await withAdminTx(async (client) => {
      const upd = await client.query(sql, [
        targetId,
        station.outletId,
        isAvailable,
        turnOnAt,
        station.tenantId,
      ]);
      if ((upd.rowCount ?? 0) === 0) {
        throw StationError.notFound('TARGET_NOT_FOUND', 'Catalog target not found for this outlet.');
      }
      await ensureOutletDefaults(client, station.tenantId, station.outletId);
      const cur = await client.query<{ ver: string }>(
        'UPDATE outlet_sync_cursors SET catalog_version = catalog_version + 1 WHERE outlet_id = $1 RETURNING catalog_version::text AS ver',
        [station.outletId],
      );
      return Number(cur.rows[0]?.ver ?? 1);
    });

    emitOutletEvent(station.outletId, 'CATALOG_UPDATED');

    return stationJson(
      {
        ok: true,
        target_type: targetType,
        target_id: targetId,
        is_available: isAvailable,
        catalog_version: catalogVersion,
      },
      200,
      req,
    );
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
