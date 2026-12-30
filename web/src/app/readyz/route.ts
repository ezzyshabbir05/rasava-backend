import { pool } from '@/db';
import { stationJson } from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    await pool.query('SELECT 1');
    return stationJson({ status: 'ready' }, 200, req);
  } catch (err) {
    console.error('[readyz] database unavailable:', err);
    return stationJson({ status: 'db_unavailable' }, 503, req);
  }
}
