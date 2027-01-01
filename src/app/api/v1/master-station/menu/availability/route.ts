import { and, eq, sql } from 'drizzle-orm';
import {
  addonOptions,
  menuItems,
  menuItemVariations,
  outletSyncCursors,
} from '@/db/schema';
import { withAdminTx } from '@/db/rls';
import {
  authenticateStation,
  requireStationActive,
  verifyStationPop,
} from '@/lib/station/auth';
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
    if (typeof body.is_available !== 'boolean') {
      throw StationError.badRequest('INVALID_AVAILABILITY', 'is_available must be a boolean.');
    }
    const isAvailable = body.is_available;
    let turnOnAt: Date | null = null;
    if (!isAvailable && body.auto_turn_on_at) {
      try {
        turnOnAt = parseTs(body.auto_turn_on_at);
      } catch {
        throw StationError.badRequest('INVALID_TIMESTAMP', 'Invalid auto_turn_on_at timestamp.');
      }
    }

    if (targetType !== 'ITEM' && targetType !== 'VARIATION' && targetType !== 'ADDON_OPTION') {
      throw StationError.badRequest(
        'INVALID_TARGET_TYPE',
        `Unsupported target_type '${targetType}'. Expected ITEM, VARIATION, or ADDON_OPTION.`,
      );
    }

    const catalogVersion = await withAdminTx(async (tx) => {
      let updated: Array<{ id: string }> = [];
      if (targetType === 'VARIATION') {
        updated = await tx
          .update(menuItemVariations)
          .set({ isAvailable, autoTurnOnAt: turnOnAt, version: sql`${menuItemVariations.version} + 1` })
          .where(
            and(
              eq(menuItemVariations.id, targetId),
              eq(menuItemVariations.outletId, station.outletId),
              eq(menuItemVariations.tenantId, station.tenantId),
            ),
          )
          .returning({ id: menuItemVariations.id });
      } else if (targetType === 'ADDON_OPTION') {
        updated = await tx
          .update(addonOptions)
          .set({ isAvailable, autoTurnOnAt: turnOnAt, version: sql`${addonOptions.version} + 1` })
          .where(
            and(
              eq(addonOptions.id, targetId),
              eq(addonOptions.outletId, station.outletId),
              eq(addonOptions.tenantId, station.tenantId),
            ),
          )
          .returning({ id: addonOptions.id });
      } else {
        updated = await tx
          .update(menuItems)
          .set({ isAvailable, autoTurnOnAt: turnOnAt, version: sql`${menuItems.version} + 1` })
          .where(
            and(
              eq(menuItems.id, targetId),
              eq(menuItems.outletId, station.outletId),
              eq(menuItems.tenantId, station.tenantId),
            ),
          )
          .returning({ id: menuItems.id });
      }

      if (updated.length === 0) {
        throw StationError.notFound('TARGET_NOT_FOUND', 'Catalog target not found for this outlet.');
      }
      await ensureOutletDefaults(tx, station.tenantId, station.outletId);
      const [cur] = await tx
        .update(outletSyncCursors)
        .set({ catalogVersion: sql`${outletSyncCursors.catalogVersion} + 1` })
        .where(eq(outletSyncCursors.outletId, station.outletId))
        .returning({ ver: outletSyncCursors.catalogVersion });
      await tx.execute(
        sql`SELECT pg_notify('outlet_events', ${JSON.stringify({
          outlet_id: station.outletId,
          event_type: 'CATALOG_UPDATED',
          ts: Math.floor(Date.now() / 1000),
        })})`,
      );
      return Number(cur?.ver ?? 1);
    });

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
