import {
  authenticateStation,
  requireStationActive,
  verifyStationPop,
} from '@/lib/station/auth';
import { subscribeOutletEvents } from '@/lib/station/events';
import {
  checkProtocolCompat,
  stationErrorResponse,
  stationResponseHeaders,
} from '@/lib/station/protocol';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const now = Math.floor(Date.now() / 1000);
    checkProtocolCompat(req.headers);
    const station = await authenticateStation(req.headers);
    verifyStationPop(req.headers, station.stationId, station.pubkeyB64, now);
    requireStationActive(station);

    const outletId = station.outletId;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        const send = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closed = true;
          }
        };

        const hello = {
          type: 'CONNECTED',
          outlet_id: outletId,
          ts: Math.floor(Date.now() / 1000),
        };
        send(`data: ${JSON.stringify(hello)}\n\n`);

        const unsubscribe = subscribeOutletEvents(outletId, (ev) => {
          send(
            `data: ${JSON.stringify({
              type: ev.event_type,
              outlet_id: ev.outlet_id,
              ts: ev.ts,
            })}\n\n`,
          );
          if (ev.event_type === 'STATION_REVOKED') {
            cleanup();
          }
        });

        const keepAlive = setInterval(() => {
          send(': ping\n\n');
        }, 20_000);

        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };

        req.signal.addEventListener('abort', cleanup, { once: true });
        if (req.signal.aborted) cleanup();
      },
    });

    const headers = stationResponseHeaders(req);
    headers.set('content-type', 'text/event-stream; charset=utf-8');
    headers.set('cache-control', 'no-cache, no-transform');
    headers.set('connection', 'keep-alive');
    headers.set('x-accel-buffering', 'no');

    return new Response(stream, { status: 200, headers });
  } catch (err) {
    return stationErrorResponse(err, req);
  }
}
