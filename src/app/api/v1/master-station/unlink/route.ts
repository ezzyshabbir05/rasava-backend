import { and, eq } from 'drizzle-orm';
import { masterStationTokens, outletMasterStations } from '@/db/schema';
import { notifyOutletEvent, recordAudit, withAdminTx } from '@/db/rls';
import { authenticateStation, requireStationActive, verifyStationPop } from '@/lib/station/auth';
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
    requireStationActive(station);
    const ip = extractClientIp(req.headers);

    await withAdminTx(async (tx) => {
      const [prev] = await tx
        .select({
          hardwareIdHash: outletMasterStations.hardwareIdHash,
          hostname: outletMasterStations.hostname,
        })
        .from(outletMasterStations)
        .where(and(eq(outletMasterStations.id, station.stationId), eq(outletMasterStations.status, 'ACTIVE')))
        .for('update');

      if (prev) {
        await tx
          .update(outletMasterStations)
          .set({
            status: 'UNPAIRED',
            hardwareIdHash: null,
            devicePubkeyB64: null,
          })
          .where(eq(outletMasterStations.id, station.stationId));

        await recordStationEvent(tx, {
          tenantId: station.tenantId,
          outletId: station.outletId,
          stationId: station.stationId,
          eventType: 'UNLINKED',
          hostname: prev.hostname,
          hardwareIdHash: prev.hardwareIdHash,
          ipAddress: ip,
          actorRole: 'STATION',
          reason: 'Self-unlinked by Host Terminal',
        });
      }

      await tx
        .delete(masterStationTokens)
        .where(eq(masterStationTokens.stationId, station.stationId));

      await notifyOutletEvent(tx, station.outletId, 'STATION_REVOKED');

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

    return stationEmpty(204, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
