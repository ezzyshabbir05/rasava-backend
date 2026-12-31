'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowDownRight01Icon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  MoreVerticalIcon,
  RefreshIcon,
} from '@hugeicons/core-free-icons';
import { Area, AreaChart } from '@/components/kino/area-chart';
import { Bar, BarChart } from '@/components/kino/bar-chart';
import { DonutChart, DonutChartCentre } from '@/components/kino/donut-chart';
import { Sparkline } from '@/components/kino/sparkline';
import { AnimatedNumber } from '@/components/kino/animated-number';
import {
  ChartGrid,
  ChartLegend,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from '@/components/kino/chart';
import { PageHeader } from '@/components/shell/page-header';
import { formatINR } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DASHBOARD_DATASETS,
  DASHBOARD_INSIGHTS,
  TIMEFRAME_OPTIONS,
  type KpiCardData,
  type OrderChannel,
  type TimeframeKey,
} from './dashboard-sample-data';

const INR_FORMAT: Intl.NumberFormatOptions = {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
};

const COMPACT_INR = (val: number) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(val);

const REVENUE_CONFIG = {
  dineIn: { label: 'Dine In', color: 'var(--chart-2)' },
  delivery: { label: 'Delivery', color: 'var(--chart-3)' },
  takeAway: { label: 'Take Away', color: 'var(--chart-1)' },
};

const ORDERS_BAR_CONFIG = {
  orders: { label: 'Orders', color: 'var(--chart-2)' },
};

const PAYMENT_DONUT_CONFIG = {
  UPI: { label: 'UPI', color: 'var(--chart-2)' },
  Aggregator: { label: 'Aggregator', color: 'var(--chart-3)' },
  Card: { label: 'Card', color: 'var(--chart-1)' },
  Cash: { label: 'Cash', color: 'var(--chart-4)' },
  Khata: { label: 'Khata', color: 'var(--chart-5)' },
};

const VIRTUAL_BAR_CONFIG = {
  revenue: { label: 'Revenue', color: 'var(--chart-3)' },
};

