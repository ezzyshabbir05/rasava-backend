import { recordAudit, withAdminTx } from '@/db/rls';
import { authenticateStation, verifyStationPop } from '@/lib/station/auth';
import { emitOutletEvent } from '@/lib/station/events';
import {
  checkProtocolCompat,
  extractClientIp,
  stationEmpty,
  stationErrorResponse,
} from '@/lib/station/protocol';
import { recordStationEvent } from '@/lib/station/station-ops';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const now = new Date();
    checkProtocolCompat(req.headers);
    const station = await authenticateStation(req.headers);
    verifyStationPop(req.headers, station.stationId, station.pubkeyB64, Math.floor(now.getTime() / 1000));
    const ip = extractClientIp(req.headers);

    await withAdminTx(async (client) => {
      const upd = await client.query<{ hardware_id_hash: string | null; hostname: string | null }>(
        `UPDATE outlet_master_stations
         SET status = 'UNPAIRED',
             hardware_id_hash = NULL,
             device_pubkey_b64 = NULL
         WHERE id = $1 AND status = 'ACTIVE'
         RETURNING hardware_id_hash, hostname`,
        [station.stationId],
      );
      await client.query('DELETE FROM master_station_tokens WHERE station_id = $1', [
        station.stationId,
      ]);

      const row = upd.rows[0];
      if (row) {
        await recordStationEvent(client, {
          tenantId: station.tenantId,
          outletId: station.outletId,
          stationId: station.stationId,
          eventType: 'UNLINKED',
          hostname: row.hostname,
          hardwareIdHash: row.hardware_id_hash,
          ipAddress: ip,
          actorRole: 'STATION',
          reason: 'Self-unlinked by billing PC',
        });
      }

      await recordAudit(client, {
        tenantId: station.tenantId,
        outletId: station.outletId,
        actorRole: 'STATION',
        action: 'STATION_SELF_UNLINK',
        entityType: 'master_station',
        entityId: station.stationId,
        metadata: { station_code: station.stationCode },
        ipAddress: ip,
      });
    });

    emitOutletEvent(station.outletId, 'STATION_REVOKED');
    return stationEmpty(204, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
