import { eq, sql } from 'drizzle-orm';
import { db, type DbOrTx, type DbTx } from './index';
import { outletSyncCursors, platformAuditLogs } from './schema';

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
  await tx
    .insert(outletSyncCursors)
    .values({ outletId, tenantId })
    .onConflictDoNothing({ target: outletSyncCursors.outletId });

  const cursorField = {
    settings_version: {
      settingsVersion: sql`${outletSyncCursors.settingsVersion} + 1`,
      returning: outletSyncCursors.settingsVersion,
    },
    staff_version: {
      staffVersion: sql`${outletSyncCursors.staffVersion} + 1`,
      returning: outletSyncCursors.staffVersion,
    },
    catalog_version: {
      catalogVersion: sql`${outletSyncCursors.catalogVersion} + 1`,
      returning: outletSyncCursors.catalogVersion,
    },
    tables_version: {
      tablesVersion: sql`${outletSyncCursors.tablesVersion} + 1`,
      returning: outletSyncCursors.tablesVersion,
    },
    inventory_version: {
      inventoryVersion: sql`${outletSyncCursors.inventoryVersion} + 1`,
      returning: outletSyncCursors.inventoryVersion,
    },
  }[cursorCol];

  const [updated] = await tx
    .update(outletSyncCursors)
    .set(
      cursorCol === 'settings_version'
        ? { settingsVersion: sql`${outletSyncCursors.settingsVersion} + 1` }
        : cursorCol === 'staff_version'
          ? { staffVersion: sql`${outletSyncCursors.staffVersion} + 1` }
          : cursorCol === 'catalog_version'
            ? { catalogVersion: sql`${outletSyncCursors.catalogVersion} + 1` }
            : cursorCol === 'tables_version'
              ? { tablesVersion: sql`${outletSyncCursors.tablesVersion} + 1` }
              : { inventoryVersion: sql`${outletSyncCursors.inventoryVersion} + 1` },
    )
    .where(eq(outletSyncCursors.outletId, outletId))
    .returning({ ver: cursorField.returning });

  await tx.execute(sql`SELECT notify_outlet_event(${outletId}, ${eventType})`);
  return Number(updated?.ver ?? 1);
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
