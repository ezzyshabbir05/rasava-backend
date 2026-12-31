import { requireWebAccess, canSee } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { DashboardClient } from './dashboard-client';

export const metadata = { title: 'Dashboard' };

export default async function DashboardOverviewPage() {
  const ctx = await requireWebAccess();
  const outletId = ctx.activeOutlet.outletId;

  const live = await withTenantTx(ctx.tenantId, async (client) => {
    const counts = await client.query<{
      menu_items: string;
      tables: string;
      team: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM menu_items WHERE outlet_id = $1 AND is_active = TRUE)::text AS menu_items,
         (SELECT COUNT(*) FROM dining_tables WHERE outlet_id = $1 AND is_active = TRUE)::text AS tables,
         (
           (SELECT COUNT(*) FROM user_outlet_access WHERE outlet_id = $1 AND is_active = TRUE)
           + (SELECT COUNT(*) FROM users WHERE tenant_id = $2 AND is_owner = TRUE)
         )::text AS team`,
      [outletId, ctx.tenantId],
    );

    const station = await client.query<{
      station_code: string;
      status: string;
      hostname: string | null;
      last_seen_at: Date | null;
      app_version: string | null;
    }>(
      `SELECT station_code, status::text AS status, hostname, last_seen_at, app_version
       FROM outlet_master_stations WHERE outlet_id = $1`,
      [outletId],
    );

    const license = await client.query<{
      status: string;
      valid_until: Date | null;
      plan_name: string | null;
    }>(
      `SELECT ol.status::text AS status, ol.valid_until, lp.name AS plan_name
       FROM outlet_licenses ol
       LEFT JOIN license_plans lp ON lp.id = ol.plan_id
       WHERE ol.outlet_id = $1`,
      [outletId],
    );

    return {
      menuItems: Number(counts.rows[0]?.menu_items ?? 0),
      tables: Number(counts.rows[0]?.tables ?? 0),
      team: Number(counts.rows[0]?.team ?? 0),
      station: station.rows[0]
        ? {
            stationCode: station.rows[0].station_code,
            status: station.rows[0].status,
            hostname: station.rows[0].hostname,
            lastSeenAt: station.rows[0].last_seen_at?.toISOString() ?? null,
            appVersion: station.rows[0].app_version,
          }
        : null,
      license: license.rows[0]
        ? {
            status: license.rows[0].status,
            validUntil: license.rows[0].valid_until?.toISOString() ?? null,
            planName: license.rows[0].plan_name,
          }
        : null,
    };
  });

  return (
    <DashboardClient
      outletName={ctx.activeOutlet.tradeName}
      setupCompleted={ctx.activeOutlet.setupCompleted}
      menuItemsCount={live.menuItems}
      tablesCount={live.tables}
      teamCount={live.team}
      canManageDevices={canSee(ctx.activeOutlet, 'web.devices.manage')}
      station={live.station}
      license={live.license}
    />
  );
}
