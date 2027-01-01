import { sql } from 'drizzle-orm';
import { db, type DbOrTx, type DbTx } from './index';
import { platformAuditLogs } from './schema';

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
  | 'LICENSE_UPDATED'
  | 'STATION_REVOKED'
  | 'RESYNC';

/**
 * Runs a callback inside a Drizzle PostgreSQL transaction scoped strictly to
 * `tenantId` under FORCE ROW LEVEL SECURITY (`app.is_super_admin = 'false'`).
 */
export async function withTenantTx<T>(
  tenantId: string,
  fn: (tx: DbTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.is_super_admin', 'false', true), set_config('app.tenant_id', ${tenantId}, true)`,
    );
    return fn(tx);
  });
}

/**
 * Runs a callback inside a privileged RLS-bypass Drizzle transaction.
 * Call ONLY after verifying platform admin role or for pre-tenant system tasks.
 */
export async function withAdminTx<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.is_super_admin', 'true', true), set_config('app.tenant_id', '', true)`,
    );
    return fn(tx);
  });
}

/**
 * Bumps an outlet's delta-sync cursor and schedules a post-COMMIT PostgreSQL
 * `NOTIFY outlet_events` so connected Master Stations wake immediately.
 */
export async function bumpCursorAndNotify(
  tx: DbOrTx,
  tenantId: string,
  outletId: string,
  cursorCol: SyncCursorColumn,
  eventType: OutletEventType,
): Promise<number> {
  const res = await tx.execute<{ ver: string }>(sql`
    INSERT INTO outlet_sync_cursors (outlet_id, tenant_id, ${sql.raw(cursorCol)})
    VALUES (${outletId}::uuid, ${tenantId}::uuid, 1)
    ON CONFLICT (outlet_id) DO UPDATE
      SET ${sql.raw(cursorCol)} = outlet_sync_cursors.${sql.raw(cursorCol)} + 1
    RETURNING ${sql.raw(cursorCol)}::text AS ver
  `);

  await tx.execute(sql`SELECT notify_outlet_event(${outletId}, ${eventType})`);
  const firstRow = (res as { rows?: Array<{ ver?: string }> }).rows?.[0];
  return Number(firstRow?.ver ?? 1);
}

/** Emits a post-COMMIT event without bumping a sync cursor (e.g. STATION_REVOKED). */
export async function notifyOutletEvent(
  tx: DbOrTx,
  outletId: string,
  eventType: OutletEventType,
): Promise<void> {
  await tx.execute(sql`SELECT notify_outlet_event(${outletId}, ${eventType})`);
}

export async function recordAudit(
  tx: DbOrTx,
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
  await tx.insert(platformAuditLogs).values({
    tenantId: params.tenantId ?? null,
    outletId: params.outletId ?? null,
    actorUserId: params.actorUserId ?? null,
    actorRole: params.actorRole ?? null,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId ?? null,
    metadata: params.metadata ?? {},
    ipAddress: params.ipAddress ?? null,
  });
}
