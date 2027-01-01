import { desc, eq } from 'drizzle-orm';
import { licensePlans, licenseTransactions, outletLicenses } from '@/db/schema';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { withTenantTx } from '@/db/rls';
import { formatINR, formatISTDate, licenseStatusLabel } from '@/lib/format';
import { PageHeader } from '@/components/shell/page-header';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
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

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const [license] = await tx
      .select({
        status: outletLicenses.status,
        validUntil: outletLicenses.validUntil,
        graceUntil: outletLicenses.graceUntil,
        planName: licensePlans.name,
        priceMinor: licensePlans.priceMinor,
        licenseVersion: outletLicenses.licenseVersion,
      })
      .from(outletLicenses)
      .leftJoin(licensePlans, eq(licensePlans.id, outletLicenses.planId))
      .where(eq(outletLicenses.outletId, outlet.outletId))
      .limit(1);

    const transactions = await tx
      .select({
        id: licenseTransactions.id,
        action: licenseTransactions.action,
        receiptNumber: licenseTransactions.receiptNumber,
        durationDays: licenseTransactions.durationDays,
        totalAmountMinor: licenseTransactions.totalAmountMinor,
        paymentMode: licenseTransactions.paymentMode,
        createdAt: licenseTransactions.createdAt,
      })
      .from(licenseTransactions)
      .where(eq(licenseTransactions.outletId, outlet.outletId))
      .orderBy(desc(licenseTransactions.createdAt))
      .limit(50);

    return { license: license ?? null, transactions };
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="License & Subscription"
        description="Subscription status and payment receipts for this outlet."
      />
      <Card>
        <CardHeader>
          <CardTitle>{data.license?.planName ?? 'No plan assigned'}</CardTitle>
          <CardDescription>License version #{data.license?.licenseVersion ?? 1}</CardDescription>
          <CardAction>
            <Badge
              variant={
                data.license?.status === 'ACTIVE'
                  ? 'success'
                  : data.license?.status === 'EXPIRED' ||
                      data.license?.status === 'SUSPENDED' ||
                      data.license?.status === 'CANCELLED'
                    ? 'destructive'
                    : 'warning'
              }
            >
              {licenseStatusLabel(data.license?.status ?? 'PENDING_ACTIVATION')}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-muted-foreground">Valid Until</dt>
              <dd className="font-medium">{formatISTDate(data.license?.validUntil)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Grace Until</dt>
              <dd className="font-medium">{formatISTDate(data.license?.graceUntil)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Plan Price</dt>
              <dd className="font-medium">
                {data.license?.priceMinor ? formatINR(Number(data.license.priceMinor)) : '—'}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Billing History</CardTitle>
        </CardHeader>
        <CardContent>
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
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    No billing transactions yet.
                  </TableCell>
                </TableRow>
              ) : (
                data.transactions.map((t) => (
                  <TableRow key={t.id}>
                    <TableCell className="font-mono text-xs">{t.receiptNumber ?? '—'}</TableCell>
                    <TableCell>{t.action}</TableCell>
                    <TableCell>{t.durationDays}</TableCell>
                    <TableCell>{t.paymentMode ?? '—'}</TableCell>
                    <TableCell className="tabular-nums">{formatINR(Number(t.totalAmountMinor))}</TableCell>
                    <TableCell>{formatISTDate(t.createdAt)}</TableCell>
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
