import Link from 'next/link';
import { requireWebAccess, canSee } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDateTime, licenseStatusLabel } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export const metadata = { title: 'Dashboard' };

export default async function DashboardOverviewPage() {
  const ctx = await requireWebAccess();
  const outletId = ctx.activeOutlet.outletId;

  const stats = await withTenantTx(ctx.tenantId, async (client) => {
    const todaySales = await client.query<{
      bills: string;
      revenue: string;
      tax: string;
      discounts: string;
    }>(
      `SELECT
         COUNT(*)::text AS bills,
         COALESCE(SUM(grand_total_minor), 0)::text AS revenue,
         COALESCE(SUM(tax_minor), 0)::text AS tax,
         COALESCE(SUM(discount_minor), 0)::text AS discounts
       FROM invoices
       WHERE outlet_id = $1
         AND status <> 'CANCELLED'
         AND invoice_type <> 'CREDIT_NOTE'
         AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date`,
      [outletId],
    );

    const openOrders = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM orders
       WHERE outlet_id = $1 AND status IN ('HOLD', 'OPEN', 'BILLED')`,
      [outletId],
    );

    const counts = await client.query<{
      menu_items: string;
      tables: string;
      team: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM menu_items WHERE outlet_id = $1 AND is_active = TRUE)::text AS menu_items,
         (SELECT COUNT(*) FROM dining_tables WHERE outlet_id = $1 AND is_active = TRUE)::text AS tables,
         (SELECT COUNT(*) FROM user_outlet_assignments WHERE outlet_id = $1 AND is_active = TRUE)::text AS team`,
      [outletId],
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
      sales: todaySales.rows[0] ?? { bills: '0', revenue: '0', tax: '0', discounts: '0' },
      openOrders: Number(openOrders.rows[0]?.cnt ?? 0),
      menuItems: Number(counts.rows[0]?.menu_items ?? 0),
      tables: Number(counts.rows[0]?.tables ?? 0),
      team: Number(counts.rows[0]?.team ?? 0),
      station: station.rows[0] ?? null,
      license: license.rows[0] ?? null,
    };
  });

  const canManageDevices = canSee(ctx.activeOutlet, 'web.devices.manage');

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Overview · ${ctx.activeOutlet.tradeName}`}
        description="Live snapshot synced directly from PostgreSQL 19."
        actions={
          canManageDevices ? (
            <Button asChild size="sm">
              <Link href="/link">Link Master Station</Link>
            </Button>
          ) : null
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Today&apos;s Revenue</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatINR(Number(stats.sales.revenue))}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {stats.sales.bills} invoice(s) · Tax {formatINR(Number(stats.sales.tax))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Open Checks</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{stats.openOrders}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Active on floor &amp; takeaway queue
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Active Menu Items</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{stats.menuItems}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {stats.tables} active table(s) configured
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Assigned Team</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{stats.team}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Universal accounts assigned to this outlet
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Master Billing Station</CardTitle>
              <Badge
                variant={stats.station?.status === 'ACTIVE' ? 'success' : 'secondary'}
              >
                {stats.station?.status ?? 'UNPAIRED'}
              </Badge>
            </div>
            <CardDescription>
              {stats.station?.station_code ?? 'Not initialized'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Hostname</span>
              <span>{stats.station?.hostname ?? '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">App version</span>
              <span>{stats.station?.app_version ?? '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Last heartbeat</span>
              <span>{formatISTDateTime(stats.station?.last_seen_at)}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-base">Outlet License</CardTitle>
              <Badge
                variant={stats.license?.status === 'ACTIVE' ? 'success' : 'warning'}
              >
                {licenseStatusLabel(stats.license?.status ?? 'PENDING_ACTIVATION')}
              </Badge>
            </div>
            <CardDescription>
              {stats.license?.plan_name ?? 'No plan assigned'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Valid until</span>
              <span>{formatISTDateTime(stats.license?.valid_until)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Setup complete</span>
              <span>{ctx.activeOutlet.setupCompleted ? 'Yes' : 'Pending'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Discounts today</span>
              <span>{formatINR(Number(stats.sales.discounts))}</span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
