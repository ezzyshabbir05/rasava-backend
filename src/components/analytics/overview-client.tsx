'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Alert02Icon,
  ArrowRight01Icon,
  Clock01Icon,
  File01Icon,
  ReceiptDollarIcon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import { Bar, BarChart } from '@/components/kino/bar-chart';
import {
  ChartGrid,
  ChartLegend,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from '@/components/kino/chart';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@/components/kino/segmented-control';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import {
  buildOverviewWindow,
  buildSparklineValues,
  formatCompactINR,
  formatDayShort,
  formatSignedINR,
  type OverviewRangeKey,
} from '@/lib/analytics-helpers';
import type { OverviewAnalyticsPayload } from '@/lib/analytics-queries';
import { formatINR, formatISTDate, formatISTDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MetricStrip, type MetricStripItem } from './metric-strip';

const RANGE_OPTIONS: Array<{ value: OverviewRangeKey; label: string }> = [
  { value: '7d', label: '7D' },
  { value: '4w', label: '4W' },
  { value: '12m', label: '12M' },
];

const INR_WHOLE: Intl.NumberFormatOptions = {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
};

const INT_FMT: Intl.NumberFormatOptions = {
  maximumFractionDigits: 0,
};

const formatAxisRupees = (val: number) => formatCompactINR(val * 100);
const formatTooltipRupees = (val: number) => formatINR(Math.round(val * 100));

function invoiceBadgeVariant(status: string): 'success' | 'destructive' | 'warning' | 'secondary' {
  if (status === 'PAID') return 'success';
  if (status === 'CANCELLED') return 'destructive';
  if (status === 'REFUNDED' || status === 'PARTIAL') return 'warning';
  return 'secondary';
}

