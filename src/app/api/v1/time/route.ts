import {
  MIN_SUPPORTED_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SERVER_CAPABILITIES,
  stationJson,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const now = new Date();
  return stationJson(
    {
      server_time_utc: now.toISOString(),
      server_unix: Math.floor(now.getTime() / 1000),
      protocol_version: PROTOCOL_VERSION,
      min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
      capabilities: SERVER_CAPABILITIES,
    },
    200,
    req,
  );
}
