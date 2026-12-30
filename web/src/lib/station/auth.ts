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

  return withAdminTx(async (client) => {
    const res = await client.query<{
      id: string;
      station_code: string;
      tenant_id: string;
      outlet_id: string;
      status: string;
      device_pubkey_b64: string | null;
      rotated_at: Date;
      used_prev: boolean;
    }>(
      `SELECT
         s.id, s.station_code, s.tenant_id, s.outlet_id,
         s.status::text AS status, s.device_pubkey_b64, st.rotated_at,
         COALESCE(st.prev_token_hash = $1, FALSE) AS used_prev
       FROM master_station_tokens st
       JOIN outlet_master_stations s ON s.id = st.station_id
       WHERE st.token_hash = $1
          OR (st.prev_token_hash = $1 AND st.prev_token_grace_until > now())`,
      [tokHash],
    );
    const row = res.rows[0];
    if (!row) {
      throw StationError.unauthorized(
        'INVALID_STATION_TOKEN',
        'Station credentials are invalid or have been replaced.',
      );
    }
    if (!row.device_pubkey_b64) {
      throw StationError.forbidden('STATION_REVOKED', 'This device is no longer active.');
    }

    if (!row.used_prev) {
      await client
        .query(
          'UPDATE master_station_tokens SET prev_token_hash = NULL, prev_token_grace_until = NULL WHERE station_id = $1 AND prev_token_hash IS NOT NULL',
          [row.id],
        )
        .catch(() => undefined);
    }

    return {
      stationId: row.id,
      stationCode: row.station_code,
      tenantId: row.tenant_id,
      outletId: row.outlet_id,
      status: row.status,
      pubkeyB64: row.device_pubkey_b64,
      rotatedAt: new Date(row.rotated_at),
      usedPreviousToken: Boolean(row.used_prev),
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
