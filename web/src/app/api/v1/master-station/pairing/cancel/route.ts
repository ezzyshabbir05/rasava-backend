import { pool } from '@/db';
import { hashPollSecret } from '@/lib/station/pairing-code';
import {
  checkProtocolCompat,
  readJsonBodyLimited,
  stationEmpty,
  StationError,
  stationErrorResponse,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    checkProtocolCompat(req.headers);
    const body = await readJsonBodyLimited<{ poll_secret?: string }>(req);
    const pollRaw = (body.poll_secret ?? '').trim();
    if (!pollRaw) {
      throw StationError.badRequest('MISSING_SESSION_TOKEN', 'Pairing session token is missing.');
    }
    await pool.query(
      "UPDATE pairing_requests SET status = 'EXPIRED' WHERE poll_secret_hash = $1 AND status = 'PENDING'",
      [hashPollSecret(pollRaw)],
    );
    return stationEmpty(204, req);
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
