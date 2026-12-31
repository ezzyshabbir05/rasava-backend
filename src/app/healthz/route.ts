import { eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { sqlxMigrations } from '@/db/schema';
import {
  API_VERSION,
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SERVER_CAPABILITIES,
  stationJson,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  let schemaVer: number | null = null;
  try {
    const [row] = await db
      .select({ ver: sql<number | null>`MAX(${sqlxMigrations.version})` })
      .from(sqlxMigrations)
      .where(eq(sqlxMigrations.success, true));
    schemaVer = row?.ver !== null && row?.ver !== undefined ? Number(row.ver) : null;
  } catch {
    schemaVer = null;
  }

  return stationJson(
    {
      status: 'ok',
      service: 'rasava-web-station-api',
      version: API_VERSION,
      build_sha: process.env.RASAVA_BUILD_SHA ?? null,
      db_schema_version: schemaVer,
      protocol_version: PROTOCOL_VERSION,
      min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
      capabilities: SERVER_CAPABILITIES,
    },
    200,
    req,
  );
}
