import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db';
import { masterStationEvents, pairingAttempts } from '@/db/schema';
import { generateUuidV7 } from './crypto.ts';
import { StationError } from './protocol.ts';

export async function recordStationEvent(
  tx: DbOrTx,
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
  await tx.insert(masterStationEvents).values({
    id: generateUuidV7(),
    tenantId: params.tenantId,
    outletId: params.outletId,
    stationId: params.stationId,
    eventType: params.eventType,
    hostname: params.hostname ?? null,
    hardwareIdHash: params.hardwareIdHash ?? null,
    ipAddress: params.ipAddress ?? null,
    actorUserId: params.actorUserId ?? null,
    actorRole: params.actorRole ?? null,
    reason: params.reason ?? null,
  });
}

export async function recordPairingAttempt(
  dbOrTx: DbOrTx,
  action: string,
  ip: string,
  prefix: string | null,
  outcome: string,
  outletId: string | null,
): Promise<void> {
  await dbOrTx
    .insert(pairingAttempts)
    .values({
      id: generateUuidV7(),
      action,
      ipAddress: ip,
      codePrefix: prefix,
      outcome,
      outletId,
    })
    .catch((err) => {
      console.error('[pairing-rate-limit] failed to record pairing attempt:', err);
    });
}

export async function checkPairingRateLimit(
  dbOrTx: DbOrTx,
  action: string,
  ip: string,
  windowMins: number,
  maxFailed: number,
  maxTotal: number,
): Promise<void> {
  const [row] = await dbOrTx
    .select({
      failedCnt: sql<number>`COUNT(*) FILTER (WHERE ${pairingAttempts.outcome} <> 'SUCCESS')::int`,
      totalCnt: count(),
    })
    .from(pairingAttempts)
    .where(
      and(
        eq(pairingAttempts.action, action),
        eq(pairingAttempts.ipAddress, ip),
        gt(pairingAttempts.createdAt, sql`now() - make_interval(mins => ${windowMins}::int)`),
      ),
    );
  const failedCnt = Number(row?.failedCnt ?? 0);
  const totalCnt = Number(row?.totalCnt ?? 0);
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
