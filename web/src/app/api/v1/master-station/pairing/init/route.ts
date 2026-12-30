import { pool } from '@/db';
import { generateUuidV7, publicKeyFromRawB64 } from '@/lib/station/crypto';
import { getStationConfig } from '@/lib/station/env';
import {
  codePrefix,
  generatePollSecret,
  generateUserCode,
  hashPollSecret,
  hashUserCode,
  maskUserCode,
} from '@/lib/station/pairing-code';
import {
  checkProtocolCompat,
  extractClientIp,
  readJsonBodyLimited,
  StationError,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';
import {
  checkPairingRateLimit,
  cleanOpt,
  recordPairingAttempt,
  validateHardwareHash,
} from '@/lib/station/station-ops';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PAIRING_TTL_MINUTES = 10;
const PAIRING_POLL_INTERVAL_SECS = 3;

interface PairingInitBody {
  device_pubkey_b64?: string;
  hardware_id_hash?: string | null;
  hostname?: string | null;
  os_info?: string | null;
  app_version?: string | null;
}

export async function POST(req: Request) {
  try {
    checkProtocolCompat(req.headers);
    const body = await readJsonBodyLimited<PairingInitBody>(req);
    const ip = extractClientIp(req.headers);
    const ipKey = ip ?? 'unknown';

    await checkPairingRateLimit(pool, 'INIT', ipKey, 15, 20, 40);

    const pubkeyTrimmed = (body.device_pubkey_b64 ?? '').trim();
    try {
      publicKeyFromRawB64(pubkeyTrimmed);
    } catch {
      await recordPairingAttempt(pool, 'INIT', ipKey, null, 'BAD_PUBKEY', null);
      throw StationError.badRequest('INVALID_TERMINAL_KEY', 'Invalid terminal security key.');
    }

    const hwHash = validateHardwareHash(body.hardware_id_hash);
    const hostname = cleanOpt(body.hostname, 80);
    const osInfo = cleanOpt(body.os_info, 120);
    const appVersion = cleanOpt(body.app_version, 40);

    const now = new Date();
    const expiresAt = new Date(now.getTime() + PAIRING_TTL_MINUTES * 60_000);
    const pollSecret = generatePollSecret();
    const pollHash = hashPollSecret(pollSecret);
    const reqId = generateUuidV7();

    if (hwHash) {
      await pool.query(
        `UPDATE pairing_requests SET status = 'EXPIRED'
         WHERE status = 'PENDING' AND (device_pubkey_b64 = $1 OR hardware_id_hash = $2)`,
        [pubkeyTrimmed, hwHash],
      );
    } else {
      await pool.query(
        `UPDATE pairing_requests SET status = 'EXPIRED'
         WHERE status = 'PENDING' AND device_pubkey_b64 = $1`,
        [pubkeyTrimmed],
      );
    }

    let userCode = generateUserCode();
    let inserted = false;
    for (let i = 0; i < 5; i++) {
      try {
        await pool.query(
          `INSERT INTO pairing_requests
             (id, user_code_hash, user_code_masked, poll_secret_hash, device_pubkey_b64,
              hardware_id_hash, hostname, os_info, app_version, ip_address, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            reqId,
            hashUserCode(userCode),
            maskUserCode(userCode),
            pollHash,
            pubkeyTrimmed,
            hwHash,
            hostname,
            osInfo,
            appVersion,
            ip,
            expiresAt,
          ],
        );
        inserted = true;
        break;
      } catch (err) {
        if ((err as { code?: string })?.code === '23505') {
          userCode = generateUserCode();
          continue;
        }
        throw err;
      }
    }
    if (!inserted) {
      throw StationError.internal('failed to allocate unique pairing code');
    }

    await recordPairingAttempt(pool, 'INIT', ipKey, codePrefix(userCode), 'SUCCESS', null);
    const cfg = getStationConfig();
    const verifyUrl = `${cfg.publicWebUrl}/link?code=${userCode}`;

    return stationJson(
      {
        request_id: reqId,
        user_code: userCode,
        poll_secret: pollSecret,
        verify_url: verifyUrl,
        expires_at: expiresAt.toISOString(),
        poll_interval_secs: PAIRING_POLL_INTERVAL_SECS,
      },
      201,
      req,
    );
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
