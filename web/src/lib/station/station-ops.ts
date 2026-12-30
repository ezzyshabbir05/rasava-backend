import type { Pool, PoolClient } from 'pg';
import { generateUuidV7 } from './crypto.ts';
import { StationError } from './protocol.ts';

export async function recordStationEvent(
  client: PoolClient,
  params: {
    tenantId: string;
    outletId: string;
    stationId: string;
    eventType: string;
    hostname?: string | null;
    hardwareIdHash?: string | null;
    ipAddress?: string | null;
    actorUserId?: string | null;
    actorRole?: string | null;
    reason?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO master_station_events
       (id, tenant_id, outlet_id, station_id, event_type,
        hostname, hardware_id_hash, ip_address, actor_user_id, actor_role, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      generateUuidV7(),
      params.tenantId,
      params.outletId,
      params.stationId,
      params.eventType,
      params.hostname ?? null,
      params.hardwareIdHash ?? null,
      params.ipAddress ?? null,
      params.actorUserId ?? null,
      params.actorRole ?? null,
      params.reason ?? null,
    ],
  );
}

export async function recordPairingAttempt(
  pool: Pool,
  action: string,
  ip: string,
  prefix: string | null,
  outcome: string,
  outletId: string | null,
): Promise<void> {
  await pool
    .query(
      'INSERT INTO pairing_attempts (id, action, ip_address, code_prefix, outcome, outlet_id) VALUES ($1, $2, $3, $4, $5, $6)',
      [generateUuidV7(), action, ip, prefix, outcome, outletId],
    )
    .catch(() => undefined);
}

export async function checkPairingRateLimit(
  pool: Pool,
  action: string,
  ip: string,
  windowMins: number,
  maxFailed: number,
  maxTotal: number,
): Promise<void> {
  const res = await pool.query<{ failed_cnt: string; total_cnt: string }>(
    `SELECT
       COUNT(*) FILTER (WHERE outcome <> 'SUCCESS')::text AS failed_cnt,
       COUNT(*)::text AS total_cnt
     FROM pairing_attempts
     WHERE action = $1
       AND ip_address = $2
       AND created_at > now() - make_interval(mins => $3::int)`,
    [action, ip, windowMins],
  );
  const failedCnt = Number(res.rows[0]?.failed_cnt ?? 0);
  const totalCnt = Number(res.rows[0]?.total_cnt ?? 0);
  if (failedCnt >= maxFailed || totalCnt >= maxTotal) {
    throw StationError.tooManyRequests(
      'PAIRING_RATE_LIMITED',
      'Too many pairing attempts from this network. Please wait a few minutes and try again.',
    );
  }
}

export function cleanOpt(raw: string | null | undefined, maxLen: number): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function validateHardwareHash(raw: string | null | undefined): string | null {
  const s = raw?.trim();
  if (!s) return null;
  if (s.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(s)) {
    throw StationError.badRequest(
      'INVALID_HARDWARE_HASH',
      'Hardware fingerprint hash must be a 64-character SHA-256 hex digest',
    );
  }
  return s.toLowerCase();
}
