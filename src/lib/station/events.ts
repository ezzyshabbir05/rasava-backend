import { EventEmitter } from 'node:events';
import { Client } from 'pg';
import { db, pool } from '@/db';
import {
  defaultIndiaRules,
  loadPlatformRulesFromDb,
  type PlatformRulesSnapshot,
} from './rules.ts';

export interface OutletEvent {
  outlet_id: string;
  event_type: string;
  ts: number;
}

const VALID_EVENT_TYPES = new Set([
  'CATALOG_UPDATED',
  'SETTINGS_UPDATED',
  'STAFF_UPDATED',
  'TABLES_UPDATED',
  'INVENTORY_UPDATED',
  'LICENSE_UPDATED',
  'STATION_REVOKED',
  'RESYNC',
]);

interface EventsRuntime {
  emitter: EventEmitter;
  listenerStarted: boolean;
  cleanupStarted: boolean;
  rules: PlatformRulesSnapshot;
  rulesLoaded: boolean;
}

const g = globalThis as unknown as { rasavaEventsRuntime?: EventsRuntime };

function getRuntime(): EventsRuntime {
  if (!g.rasavaEventsRuntime) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(500);
    g.rasavaEventsRuntime = {
      emitter,
      listenerStarted: false,
      cleanupStarted: false,
      rules: defaultIndiaRules(),
      rulesLoaded: false,
    };
  }
  return g.rasavaEventsRuntime;
}

export function emitOutletEvent(outletId: string, eventType: string): void {
  if (!VALID_EVENT_TYPES.has(eventType)) return;
  const rt = getRuntime();
  rt.emitter.emit(outletId, {
    outlet_id: outletId,
    event_type: eventType,
    ts: Math.floor(Date.now() / 1000),
  } satisfies OutletEvent);
}

export function subscribeOutletEvents(
  outletId: string,
  handler: (event: OutletEvent) => void,
): () => void {
  startStationBackgroundServices();
  const rt = getRuntime();
  rt.emitter.on(outletId, handler);
  return () => {
    rt.emitter.off(outletId, handler);
  };
}

export async function getPlatformRulesSnapshot(): Promise<PlatformRulesSnapshot> {
  startStationBackgroundServices();
  const rt = getRuntime();
  if (!rt.rulesLoaded) {
    try {
      rt.rules = await loadPlatformRulesFromDb(db);
      rt.rulesLoaded = true;
    } catch (err) {
      console.warn('[station-rules] failed to load platform rules, using defaults:', err);
    }
  }
  return rt.rules;
}

async function reloadRulesCache(): Promise<void> {
  const rt = getRuntime();
  try {
    rt.rules = await loadPlatformRulesFromDb(db);
    rt.rulesLoaded = true;
  } catch (err) {
    console.warn('[station-rules] reload failed:', err);
  }
}

async function runListenerLoop(): Promise<void> {
  const connStr = process.env.DATABASE_URL;
  if (!connStr) return;

  while (true) {
    const client = new Client({
      connectionString: connStr,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    try {
      await client.connect();
      await client.query('LISTEN outlet_events');
      console.info('[station-events] listening on PostgreSQL channel outlet_events');

      await new Promise<void>((resolve) => {
        pingTimer = setInterval(() => {
          void client.query('SELECT 1').catch(() => resolve());
        }, 30_000);
        if (pingTimer.unref) pingTimer.unref();

        client.on('notification', (msg) => {
          if (msg.channel !== 'outlet_events' || !msg.payload) return;
          try {
            const parsed = JSON.parse(msg.payload) as {
              outlet_id?: string;
              event_type?: string;
              ts?: number;
            };
            if (parsed.event_type === 'RULES_UPDATED') {
              void reloadRulesCache();
              return;
            }
            if (!parsed.outlet_id || !parsed.event_type || !VALID_EVENT_TYPES.has(parsed.event_type)) {
              return;
            }
            const rt = getRuntime();
            rt.emitter.emit(parsed.outlet_id, {
              outlet_id: parsed.outlet_id,
              event_type: parsed.event_type,
              ts: typeof parsed.ts === 'number' ? parsed.ts : Math.floor(Date.now() / 1000),
            } satisfies OutletEvent);
          } catch {
            // ignore malformed payload
          }
        });
        client.on('error', () => resolve());
        client.on('end', () => resolve());
      });
    } catch (err) {
      console.warn('[station-events] listener error, retrying in 3s:', err);
    } finally {
      if (pingTimer) clearInterval(pingTimer);
      await client.end().catch(() => undefined);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

export function startStationBackgroundServices(): void {
  const rt = getRuntime();
  if (!rt.listenerStarted) {
    rt.listenerStarted = true;
    void reloadRulesCache();
    void runListenerLoop();
  }
  if (!rt.cleanupStarted) {
    rt.cleanupStarted = true;
    const interval = setInterval(() => {
      void (async () => {
        try {
          await pool.query("DELETE FROM pairing_attempts WHERE created_at < now() - interval '30 days'");
          await pool.query("DELETE FROM pairing_requests WHERE expires_at < now() - interval '1 day'");
          await pool.query('DELETE FROM auth_sessions WHERE expires_at < now()');
          await pool.query('DELETE FROM auth_verifications WHERE expires_at < now()');
        } catch (err) {
          console.warn('[station-cleanup] periodic cleanup failed:', err);
        }
      })();
    }, 6 * 60 * 60 * 1000);
    interval.unref?.();
  }
}
