import { and, eq, gt, isNotNull, or, sql } from 'drizzle-orm';
import { masterStationTokens, outletMasterStations } from '@/db/schema';
import { withAdminTx } from '@/db/rls';
import { hashTokenSha256, verifyEd25519Signature } from './crypto.ts';
import { extractBearer, StationError } from './protocol.ts';

export interface StationAuth {
  stationId: string;
  stationCode: string;
  tenantId: string;
  outletId: string;
  status: string;
  pubkeyB64: string;
  rotatedAt: Date;
  usedPreviousToken: boolean;
}

/**
 * Authenticates a Master Billing Station bearer token inside `withAdminTx`
 * so PostgreSQL `FORCE ROW LEVEL SECURITY` on `outlet_master_stations` works properly.
 */
export async function authenticateStation(headers: Headers): Promise<StationAuth> {
  const token = extractBearer(headers);
  if (!token) {
    throw StationError.unauthorized('MISSING_STATION_TOKEN', 'Missing station Bearer token');
  }
  const tokHash = hashTokenSha256(token);

  return withAdminTx(async (tx) => {
    const [row] = await tx
      .select({
        id: outletMasterStations.id,
        stationCode: outletMasterStations.stationCode,
        tenantId: outletMasterStations.tenantId,
        outletId: outletMasterStations.outletId,
        status: outletMasterStations.status,
        devicePubkeyB64: outletMasterStations.devicePubkeyB64,
        rotatedAt: masterStationTokens.rotatedAt,
        usedPrev: sql<boolean>`COALESCE(${masterStationTokens.prevTokenHash} = ${tokHash}, FALSE)`,
      })
      .from(masterStationTokens)
      .innerJoin(outletMasterStations, eq(outletMasterStations.id, masterStationTokens.stationId))
      .where(
        or(
          eq(masterStationTokens.tokenHash, tokHash),
          and(
            eq(masterStationTokens.prevTokenHash, tokHash),
            gt(masterStationTokens.prevTokenGraceUntil, sql`now()`),
          ),
        ),
      )
      .limit(1);

    if (!row) {
      throw StationError.unauthorized(
        'INVALID_STATION_TOKEN',
        'Station credentials are invalid or have been replaced.',
      );
    }
    if (!row.devicePubkeyB64) {
      throw StationError.forbidden('STATION_REVOKED', 'This device is no longer active.');
    }

    if (!row.usedPrev) {
      await tx
        .update(masterStationTokens)
        .set({ prevTokenHash: null, prevTokenGraceUntil: null })
        .where(
          and(
            eq(masterStationTokens.stationId, row.id),
            isNotNull(masterStationTokens.prevTokenHash),
          ),
        )
        .catch(() => undefined);
    }

    return {
      stationId: row.id,
      stationCode: row.stationCode,
      tenantId: row.tenantId,
      outletId: row.outletId,
      status: row.status,
      pubkeyB64: row.devicePubkeyB64,
      rotatedAt: new Date(row.rotatedAt),
      usedPreviousToken: Boolean(row.usedPrev),
    };
  });
}

export function requireStationActive(station: StationAuth): void {
  if (station.status !== 'ACTIVE') {
    throw StationError.forbidden('STATION_REVOKED', 'This device is no longer active.');
  }
}

export function verifyStationPop(
  headers: Headers,
  stationId: string,
  storedPubkeyB64: string,
  nowUnixSecs: number,
): void {
  const tsRaw = headers.get('x-station-timestamp')?.trim();
  const sigRaw = headers.get('x-station-signature')?.trim();
  if (!tsRaw) {
    throw StationError.unauthorized('STATION_POP_REQUIRED', 'Missing station signature timestamp');
  }
  if (!sigRaw) {
    throw StationError.unauthorized('STATION_POP_REQUIRED', 'Missing station signature');
  }
  if (!/^-?\d+$/.test(tsRaw)) {
    throw StationError.unauthorized('STATION_POP_INVALID', 'Invalid station signature timestamp');
  }
  const ts = Number(tsRaw);
  if (Math.abs(nowUnixSecs - ts) > 300) {
    throw StationError.unauthorized(
      'STATION_POP_EXPIRED',
      'PC clock is out of sync by more than 5 minutes. Enable automatic date & time.',
    );
  }
  let valid = false;
  try {
    valid = verifyEd25519Signature(storedPubkeyB64, `${ts}.${stationId}`, sigRaw);
  } catch {
    throw StationError.unauthorized('STATION_POP_INVALID', 'Malformed station signature');
  }
  if (!valid) {
    throw StationError.unauthorized('STATION_POP_INVALID', 'Station signature verification failed');
  }
}