const OUTCOME_DONUT_CONFIG = {
  Success: { label: 'Success Order', color: 'var(--success)' },
  Cancelled: { label: 'Cancelled Order', color: 'var(--destructive)' },
  Complimentary: { label: 'Complimentary Order', color: 'var(--warning)' },
};

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function DashboardClient() {
  const [timeframe, setTimeframe] = useState<TimeframeKey>('today');
  const [chartStack, setChartStack] = useState<'stacked' | 'none'>('stacked');
  const [activeTab, setActiveTab] = useState('orders');
  const [channelFilter, setChannelFilter] = useState<'All' | OrderChannel>('All');
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);

  const dataset = DASHBOARD_DATASETS[timeframe];

  const filteredOrders = useMemo(() => {
    if (channelFilter === 'All') return dataset.orders;
    return dataset.orders.filter((o) => o.channel === channelFilter);
  }, [dataset.orders, channelFilter]);

  const virtualChartData = useMemo(
    () =>
      dataset.virtualOutlets.map((v) => ({
        brand: v.brandName,
        revenue: Math.round(v.revenueMinor / 100),
      })),
    [dataset.virtualOutlets],
  );

  const outcomeData = useMemo(
    () => [
      { outcome: 'Success', count: dataset.orderStats.successOrders },
      { outcome: 'Cancelled', count: dataset.orderStats.cancelledOrders },
      { outcome: 'Complimentary', count: dataset.orderStats.complimentaryOrders },
    ],
    [dataset.orderStats],
  );

  const notAccountedTotalMinor = useMemo(
    () => dataset.notAccounted.reduce((sum, r) => sum + r.amountMinor, 0),
    [dataset.notAccounted],
  );

  const visibleInsights = useMemo(
    () => DASHBOARD_INSIGHTS.filter((i) => !dismissedIds.includes(i.id)),
    [dismissedIds],
  );

  function handleKpiAction(kpi: KpiCardData, action: 'orders' | 'export' | 'compare') {
    if (action === 'orders') {
      setActiveTab('orders');
      setChannelFilter(
        kpi.id === 'totalSales'
          ? 'All'
          : kpi.id === 'dineIn'
            ? 'Dine In'
            : kpi.id === 'takeAway'
              ? 'Take Away'
              : 'Delivery',
      );
      return;
    }
    if (action === 'export') {
      downloadCsv(
        `dashboard-${kpi.id}-${timeframe}.csv`,
        ['Metric', 'Timeframe', 'Amount (INR)', 'Orders', 'Delta %'],
        [[kpi.label, dataset.label, (kpi.amountMinor / 100).toFixed(2), kpi.orderCount, kpi.deltaPct]],
      );
      toast.success(`Exported ${kpi.label} CSV.`);
      return;
    }
    toast.info(
      `${kpi.label}: ${kpi.deltaPct >= 0 ? '+' : ''}${kpi.deltaPct}% ${dataset.compareLabel} (AOV ${formatINR(kpi.avgOrderMinor)}).`,
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        description={dataset.lastSyncedLabel}
        actions={
          <>
            <Select value={timeframe} onValueChange={(v) => setTimeframe(v as TimeframeKey)}>
              <SelectTrigger className="w-[152px]">
                <SelectValue placeholder="Timeframe" />
              </SelectTrigger>
              <SelectContent>
                {TIMEFRAME_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              variant="outline"
              size="icon"
              aria-label="Refresh dashboard"
              onClick={() => toast.success('Dashboard metrics refreshed.')}
            >
              <HugeiconsIcon icon={RefreshIcon} className="size-4" />
            </Button>
          </>
        }
      />

      {/* KPI Row: Total Sales | Dine In | Take Away | Delivery */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {dataset.kpis.map((kpi, idx) => {
          const isPositive = kpi.deltaPct >= 0;
          const sparkData = kpi.sparkline.map((v, i) => ({
            slot: `T${i + 1}`,
            value: v,
          }));
          const sparkColor =
            idx === 0
              ? 'var(--primary)'
              : idx === 1
                ? 'var(--chart-2)'
                : idx === 2
                  ? 'var(--chart-1)'
                  : 'var(--chart-3)';

          return (
            <Card key={kpi.id}>
              <CardHeader>
                <CardDescription className="font-medium text-muted-foreground">
                  {kpi.label}
                </CardDescription>
                <CardAction>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${kpi.label} options`}
                        className="-mt-1 -mr-1.5"
                      >
                        <HugeiconsIcon icon={MoreVerticalIcon} className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                      <DropdownMenuItem onSelect={() => handleKpiAction(kpi, 'orders')}>
                        View in Orders
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => handleKpiAction(kpi, 'compare')}>
                        Compare {dataset.compareLabel}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => handleKpiAction(kpi, 'export')}>
                        Export CSV
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </CardAction>
              </CardHeader>

              <CardContent className="space-y-3">
                <div className="space-y-1">
                  <div className="text-2xl leading-tight font-semibold tracking-tight tabular-nums">
                    <AnimatedNumber
                      value={kpi.amountMinor / 100}
                      locale="en-IN"
                      format={INR_FORMAT}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="tabular-nums">{kpi.orderCount} order(s)</span>
                    <span
                      className={`inline-flex items-center gap-0.5 font-medium tabular-nums ${
                        isPositive ? 'text-success-foreground' : 'text-destructive'
                      }`}
                    >
                      <HugeiconsIcon
                        icon={isPositive ? ArrowUpRight01Icon : ArrowDownRight01Icon}
                        className="size-3.5"
                      />
                      {isPositive ? '+' : ''}
                      {kpi.deltaPct}%
                    </span>
                  </div>
                </div>

                <Sparkline
                  variant="area"
                  fit
                  data={sparkData}
                  index="slot"
                  config={{ value: { label: kpi.label, color: sparkColor } }}
                  label={`${kpi.label} trend`}
                  locale="en-IN"
                  format={INR_FORMAT}
                  className="h-11"
                >
                  <ChartTooltip />
                </Sparkline>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Main Content Grid */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left 8 Columns: Revenue Chart + Bottom Tabs */}
        <div className="min-w-0 space-y-4 lg:col-span-8">
          <Card>
            <CardHeader>
              <CardTitle>Revenue by Channel</CardTitle>
              <CardDescription>{dataset.label}</CardDescription>
              <CardAction>
                <div className="flex items-center gap-1 rounded-md border p-0.5">
                  <Button
                    type="button"
                    size="xs"
                    variant={chartStack === 'stacked' ? 'secondary' : 'ghost'}
                    onClick={() => setChartStack('stacked')}
                  >
                    Stacked
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={chartStack === 'none' ? 'secondary' : 'ghost'}
                    onClick={() => setChartStack('none')}
                  >
                    Overlap
                  </Button>
                </div>
              </CardAction>
            </CardHeader>
            <CardContent>
              <AreaChart
                data={dataset.revenueSeries as unknown as Array<Record<string, unknown>>}
                index="label"
                config={REVENUE_CONFIG}
                stack={chartStack}
                ordered
                label="Revenue by channel"
                locale="en-IN"
                format={INR_FORMAT}
                className="h-72"
              >
                <ChartGrid />
                <ChartXAxis />
                <ChartYAxis format={COMPACT_INR} />
                <Area dataKey="takeAway" />
                <Area dataKey="delivery" />
                <Area dataKey="dineIn" />
                <ChartLegend />
                <ChartTooltip />
              </AreaChart>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <TabsList className="flex-wrap">
                    <TabsTrigger value="orders">Orders</TabsTrigger>
                    <TabsTrigger value="online-payments">Online Payments</TabsTrigger>
                    <TabsTrigger value="virtual-outlets">Virtual Outlets</TabsTrigger>
                    <TabsTrigger value="not-accounted">
                      Not Accounted ({dataset.notAccounted.length})
                    </TabsTrigger>
                  </TabsList>

                  {activeTab === 'orders' && channelFilter !== 'All' && (
                    <Button variant="ghost" size="xs" onClick={() => setChannelFilter('All')}>
                      Clear filter: {channelFilter}
                    </Button>
                  )}
                </div>

                <TabsContent value="orders" className="space-y-4">
                  <BarChart
                    data={dataset.revenueSeries as unknown as Array<Record<string, unknown>>}
                    index="label"
                    config={ORDERS_BAR_CONFIG}
                    ordered
                    label="Order volume"
                    locale="en-IN"
                    className="h-52"
                  >
                    <ChartGrid />
                    <ChartXAxis />
                    <ChartYAxis />
                    <Bar dataKey="orders" />
                    <ChartTooltip />
                  </BarChart>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Order</TableHead>
                        <TableHead>Channel</TableHead>
                        <TableHead>Source</TableHead>
                        <TableHead className="text-right">Items</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Time</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredOrders.map((row) => (
                        <TableRow key={row.orderNo}>
                          <TableCell className="font-mono text-xs font-medium">
                            {row.orderNo}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{row.channel}</Badge>
                          </TableCell>
                          <TableCell>{row.source}</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {row.itemsCount}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatINR(row.amountMinor)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                row.status === 'Settled'
                                  ? 'success'
                                  : row.status === 'Open'
                                    ? 'warning'
                                    : 'secondary'
                              }
                            >
                              {row.status}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground">
                            {row.timeLabel}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>

                <TabsContent value="online-payments" className="space-y-4">
                  <div className="grid gap-4 md:grid-cols-12 md:items-center">
                    <div className="md:col-span-5">
                      <DonutChart
                        data={dataset.paymentMix as unknown as Array<Record<string, unknown>>}
                        index="method"
                        dataKey="amount"
                        valueLabel="Collected"
                        config={PAYMENT_DONUT_CONFIG}
                        label="Payment mode breakdown"
                        locale="en-IN"
                        format={INR_FORMAT}
                        sliceGap={2}
                        grow
                        className="h-56"
                      >
                        <DonutChartCentre />
                        <ChartTooltip />
                      </DonutChart>
                    </div>
                    <div className="space-y-2 md:col-span-7">
                      {dataset.paymentMix.map((p) => (
                        <div
                          key={p.method}
                          className="flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-sm"
                        >
                          <div>
                            <div className="font-medium">{p.method}</div>
                            <div className="text-xs text-muted-foreground">
                              {p.count} transaction(s)
                            </div>
                          </div>
                          <div className="font-semibold tabular-nums">
                            {formatINR(p.amount * 100)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Batch</TableHead>
                        <TableHead>Provider</TableHead>
                        <TableHead className="text-right">Gross</TableHead>
                        <TableHead className="text-right">Fees</TableHead>
                        <TableHead className="text-right">Net Payout</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {dataset.settlements.map((s) => (
                        <TableRow key={s.batchId}>
                          <TableCell className="font-mono text-xs">{s.batchId}</TableCell>
                          <TableCell>
                            <div className="font-medium">{s.provider}</div>
                            <div className="text-xs text-muted-foreground">{s.dateLabel}</div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {formatINR(s.grossMinor)}
                          </TableCell>
                          <TableCell className="text-right text-muted-foreground tabular-nums">
                            {formatINR(s.feeMinor)}
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatINR(s.netMinor)}
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                s.status === 'Settled'
                                  ? 'success'
                                  : s.status === 'On Hold'
                                    ? 'destructive'
                                    : 'warning'
                              }
                            >
                              {s.status}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>

                <TabsContent value="virtual-outlets" className="space-y-4">
                  <BarChart
                    data={virtualChartData}
                    index="brand"
                    config={VIRTUAL_BAR_CONFIG}
                    orientation="horizontal"
                    label="Revenue by virtual outlet"
                    locale="en-IN"
                    format={INR_FORMAT}
                    className="h-52"
                  >
                    <ChartGrid />
                    <ChartXAxis format={COMPACT_INR} />
                    <ChartYAxis />
                    <Bar dataKey="revenue" />
                    <ChartTooltip />
                  </BarChart>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Brand</TableHead>
                        <TableHead>Platforms</TableHead>
                        <TableHead className="text-right">Orders</TableHead>
                        <TableHead className="text-right">Revenue</TableHead>
                        <TableHead className="text-right">Avg Prep</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {dataset.virtualOutlets.map((v) => (
                        <TableRow key={v.id}>
                          <TableCell className="font-medium">{v.brandName}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {v.platform}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{v.orders}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatINR(v.revenueMinor)}
                          </TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                            {v.avgPrepMins} min
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                v.status === 'Live'
                                  ? 'success'
                                  : v.status === 'Busy'
                                    ? 'warning'
                                    : 'secondary'
                              }
                            >
                              {v.status}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>

                <TabsContent value="not-accounted" className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-sm">
                    <span className="text-muted-foreground">
                      Awaiting reconciliation ({dataset.notAccounted.length} item(s))
                    </span>
                    <span className="font-semibold tabular-nums">
                      {formatINR(notAccountedTotalMinor)}
                    </span>
                  </div>

                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Reference</TableHead>
                        <TableHead>Channel</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                        <TableHead className="text-right">Age</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {dataset.notAccounted.map((row) => (
                        <TableRow key={row.refNo}>
                          <TableCell>
                            <div className="font-mono text-xs font-medium">{row.refNo}</div>
                            <div className="text-xs text-muted-foreground">{row.note}</div>
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline">{row.channel}</Badge>
                          </TableCell>
                          <TableCell>
                            <Badge
                              variant={
                                row.reason === 'Void Dispute' || row.reason === 'Aggregator Hold'
                                  ? 'destructive'
                                  : 'warning'
                              }
                            >
                              {row.reason}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right font-medium tabular-nums">
                            {formatINR(row.amountMinor)}
                          </TableCell>
                          <TableCell className="text-right text-xs text-muted-foreground">
                            {row.ageLabel}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>
        </div>

        {/* Right 4 Columns: Important Insights + Order Statistics */}
        <div className="min-w-0 space-y-4 lg:col-span-4">
          <Card>
            <CardHeader>
              <CardTitle>Important Insights</CardTitle>
              <CardDescription>Catalog, tax &amp; stock items needing attention</CardDescription>
              {dismissedIds.length > 0 && (
                <CardAction>
                  <Button variant="ghost" size="xs" onClick={() => setDismissedIds([])}>
                    Restore ({dismissedIds.length})
                  </Button>
                </CardAction>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {visibleInsights.length === 0 ? (
                <div className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                  No pending items.
                </div>
              ) : (
                visibleInsights.map((item) => (
                  <div key={item.id} className="space-y-2 rounded-lg border p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-sm leading-snug font-medium">{item.title}</div>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {item.description}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Dismiss ${item.title}`}
                        className="-mt-1 -mr-1.5 shrink-0"
                        onClick={() => setDismissedIds((prev) => [...prev, item.id])}
                      >
                        <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
                      </Button>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <Badge
                        variant={
                          item.severity === 'destructive'
                            ? 'destructive'
                            : item.severity === 'warning'
                              ? 'warning'
                              : 'secondary'
                        }
                      >
                        {item.countLabel}
                      </Badge>
                      <Button asChild variant="link" size="xs" className="h-auto px-0">
                        <Link href={item.href}>{item.ctaLabel}</Link>
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Order Statistics</CardTitle>
              <CardDescription>{dataset.label}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border p-3.5">
                  <div className="text-xs text-muted-foreground">Success Order</div>
                  <div className="mt-1 text-xl leading-tight font-semibold tabular-nums">
                    <AnimatedNumber value={dataset.orderStats.successOrders} locale="en-IN" />
                  </div>
                </div>

                <div className="rounded-lg border p-3.5">
                  <div className="text-xs text-muted-foreground">Cancelled Order</div>
                  <div className="mt-1 text-xl leading-tight font-semibold tabular-nums">
                    <AnimatedNumber value={dataset.orderStats.cancelledOrders} locale="en-IN" />
                  </div>
                </div>

                <div className="rounded-lg border p-3.5">
                  <div className="text-xs text-muted-foreground">Complimentary</div>
                  <div className="mt-1 text-xl leading-tight font-semibold tabular-nums">
                    <AnimatedNumber
                      value={dataset.orderStats.complimentaryOrders}
                      locale="en-IN"
                    />
                  </div>
                </div>

                <div className="rounded-lg border p-3.5">
                  <div className="text-xs text-muted-foreground">Table TAT</div>
                  <div className="mt-1 text-xl leading-tight font-semibold tabular-nums">
                    <AnimatedNumber
                      value={dataset.orderStats.tableTurnAroundMinutes}
                      locale="en-IN"
                    />
                    <span className="ml-1 text-xs font-normal text-muted-foreground">min</span>
                  </div>
                </div>
              </div>

              <DonutChart
                data={outcomeData}
                index="outcome"
                dataKey="count"
                valueLabel="Orders"
                config={OUTCOME_DONUT_CONFIG}
                label="Order outcomes"
                locale="en-IN"
                sliceGap={2}
                grow
                className="h-52"
              >
                <DonutChartCentre />
                <ChartTooltip />
              </DonutChart>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