export function OverviewClient({
  data,
  outletName,
}: {
  data: OverviewAnalyticsPayload;
  outletName: string;
}) {
  const [range, setRange] = useState<OverviewRangeKey>('7d');

  const now = useMemo(() => new Date(data.generatedAtIso), [data.generatedAtIso]);

  const win = useMemo(
    () => buildOverviewWindow(range, data.dailyRevenue, data.dailyPayments, now),
    [range, data.dailyRevenue, data.dailyPayments, now],
  );

  // Signature Blue-Ramp: Previous period = cool slate (--chart-5), Current period = vivid azure (--chart-1)
  const comparisonConfig = useMemo<ChartConfig>(
    () => ({
      previous: {
        label:
          range === '7d'
            ? 'Previous 7 days'
            : range === '4w'
              ? 'Previous 4 weeks'
              : 'Prior 12 months',
        color: 'var(--chart-5)',
      },
      current: {
        label: win.dateRangeLabel,
        color: 'var(--chart-1)',
      },
    }),
    [range, win.dateRangeLabel],
  );

  const comparisonData = useMemo<ChartDatum[]>(
    () =>
      win.points.map((p) => ({
        key: p.key,
        label: p.label,
        fullLabel: p.fullLabel,
        previous: p.previousRevenueMinor / 100,
        current: p.currentRevenueMinor / 100,
      })),
    [win.points],
  );

  // Signature Blue-Ramp stack for movements matching attached Overview PDF
  const movementConfig = useMemo<ChartConfig>(
    () => ({
      taxable: { label: 'Taxable sales', color: 'var(--chart-1)' },
      tax: { label: 'GST collected', color: 'var(--chart-2)' },
      discount: { label: 'Discounts', color: 'var(--chart-3)' },
      refund: { label: 'Refunds / CN', color: 'var(--chart-4)' },
    }),
    [],
  );

  const movementData = useMemo<ChartDatum[]>(
    () =>
      win.points.map((p) => ({
        key: p.key,
        label: p.label,
        fullLabel: p.fullLabel,
        taxable: p.taxableMinor / 100,
        tax: p.taxMinor / 100,
        discount: p.discountMinor / 100,
        refund: p.refundMinor / 100,
      })),
    [win.points],
  );

  const topKpis = useMemo<MetricStripItem[]>(() => {
    const k = win.kpis;
    return [
      {
        id: 'net-revenue',
        label: 'Net revenue',
        value: k.netRevenueMinor / 100,
        format: INR_WHOLE,
        deltaPct: k.netRevenueDeltaPct,
        sparkline: buildSparklineValues(win.points.map((p) => p.currentRevenueMinor / 100)),
        sparklineColor: 'var(--chart-1)',
        note: `${formatSignedINR(k.netRevenueMinor - k.prevNetRevenueMinor)} from ${formatINR(k.prevNetRevenueMinor)}`,
      },
      {
        id: 'net-collected',
        label: 'Revenue collected',
        value: k.netCollectedMinor / 100,
        format: INR_WHOLE,
        deltaPct: k.netCollectedDeltaPct,
        sparkline: buildSparklineValues(win.points.map((p) => p.currentCollectedMinor / 100)),
        sparklineColor: 'var(--chart-2)',
        note: `${formatSignedINR(k.netCollectedMinor - k.prevNetCollectedMinor)} from ${formatINR(k.prevNetCollectedMinor)}`,
      },
      {
        id: 'bills-issued',
        label: 'Bills issued',
        value: k.billCount,
        format: INT_FMT,
        sparkline: buildSparklineValues(win.points.map((p) => p.billCount)),
        sparklineColor: 'var(--chart-3)',
        note:
          k.billCount > 0
            ? `Avg ${formatINR(k.avgBillMinor)} / bill · prev ${k.prevBillCount}`
            : `No change from ${k.prevBillCount}`,
      },
      {
        id: 'discounts-refunds',
        label: 'Discounts & refunds',
        value: k.discountsAndRefundsMinor / 100,
        format: INR_WHOLE,
        deltaPct: k.discountsAndRefundsDeltaPct,
        invertTrendTone: true,
        sparkline: buildSparklineValues(
          win.points.map((p) => (p.discountMinor + p.refundMinor) / 100),
        ),
        sparklineColor: 'var(--chart-negative)',
        note: `Discounts ${formatINR(k.discountMinor)} · CN ${formatINR(k.refundMinor)}`,
      },
    ];
  }, [win.kpis, win.points]);

  const movementKpis = useMemo<MetricStripItem[]>(() => {
    const m = win.movements;
    return [
      {
        id: 'mov-net',
        label: 'Net revenue',
        value: m.netRevenueMinor / 100,
        format: INR_WHOLE,
        prefix: '+',
        swatchColor: 'var(--foreground)',
        note: `Prev ${formatINR(m.prevNetRevenueMinor)}`,
      },
      {
        id: 'mov-taxable',
        label: 'Taxable sales',
        value: m.taxableMinor / 100,
        format: INR_WHOLE,
        swatchColor: 'var(--chart-1)',
        note: `Prev ${formatINR(m.prevTaxableMinor)}`,
      },
      {
        id: 'mov-tax',
        label: 'GST collected',
        value: m.taxMinor / 100,
        format: INR_WHOLE,
        swatchColor: 'var(--chart-2)',
        note: `Prev ${formatINR(m.prevTaxMinor)}`,
      },
      {
        id: 'mov-discount',
        label: 'Discounts',
        value: m.discountMinor / 100,
        format: INR_WHOLE,
        swatchColor: 'var(--chart-3)',
        note: `Prev ${formatINR(m.prevDiscountMinor)}`,
      },
      {
        id: 'mov-refund',
        label: 'Refunds / CN',
        value: m.refundMinor / 100,
        format: INR_WHOLE,
        swatchColor: 'var(--chart-4)',
        note: `Prev ${formatINR(m.prevRefundMinor)}`,
      },
    ];
  }, [win.movements]);

  const alertRows = useMemo(() => {
    const a = data.alerts;
    const rows: Array<{
      id: string;
      icon: typeof Alert02Icon;
      iconTone: string;
      title: string;
      subtitle: string;
      amountLabel: string;
      amountCaption: string;
      cta: string;
      href: string;
    }> = [];

    if (a.unpaidInvoiceCount > 0) {
      rows.push({
        id: 'unpaid',
        icon: ReceiptDollarIcon,
        iconTone: 'bg-destructive/10 text-destructive',
        title: `${a.unpaidInvoiceCount} invoice${a.unpaidInvoiceCount === 1 ? '' : 's'} unpaid or partial`,
        subtitle: 'Pending settlement against issued bills',
        amountLabel: formatINR(a.unpaidDueMinor),
        amountCaption: 'due',
        cta: 'Review invoices',
        href: '/operations/invoices',
      });
    }

    if (a.openShiftCount > 0) {
      rows.push({
        id: 'open-shifts',
        icon: Clock01Icon,
        iconTone: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
        title: `${a.openShiftCount} cash shift${a.openShiftCount === 1 ? '' : 's'} still open`,
        subtitle: a.openShiftOldestAt
          ? `Oldest opened ${formatISTDateTime(a.openShiftOldestAt)}`
          : 'Awaiting day-end reconciliation',
        amountLabel: String(a.openShiftCount),
        amountCaption: 'open',
        cta: 'View Z-reports',
        href: '/reports?tab=z-reports',
      });
    }

    if (a.varianceReportCount > 0) {
      rows.push({
        id: 'variance',
        icon: Wallet01Icon,
        iconTone: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
        title: `${a.varianceReportCount} day-end variance${a.varianceReportCount === 1 ? '' : 's'}`,
        subtitle: 'Non-zero cash drawer variance in last 30 days',
        amountLabel: formatSignedINR(a.netVarianceMinor),
        amountCaption: 'net variance',
        cta: 'Inspect closures',
        href: '/reports?tab=z-reports',
      });
    }

    if (a.creditNoteCount30d > 0) {
      rows.push({
        id: 'credit-notes',
        icon: File01Icon,
        iconTone: 'bg-[var(--chart-1)]/10 text-[var(--chart-2)] dark:text-[var(--chart-3)]',
        title: `${a.creditNoteCount30d} credit note${a.creditNoteCount30d === 1 ? '' : 's'} issued`,
        subtitle: 'Refunds & reversals in the last 30 days',
        amountLabel: formatINR(a.creditNoteTotalMinor30d),
        amountCaption: 'reversed',
        cta: 'View revenue',
        href: '/reports?tab=revenue',
      });
    }

    return rows;
  }, [data.alerts]);

  const updatedLabel = useMemo(() => {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }).format(now);
    } catch {
      return '';
    }
  }, [now]);

  const hasComparisonData = comparisonData.some(
    (d) => Number(d.current) > 0 || Number(d.previous) > 0,
  );
  const hasMovementData = movementData.some(
    (d) =>
      Number(d.taxable) > 0 ||
      Number(d.tax) > 0 ||
      Number(d.discount) > 0 ||
      Number(d.refund) > 0,
  );

  return (
    <div className="space-y-4">
      {/* Band 1: Period Header + Sparkline KPI Strip + Grouped Blue/Slate Comparison Bar Chart */}
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">{win.title}</h2>
            <p className="text-xs text-muted-foreground">
              {win.dateRangeLabel}, {win.compareLabel} · {outletName}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {updatedLabel && (
              <span className="text-xs text-muted-foreground tabular-nums">
                Updated {updatedLabel} IST
              </span>
            )}
            <SegmentedControl
              aria-label="Overview date range"
              value={range}
              onValueChange={(next) => setRange(next as OverviewRangeKey)}
            >
              {RANGE_OPTIONS.map((opt) => (
                <SegmentedControlItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
        </div>

        <MetricStrip items={topKpis} columns={4} size="lg" />

        <CardContent className="px-5 pt-4 pb-5">
          <BarChart
            data={comparisonData}
            index="key"
            config={comparisonConfig}
            label={`Net revenue for ${win.title.toLowerCase()} compared with prior period`}
            locale="en-IN"
            format={formatTooltipRupees}
            stack="none"
            ordered
            categoryFormat={(val) => {
              const row = comparisonData.find((r) => r.key === val);
              return String(row?.fullLabel ?? val);
            }}
            className="h-64"
            empty="No revenue recorded for this period yet."
          >
            <ChartLegend>
              <span className="text-xs text-muted-foreground">
                {hasComparisonData ? win.insight : 'Issue bills on POS to populate comparison trends.'}
              </span>
            </ChartLegend>
            <ChartGrid />
            <ChartYAxis format={formatAxisRupees} />
            <ChartXAxis
              categoryFormat={(val) => {
                const row = comparisonData.find((r) => r.key === val);
                return String(row?.label ?? val);
              }}
            />
            <Bar dataKey="previous" />
            <Bar dataKey="current" />
            <ChartTooltip />
          </BarChart>
        </CardContent>
      </Card>

      {/* Band 2: Needs you + Recent closures & bills */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b border-border/70 px-5 py-4">
            <CardTitle className="text-sm">Needs you</CardTitle>
            <CardDescription className="text-xs">
              {alertRows.length === 0
                ? 'All revenue checks clear'
                : `${alertRows.length} thing${alertRows.length === 1 ? '' : 's'}`}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {alertRows.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 px-5 py-10 text-center">
                <span className="text-sm font-medium">Nothing pending review</span>
                <p className="max-w-xs text-xs text-muted-foreground">
                  No unpaid invoices, open cash shifts, drawer variances, or recent credit notes need attention.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border/70">
                {alertRows.map((row) => (
                  <div
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-muted/40"
                  >
                    <Link
                      href={row.href}
                      className="group flex min-w-0 flex-1 items-center gap-3"
                    >
                      <span
                        className={`flex size-8 shrink-0 items-center justify-center rounded-md ${row.iconTone}`}
                      >
                        <HugeiconsIcon icon={row.icon} className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 text-sm font-medium leading-tight">
                          <span className="truncate">{row.title}</span>
                          <HugeiconsIcon
                            icon={ArrowRight01Icon}
                            className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                          />
                        </div>
                        <p className="truncate text-xs text-muted-foreground">{row.subtitle}</p>
                      </div>
                    </Link>

                    <div className="flex shrink-0 items-center gap-3">
                      <div className="text-right">
                        <div className="text-sm font-semibold tabular-nums">{row.amountLabel}</div>
                        <div className="text-[11px] text-muted-foreground">{row.amountCaption}</div>
                      </div>
                      <Button variant="outline" size="sm" asChild>
                        <Link href={row.href}>{row.cta}</Link>
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="gap-0 overflow-hidden py-0">
          <CardHeader className="border-b border-border/70 px-5 py-4">
            <CardTitle className="text-sm">Recent closures &amp; bills</CardTitle>
            <CardDescription className="text-xs">Latest Z-reports and invoices</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            {data.recentClosures.length === 0 && data.recentInvoices.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 px-5 py-10 text-center">
                <span className="text-sm font-medium">No activity synced yet</span>
                <p className="max-w-xs text-xs text-muted-foreground">
                  Closed day-end reports and issued invoices will appear here as your terminal syncs.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border/70">
                {data.recentClosures.slice(0, 3).map((z) => (
                  <Link
                    key={z.id}
                    href="/reports?tab=z-reports"
                    className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-muted/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--chart-1)]/10 text-[var(--chart-2)] dark:text-[var(--chart-3)]">
                        <HugeiconsIcon icon={Wallet01Icon} className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-medium leading-tight">
                          <span className="truncate">Z-Report · {formatDayShort(z.businessDate)}</span>
                          {z.varianceMinor !== 0 && (
                            <Badge variant="warning" className="px-1.5 py-0 text-[10px]">
                              {formatSignedINR(z.varianceMinor)}
                            </Badge>
                          )}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {z.billCount} bill{z.billCount === 1 ? '' : 's'}
                          {z.closedByName ? ` · Closed by ${z.closedByName}` : ''}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-semibold tabular-nums">
                        {formatINR(z.grandTotalSumMinor)}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {formatISTDate(z.businessDate)}
                      </div>
                    </div>
                  </Link>
                ))}

                {data.recentInvoices.slice(0, 3).map((inv) => (
                  <Link
                    key={inv.id}
                    href="/operations/invoices"
                    className="flex items-center justify-between gap-3 px-5 py-3 transition-colors hover:bg-muted/40"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                        <HugeiconsIcon icon={File01Icon} className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-medium leading-tight">
                          <span className="truncate font-mono text-xs">{inv.invoiceNumber}</span>
                          <Badge variant={invoiceBadgeVariant(inv.status)} className="px-1.5 py-0 text-[10px]">
                            {inv.status}
                          </Badge>
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {inv.invoiceType.replaceAll('_', ' ')} · {formatISTDateTime(inv.createdAt)}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-sm font-semibold tabular-nums">
                        {formatINR(inv.grandTotalMinor)}
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Band 3: Revenue Movements (Blue-Ramp stacked bar chart) */}
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">Revenue movements</h2>
            <p className="text-xs text-muted-foreground">{win.dateRangeLabel}</p>
          </div>
          <Button variant="outline" size="sm" asChild>
            <Link href="/reports">
              View reports
              <HugeiconsIcon icon={ArrowRight01Icon} className="size-3.5" />
            </Link>
          </Button>
        </div>

        <MetricStrip items={movementKpis} columns={5} size="md" />

        <CardContent className="px-5 pt-4 pb-5">
          <BarChart
            data={movementData}
            index="key"
            config={movementConfig}
            label={`Revenue composition breakdown for ${win.title.toLowerCase()}`}
            locale="en-IN"
            format={formatTooltipRupees}
            stack="stacked"
            ordered
            categoryFormat={(val) => {
              const row = movementData.find((r) => r.key === val);
              return String(row?.fullLabel ?? val);
            }}
            className="h-56"
            empty={
              hasMovementData
                ? 'No data for selected window.'
                : 'Breakdown appears once invoices are billed.'
            }
          >
            <ChartGrid />
            <ChartYAxis format={formatAxisRupees} />
            <ChartXAxis
              categoryFormat={(val) => {
                const row = movementData.find((r) => r.key === val);
                return String(row?.label ?? val);
              }}
            />
            <Bar dataKey="taxable" />
            <Bar dataKey="tax" />
            <Bar dataKey="discount" />
            <Bar dataKey="refund" />
            <ChartTooltip />
          </BarChart>
        </CardContent>
      </Card>
    </div>
  );
}
