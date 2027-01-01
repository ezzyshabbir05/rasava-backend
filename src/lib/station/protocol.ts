import { generateUuidV7 } from './crypto.ts';

export class StationError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(code: string, message: string) {
    return new StationError(400, code, message);
  }
  static unauthorized(code: string, message: string) {
    return new StationError(401, code, message);
  }
  static forbidden(code: string, message: string) {
    return new StationError(403, code, message);
  }
  static notFound(code: string, message: string) {
    return new StationError(404, code, message);
  }
  static conflict(code: string, message: string) {
    return new StationError(409, code, message);
  }
  static tooManyRequests(code: string, message: string) {
    return new StationError(429, code, message);
  }
  static upgradeRequired(message: string, details: unknown) {
    return new StationError(426, 'PROTOCOL_UPGRADE_REQUIRED', message, details);
  }
  static internal(message: string) {
    return new StationError(500, 'INTERNAL_ERROR', message);
  }
}

export const API_VERSION = '0.1.0';
export const PROTOCOL_VERSION = 1;
export const MIN_SUPPORTED_PROTOCOL_VERSION = 1;
export const PROTOCOL_HEADER = 'x-rasava-protocol';
export const MIN_PROTOCOL_HEADER = 'x-rasava-min-protocol';
export const APP_VERSION_HEADER = 'x-rasava-app-version';
export const CLIENT_KIND_HEADER = 'x-rasava-client-kind';
export const API_VERSION_HEADER = 'x-rasava-api-version';
export const REQUEST_ID_HEADER = 'x-request-id';

export const SERVER_CAPABILITIES = [
  'delta_sync_v1',
  'outbox_idempotent_v1',
  'sync_deferred_v1',
  'sse_push_v1',
  'token_rotation_grace_v1',
  'menu_2tier_v1',
] as const;

export interface ClientCompatInfo {
  clientProto: number;
  negotiatedProto: number;
  clientAppVersion: string | null;
  clientKind: string | null;
  serverIsOlder: boolean;
}

export function checkProtocolCompat(headers: Headers): ClientCompatInfo {
  const raw = headers.get(PROTOCOL_HEADER);
  let parsed = 1;
  if (raw !== null) {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw StationError.badRequest('INVALID_PROTOCOL_HEADER', 'Invalid protocol version header.');
    }
    parsed = Number(trimmed);
  }

  if (parsed < MIN_SUPPORTED_PROTOCOL_VERSION) {
    const target = headers.get(CLIENT_KIND_HEADER)?.trim() || 'master';
    throw StationError.upgradeRequired(
      'This terminal version is no longer supported. Please update the application.',
      {
        target,
        client_protocol_version: parsed,
        protocol_version: PROTOCOL_VERSION,
        min_protocol_version: MIN_SUPPORTED_PROTOCOL_VERSION,
      },
    );
  }

  const clientAppVersion = headers.get(APP_VERSION_HEADER)?.trim().slice(0, 64) || null;
  const clientKind = headers.get(CLIENT_KIND_HEADER)?.trim().slice(0, 32) || null;
  return {
    clientProto: parsed,
    negotiatedProto: Math.min(parsed, PROTOCOL_VERSION),
    clientAppVersion,
    clientKind,
    serverIsOlder: parsed > PROTOCOL_VERSION,
  };
}

export function stationResponseHeaders(req?: Request): Headers {
  const reqIdRaw = req?.headers.get(REQUEST_ID_HEADER)?.trim();
  const reqId = reqIdRaw && reqIdRaw.length <= 128 ? reqIdRaw : generateUuidV7();
  const h = new Headers();
  h.set('x-request-id', reqId);
  h.set(PROTOCOL_HEADER, String(PROTOCOL_VERSION));
  h.set(MIN_PROTOCOL_HEADER, String(MIN_SUPPORTED_PROTOCOL_VERSION));
  h.set(API_VERSION_HEADER, API_VERSION);
  h.set('x-content-type-options', 'nosniff');
  h.set('x-frame-options', 'DENY');
  h.set('referrer-policy', 'strict-origin-when-cross-origin');
  return h;
}

export function stationJson(body: unknown, status = 200, req?: Request): Response {
  const headers = stationResponseHeaders(req);
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers });
}

export function stationEmpty(status = 204, req?: Request): Response {
  return new Response(null, { status, headers: stationResponseHeaders(req) });
}

export function stationErrorResponse(err: unknown, req?: Request): Response {
  if (err instanceof StationError) {
    const payload: { error: { code: string; message: string; details?: unknown } } = {
      error: {
        code: err.code,
        message: err.message,
      },
    };
    if (err.details !== undefined) {
      payload.error.details = err.details;
    }
    return stationJson(payload, err.status, req);
  }
  console.error('[station-api] unexpected error:', err);
  return stationJson(
    {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    },
    500,
    req,
  );
}

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB matching Axum RequestBodyLimitLayer

export async function readJsonBodyLimited<T = Record<string, unknown>>(req: Request): Promise<T> {
  const lenHeader = req.headers.get('content-length');
  if (lenHeader && Number(lenHeader) > MAX_BODY_BYTES) {
    throw new StationError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 1MB limit.');
  }
  let text = '';
  if (req.body) {
    const reader = req.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new StationError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 1MB limit.');
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  } else {
    text = await req.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
      throw new StationError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 1MB limit.');
    }
  }
  if (!text.trim()) {
    throw StationError.badRequest('INVALID_JSON', 'Request body is required.');
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw StationError.badRequest('INVALID_JSON', 'Malformed JSON request body.');
  }
}

export function extractClientIp(headers: Headers): string | null {
  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  const xff = headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    return parts.at(-1) ?? null;
  }
  return null;
}

export function extractBearer(headers: Headers): string | null {
  const raw = headers.get('authorization');
  if (!raw || !raw.startsWith('Bearer ')) return null;
  const token = raw.slice('Bearer '.length).trim();
  return token || null;
}
