import type { PoolClient } from 'pg';
import { pool } from './index';

export type SyncCursorColumn =
  | 'settings_version'
  | 'staff_version'
  | 'catalog_version'
  | 'tables_version'
  | 'inventory_version';

export type OutletEventType =
  | 'CATALOG_UPDATED'
  | 'SETTINGS_UPDATED'
  | 'STAFF_UPDATED'
  | 'TABLES_UPDATED'
  | 'INVENTORY_UPDATED'
  | 'OUTLET_UPDATED'
  | 'LICENSE_UPDATED'
  | 'STATION_REVOKED'
  | 'RESYNC';

/**
 * Runs a callback inside a PostgreSQL transaction scoped strictly to `tenantId`
 * under FORCE ROW LEVEL SECURITY (`app.is_super_admin = 'false'`).
 */
export async function withTenantTx<T>(
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('app.is_super_admin', 'false', true), set_config('app.tenant_id', $1, true)",
      [tenantId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs a callback inside a privileged RLS-bypass transaction.
 * Call ONLY after verifying platform admin role or for pre-tenant system tasks.
 */
export async function withAdminTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('app.is_super_admin', 'true', true), set_config('app.tenant_id', '', true)",
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Bumps an outlet's delta-sync cursor and schedules a post-COMMIT PostgreSQL
 * `NOTIFY outlet_events` so Rust SSE wakes connected Master Billing Stations.
 */
export async function bumpCursorAndNotify(
  client: PoolClient,
  tenantId: string,
  outletId: string,
  cursorCol: SyncCursorColumn,
  eventType: OutletEventType,
): Promise<number> {
  await client.query(
    'INSERT INTO outlet_sync_cursors (outlet_id, tenant_id) VALUES ($1, $2) ON CONFLICT (outlet_id) DO NOTHING',
    [outletId, tenantId],
  );
  const allowed: Record<SyncCursorColumn, string> = {
    settings_version: 'settings_version',
    staff_version: 'staff_version',
    catalog_version: 'catalog_version',
    tables_version: 'tables_version',
    inventory_version: 'inventory_version',
  };
  const col = allowed[cursorCol];
  const res = await client.query<{ ver: string }>(
    `UPDATE outlet_sync_cursors SET ${col} = ${col} + 1 WHERE outlet_id = $1 RETURNING ${col}::text AS ver`,
    [outletId],
  );
  await client.query('SELECT notify_outlet_event($1, $2)', [outletId, eventType]);
  return Number(res.rows[0]?.ver ?? 1);
}

/** Emits a post-COMMIT event without bumping a sync cursor (e.g. STATION_REVOKED). */
export async function notifyOutletEvent(
  client: PoolClient,
  outletId: string,
  eventType: OutletEventType,
): Promise<void> {
  await client.query('SELECT notify_outlet_event($1, $2)', [outletId, eventType]);
}

export async function recordAudit(
  client: PoolClient,
  params: {
    tenantId?: string | null;
    outletId?: string | null;
    actorUserId?: string | null;
    actorRole?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
    ipAddress?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO platform_audit_logs
       (tenant_id, outlet_id, actor_user_id, actor_role, action, entity_type, entity_id, metadata, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [
      params.tenantId ?? null,
      params.outletId ?? null,
      params.actorUserId ?? null,
      params.actorRole ?? null,
      params.action,
      params.entityType,
      params.entityId ?? null,
      JSON.stringify(params.metadata ?? {}),
      params.ipAddress ?? null,
    ],
  );
}
