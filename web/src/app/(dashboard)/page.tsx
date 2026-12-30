import Link from 'next/link';
import { requireWebAccess, canSee } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDateTime, licenseStatusLabel } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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
          <CardHeader>
            <CardDescription>Today&apos;s Revenue</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {formatINR(Number(stats.sales.revenue))}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">
              {stats.sales.bills} invoice(s) · Tax {formatINR(Number(stats.sales.tax))}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Open Checks</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{stats.openOrders}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">
              Active on floor &amp; takeaway queue
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Active Menu Items</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{stats.menuItems}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">
              {stats.tables} active table(s) configured
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Assigned Team</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{stats.team}</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-xs text-muted-foreground">
              Universal accounts assigned to this outlet
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Master Billing Station</CardTitle>
            <CardDescription>
              {stats.station?.station_code ?? 'Not initialized'}
            </CardDescription>
            <CardAction>
              <Badge variant={stats.station?.status === 'ACTIVE' ? 'success' : 'secondary'}>
                {stats.station?.status ?? 'UNPAIRED'}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Hostname</dt>
                <dd>{stats.station?.hostname ?? '—'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">App version</dt>
                <dd>{stats.station?.app_version ?? '—'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Last heartbeat</dt>
                <dd>{formatISTDateTime(stats.station?.last_seen_at)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Outlet License</CardTitle>
            <CardDescription>
              {stats.license?.plan_name ?? 'No plan assigned'}
            </CardDescription>
            <CardAction>
              <Badge variant={stats.license?.status === 'ACTIVE' ? 'success' : 'warning'}>
                {licenseStatusLabel(stats.license?.status ?? 'PENDING_ACTIVATION')}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent>
            <dl className="space-y-1 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Valid until</dt>
                <dd>{formatISTDateTime(stats.license?.valid_until)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Setup complete</dt>
                <dd>{ctx.activeOutlet.setupCompleted ? 'Yes' : 'Pending'}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Discounts today</dt>
                <dd>{formatINR(Number(stats.sales.discounts))}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
