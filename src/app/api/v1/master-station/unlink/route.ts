import { and, eq } from 'drizzle-orm';
import { masterStationTokens, outletMasterStations } from '@/db/schema';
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

    await withAdminTx(async (tx) => {
      const [row] = await tx
        .update(outletMasterStations)
        .set({
          status: 'UNPAIRED',
          hardwareIdHash: null,
          devicePubkeyB64: null,
        })
        .where(and(eq(outletMasterStations.id, station.stationId), eq(outletMasterStations.status, 'ACTIVE')))
        .returning({
          hardwareIdHash: outletMasterStations.hardwareIdHash,
          hostname: outletMasterStations.hostname,
        });

      await tx
        .delete(masterStationTokens)
        .where(eq(masterStationTokens.stationId, station.stationId));

      if (row) {
        await recordStationEvent(tx, {
          tenantId: station.tenantId,
          outletId: station.outletId,
          stationId: station.stationId,
          eventType: 'UNLINKED',
          hostname: row.hostname,
          hardwareIdHash: row.hardwareIdHash,
          ipAddress: ip,
          actorRole: 'STATION',
          reason: 'Self-unlinked by billing PC',
        });
      }

      await recordAudit(tx, {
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
