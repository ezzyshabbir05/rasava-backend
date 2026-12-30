import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate, licenseStatusLabel } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export const metadata = { title: 'License' };

export default async function LicensePage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(
    base.activeOutlet.outletId,
    'web.devices.manage',
  );

  const data = await withTenantTx(ctx.tenantId, async (client) => {
    const lic = await client.query<{
      status: string;
      valid_until: Date | null;
      grace_until: Date | null;
      plan_name: string | null;
      price_minor: string | null;
      license_version: string;
    }>(
      `SELECT ol.status::text AS status, ol.valid_until, ol.grace_until, lp.name AS plan_name,
              lp.price_minor::text AS price_minor, ol.license_version::text AS license_version
       FROM outlet_licenses ol
       LEFT JOIN license_plans lp ON lp.id = ol.plan_id
       WHERE ol.outlet_id = $1`,
      [outlet.outletId],
    );
    const txns = await client.query<{
      id: string;
      action: string;
      receipt_number: string | null;
      duration_days: number;
      total_amount_minor: string;
      payment_mode: string | null;
      created_at: Date;
    }>(
      `SELECT id, action, receipt_number, duration_days, total_amount_minor::text AS total_amount_minor,
              payment_mode, created_at
       FROM license_transactions
       WHERE outlet_id = $1
       ORDER BY created_at DESC LIMIT 50`,
      [outlet.outletId],
    );
    return { license: lic.rows[0] ?? null, transactions: txns.rows };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="License & Subscription"
        description="Subscription status and payment receipts for this outlet."
      />
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>{data.license?.plan_name ?? 'No plan assigned'}</CardTitle>
              <CardDescription>License version #{data.license?.license_version ?? '1'}</CardDescription>
            </div>
            <Badge variant={data.license?.status === 'ACTIVE' ? 'success' : 'warning'}>
              {licenseStatusLabel(data.license?.status ?? 'PENDING_ACTIVATION')}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm sm:grid-cols-3">
          <div>
            <div className="text-xs text-muted-foreground">Valid Until</div>
            <div className="font-medium">{formatISTDate(data.license?.valid_until)}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Grace Until</div>
            <div className="font-medium">{formatISTDate(data.license?.grace_until)}</div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Plan Price</div>
            <div className="font-medium">
              {data.license?.price_minor ? formatINR(Number(data.license.price_minor)) : '—'}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Billing History</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Receipt</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>Amount</TableHead>
                <TableHead>Date</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.transactions.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    No billing transactions yet.
                  </TableCell>
                </TableRow>
              ) : (
                data.transactions.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-mono text-xs">{t.receipt_number ?? '—'}</TableCell>
                    <TableCell>{t.action}</TableCell>
                    <TableCell>{t.duration_days}</TableCell>
                    <TableCell>{t.payment_mode ?? '—'}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(t.total_amount_minor))}</TableCell>
                    <TableCell>{formatISTDate(t.created_at)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
