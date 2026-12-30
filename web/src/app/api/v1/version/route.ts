import { pool } from '@/db';
import { buildPublicKeysList, getStationConfig } from '@/lib/station/env';
import {
  API_VERSION,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SERVER_CAPABILITIES,
  stationErrorResponse,
  stationJson,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const cfg = getStationConfig();
    let schemaVer: number | null = null;
    try {
      const res = await pool.query<{ ver: string | null }>(
        'SELECT MAX(version)::text AS ver FROM _sqlx_migrations WHERE success = TRUE',
      );
      schemaVer = res.rows[0]?.ver ? Number(res.rows[0].ver) : null;
    } catch {
      schemaVer = null;
    }

    return stationJson(
      {
        service: 'rasava-web-station-api',
        api_version: API_VERSION,
        build_sha: process.env.RASAVA_BUILD_SHA ?? null,
        db_schema_version: schemaVer,
        protocol_version: PROTOCOL_VERSION,
        min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
        capabilities: SERVER_CAPABILITIES,
        pos: {
          min_app_version: cfg.minPosAppVersion,
          latest_app_version: cfg.latestPosAppVersion,
          download_url: cfg.posDownloadUrl,
        },
        ed25519_keys: buildPublicKeysList(cfg),
      },
      200,
      req,
    );
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
