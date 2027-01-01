import Link from 'next/link';
import { and, count, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import {
  inventoryItems,
  invoices as invoicesTable,
  kitchenOrderTickets,
  orders as ordersTable,
  outletMasterStations,
  outletSettings,
} from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { requireOutletPermission, requireWebAccess } from '@/lib/authz';
import { formatINR, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export const metadata = { title: 'Dashboard' };

function startOfTodayIstUtc(now: Date): Date {
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - 5.5 * 60 * 60 * 1000);
}

function invoiceBadgeVariant(status: string): 'success' | 'destructive' | 'warning' | 'secondary' {
  if (status === 'PAID') return 'success';
  if (status === 'CANCELLED') return 'destructive';
  if (status === 'REFUNDED' || status === 'PARTIAL') return 'warning';
  return 'secondary';
}

export default async function DashboardOverviewPage() {
  const base = await requireWebAccess();
  const { ctx, outlet } = await requireOutletPermission(base.activeOutlet.outletId, 'web.overview.view');
  const todayStart = startOfTodayIstUtc(new Date());

  const data = await withTenantTx(ctx.tenantId, async (tx) => {
    const [salesRow] = await tx
      .select({
        netSalesMinor: sql<string>`COALESCE(SUM(CASE WHEN ${invoicesTable.invoiceType} = 'CREDIT_NOTE' THEN -${invoicesTable.grandTotalMinor} ELSE ${invoicesTable.grandTotalMinor} END), 0)::text`,
        invoiceCount: sql<number>`COUNT(*) FILTER (WHERE ${invoicesTable.invoiceType} <> 'CREDIT_NOTE')::int`,
      })
      .from(invoicesTable)
      .where(
        and(
          eq(invoicesTable.outletId, outlet.outletId),
          gte(invoicesTable.createdAt, todayStart),
          ne(invoicesTable.status, 'CANCELLED'),
        ),
      );

    const [openOrdersRow] = await tx
      .select({ total: count() })
      .from(ordersTable)
      .where(
        and(
          eq(ordersTable.outletId, outlet.outletId),
          inArray(ordersTable.status, ['OPEN', 'HOLD', 'BILLED']),
        ),
      );

    const [activeKotsRow] = await tx
      .select({ total: count() })
      .from(kitchenOrderTickets)
      .where(
        and(
          eq(kitchenOrderTickets.outletId, outlet.outletId),
          inArray(kitchenOrderTickets.kitchenStatus, ['PENDING', 'PREPARING', 'READY']),
        ),
      );

    const [settingsRow] = await tx
      .select({ inventoryMode: outletSettings.inventoryMode })
      .from(outletSettings)
      .where(eq(outletSettings.outletId, outlet.outletId))
      .limit(1);

    let lowStockCount = 0;
    if ((settingsRow?.inventoryMode ?? 'DISABLED') === 'TRACKED') {
      const [ls] = await tx
        .select({ total: count() })
        .from(inventoryItems)
        .where(
          and(
            eq(inventoryItems.outletId, outlet.outletId),
            eq(inventoryItems.isActive, true),
            sql`${inventoryItems.reorderLevelTh} > 0`,
            lte(inventoryItems.currentStockTh, inventoryItems.reorderLevelTh),
          ),
        );
      lowStockCount = Number(ls?.total ?? 0);
    }

    const [station] = await tx
      .select({
        stationCode: outletMasterStations.stationCode,
        status: outletMasterStations.status,
        lastSeenAt: outletMasterStations.lastSeenAt,
      })
      .from(outletMasterStations)
      .where(eq(outletMasterStations.outletId, outlet.outletId))
      .limit(1);

    const recentOrders = await tx
      .select({
        id: ordersTable.id,
        orderNumber: ordersTable.orderNumber,
        orderChannelCode: ordersTable.orderChannelCode,
        tableCode: ordersTable.tableCode,
        status: ordersTable.status,
        createdByName: ordersTable.createdByName,
        createdAt: ordersTable.createdAt,
      })
      .from(ordersTable)
      .where(eq(ordersTable.outletId, outlet.outletId))
      .orderBy(desc(ordersTable.createdAt))
      .limit(8);

    const recentInvoices = await tx
      .select({
        id: invoicesTable.id,
        invoiceNumber: invoicesTable.invoiceNumber,
        invoiceType: invoicesTable.invoiceType,
        grandTotalMinor: invoicesTable.grandTotalMinor,
        status: invoicesTable.status,
        createdAt: invoicesTable.createdAt,
      })
      .from(invoicesTable)
      .where(eq(invoicesTable.outletId, outlet.outletId))
      .orderBy(desc(invoicesTable.createdAt))
      .limit(8);

    return {
      todaySalesMinor: Number(salesRow?.netSalesMinor ?? 0),
      todayInvoiceCount: Number(salesRow?.invoiceCount ?? 0),
      openOrdersCount: Number(openOrdersRow?.total ?? 0),
      activeKotsCount: Number(activeKotsRow?.total ?? 0),
      lowStockCount,
      inventoryTracked: (settingsRow?.inventoryMode ?? 'DISABLED') === 'TRACKED',
      station: station ?? null,
      recentOrders,
      recentInvoices,
    };
  });

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader>
            <CardDescription>Today&apos;s Sales (IST)</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{formatINR(data.todaySalesMinor)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {data.todayInvoiceCount} active invoice{data.todayInvoiceCount === 1 ? '' : 's'}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Open Orders</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{data.openOrdersCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            <Link href="/operations/orders" className="underline-offset-4 hover:underline">
              View orders
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>Active KOTs</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{data.activeKotsCount}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            <Link href="/operations/kots" className="underline-offset-4 hover:underline">
              View kitchen queue
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardDescription>{data.inventoryTracked ? 'Low Stock Alerts' : 'Host Terminal'}</CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {data.inventoryTracked ? data.lowStockCount : data.station?.status ?? 'UNPAIRED'}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {data.inventoryTracked ? (
              <Link href="/inventory/low-stock" className="underline-offset-4 hover:underline">
                Review reorder levels
              </Link>
            ) : data.station?.lastSeenAt ? (
              `Last seen ${formatISTDateTime(data.station.lastSeenAt)}`
            ) : (
              <Link href="/link" className="underline-offset-4 hover:underline">
                Link Host Terminal
              </Link>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Recent Orders</CardTitle>
            <CardDescription>Latest checks synced for {outlet.tradeName}.</CardDescription>
            <CardAction>
              <Button variant="outline" size="sm" asChild>
                <Link href="/operations/orders">View all</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Order #</TableHead>
                  <TableHead>Channel</TableHead>
                  <TableHead>Table</TableHead>
                  <TableHead className="text-center">Status</TableHead>
                  <TableHead>Created</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recentOrders.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                      No orders synced yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  data.recentOrders.map((o) => (
                    <TableRow key={o.id}>
                      <TableCell className="font-mono text-xs">{o.orderNumber}</TableCell>
                      <TableCell>{o.orderChannelCode.replaceAll('_', ' ')}</TableCell>
                      <TableCell>{o.tableCode ?? '—'}</TableCell>
                      <TableCell className="text-center">
                        <Badge variant="outline">{o.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatISTDateTime(o.createdAt)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent Invoices</CardTitle>
            <CardDescription>Latest tax invoices, bills of supply, and credit notes.</CardDescription>
            <CardAction>
              <Button variant="outline" size="sm" asChild>
                <Link href="/operations/invoices">View all</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Invoice #</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-center">Status</TableHead>
                  <TableHead>Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.recentInvoices.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                      No invoices synced yet.
                    </TableCell>
                  </TableRow>
                ) : (
                  data.recentInvoices.map((inv) => (
                    <TableRow key={inv.id}>
                      <TableCell className="font-mono text-xs">{inv.invoiceNumber}</TableCell>
                      <TableCell>{inv.invoiceType.replaceAll('_', ' ')}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">
                        {formatINR(Number(inv.grandTotalMinor))}
                      </TableCell>
                      <TableCell className="text-center">
                        <Badge variant={invoiceBadgeVariant(inv.status)}>{inv.status}</Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatISTDateTime(inv.createdAt)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
