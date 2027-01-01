'use client';

import { useMemo, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Download01Icon } from '@hugeicons/core-free-icons';
import { Bar, BarChart } from '@/components/kino/bar-chart';
import { BarList } from '@/components/kino/bar-list';
import {
  ChartGrid,
  ChartLegend,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from '@/components/kino/chart';
import { DonutChart, DonutChartCentre } from '@/components/kino/donut-chart';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@/components/kino/segmented-control';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import {
  buildTenderSummary,
  buildTendersCsv,
  formatCompactINR,
  formatTenderLabel,
  rangeMonthCount,
  type MonthlyTenderRow,
  type ReportsRangeKey,
} from '@/lib/analytics-helpers';
import { formatINR } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { MetricStrip, type MetricStripItem } from './metric-strip';

const RANGE_OPTIONS: Array<{ value: ReportsRangeKey; label: string }> = [
  { value: '3m', label: '3M' },
  { value: '6m', label: '6M' },
  { value: '12m', label: '12M' },
];

const SERIES_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
];

const INR_WHOLE: Intl.NumberFormatOptions = {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
};

const formatAxisRupees = (val: number) => formatCompactINR(val * 100);
const formatTooltipRupees = (val: number) => formatINR(Math.round(val * 100));

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function TendersReportClient({
  monthlyTenders,
  generatedAtIso,
  outletName,
}: {
  monthlyTenders: MonthlyTenderRow[];
  generatedAtIso: string;
  outletName?: string;
}) {
  const [range, setRange] = useState<ReportsRangeKey>('12m');
  const now = useMemo(() => new Date(generatedAtIso), [generatedAtIso]);
  const monthCount = rangeMonthCount(range);

  const summary = useMemo(
    () => buildTenderSummary(monthlyTenders, monthCount, now),
    [monthlyTenders, monthCount, now],
  );

  const kpis = useMemo<MetricStripItem[]>(() => {
    const t = summary.totals;
    return [
      {
        id: 't-collected',
        label: 'Total collected',
        value: t.totalCollectedMinor / 100,
        format: INR_WHOLE,
        note: `${t.totalTxCount} transaction${t.totalTxCount === 1 ? '' : 's'}`,
      },
      {
        id: 't-refunded',
        label: 'Total refunded',
        value: t.totalRefundedMinor / 100,
        format: INR_WHOLE,
        note:
          t.totalTipsMinor > 0
            ? `Tips recorded ${formatINR(t.totalTipsMinor)}`
            : 'No tips recorded',
      },
      {
        id: 't-net',
        label: 'Net settlement',
        value: t.netSettlementMinor / 100,
        format: INR_WHOLE,
        note: `Across ${summary.byTender.length} payment mode${summary.byTender.length === 1 ? '' : 's'}`,
      },
      {
        id: 't-top',
        label: 'Top tender share',
        value: t.topTender ? t.topTender.sharePct : 0,
        format: { maximumFractionDigits: 1 },
        note: t.topTender
          ? `${t.topTender.label} · ${formatINR(t.topTender.netMinor)}`
          : 'No payments recorded yet',
      },
    ];
  }, [summary]);

  const donutConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    summary.byTender.forEach((t, idx) => {
      cfg[t.tenderType] = {
        label: t.label,
        color: SERIES_COLORS[idx % SERIES_COLORS.length],
      };
    });
    return cfg;
  }, [summary.byTender]);

  const donutData = useMemo<ChartDatum[]>(
    () =>
      summary.byTender
        .filter((t) => t.netMinor > 0)
        .map((t) => ({
          tender: t.tenderType,
          amount: t.netMinor / 100,
        })),
    [summary.byTender],
  );

  const barListConfig = useMemo<ChartConfig>(
    () => ({
      amount: { label: 'Net settled', color: 'var(--chart-1)' },
    }),
    [],
  );

  const barListData = useMemo<ChartDatum[]>(
    () =>
      summary.byTender
        .filter((t) => t.netMinor > 0)
        .map((t) => ({
          tender: t.label,
          amount: t.netMinor / 100,
        })),
    [summary.byTender],
  );

  const monthlyConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    summary.tenderKeys.forEach((key, idx) => {
      cfg[key] = {
        label: formatTenderLabel(key),
        color: SERIES_COLORS[idx % SERIES_COLORS.length],
      };
    });
    return cfg;
  }, [summary.tenderKeys]);

  const monthlyData = useMemo<ChartDatum[]>(
    () =>
      summary.monthlySeries.map((row) => {
        const out: ChartDatum = {
          month: String(row.month),
          label: String(row.label),
          fullLabel: String(row.fullLabel),
        };
        for (const k of summary.tenderKeys) {
          out[k] = Number(row[k] ?? 0) / 100;
        }
        return out;
      }),
    [summary.monthlySeries, summary.tenderKeys],
  );

  function handleExportCsv() {
    const csv = buildTendersCsv(summary.byTender);
    const suffix = outletName ? outletName.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'outlet';
    downloadCsv(`rasava-tenders-${suffix}-${range}.csv`, csv);
  }

  return (
    <div className="space-y-4">
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">Tender breakdown</h2>
            <p className="text-xs text-muted-foreground">
              {summary.dateRangeLabel} · Cash, UPI, Card, Khata &amp; refunds
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              aria-label="Tender report range"
              value={range}
              onValueChange={(next) => setRange(next as ReportsRangeKey)}
            >
              {RANGE_OPTIONS.map((opt) => (
                <SegmentedControlItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
            <Button variant="outline" size="sm" onClick={handleExportCsv}>
              <HugeiconsIcon icon={Download01Icon} className="size-3.5" />
              Export CSV
            </Button>
          </div>
        </div>

        <MetricStrip items={kpis} columns={4} size="lg" />

        <CardContent className="grid gap-6 px-5 py-5 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Share by payment mode</h3>
            <p className="mb-3 text-xs text-muted-foreground">Net settlement mix for this period.</p>
            <DonutChart
              data={donutData}
              index="tender"
              dataKey="amount"
              config={donutConfig}
              label="Share of net settlement by payment mode"
              valueLabel="Settled"
              innerRadius={0.68}
              locale="en-IN"
              format={formatTooltipRupees}
              className="h-72"
              empty="No settled payments recorded yet."
            >
              <ChartLegend position="bottom" />
              <DonutChartCentre />
              <ChartTooltip />
            </DonutChart>
          </div>

          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Ranked tenders</h3>
            <p className="mb-3 text-xs text-muted-foreground">
              Payment modes sorted by net settled amount.
            </p>
            <BarList
              data={barListData}
              index="tender"
              config={barListConfig}
              label="Payment tenders ranked by net settlement"
              locale="en-IN"
              empty="No payments recorded for this period."
            />
          </div>
        </CardContent>

        {summary.tenderKeys.length > 0 && (
          <CardContent className="border-t border-border/70 px-5 pt-5 pb-4">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Monthly tender trend</h3>
            <p className="mb-3 text-xs text-muted-foreground">
              Net collections split by payment mode across each month.
            </p>
            <BarChart
              data={monthlyData}
              index="month"
              config={monthlyConfig}
              label="Monthly payment collections by tender type"
              locale="en-IN"
              format={formatTooltipRupees}
              stack="stacked"
              ordered
              categoryFormat={(val) => {
                const row = monthlyData.find((r) => r.month === val);
                return String(row?.fullLabel ?? val);
              }}
              className="h-60"
              empty="No monthly tender data recorded yet."
            >
              <ChartLegend />
              <ChartGrid />
              <ChartYAxis format={formatAxisRupees} />
              <ChartXAxis
                categoryFormat={(val) => {
                  const row = monthlyData.find((r) => r.month === val);
                  return String(row?.label ?? val);
                }}
              />
              {summary.tenderKeys.map((k) => (
                <Bar key={k} dataKey={k} />
              ))}
              <ChartTooltip />
            </BarChart>
          </CardContent>
        )}

        <div className="border-t border-border/70">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Tender</TableHead>
                <TableHead className="text-right">Transactions</TableHead>
                <TableHead className="text-right">Collected</TableHead>
                <TableHead className="text-right">Refunds</TableHead>
                <TableHead className="text-right">Tips</TableHead>
                <TableHead className="text-right">Net Settled</TableHead>
                <TableHead className="pr-5 text-right">Share</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {summary.byTender.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                    No payments recorded for this period yet.
                  </TableCell>
                </TableRow>
              ) : (
                summary.byTender.map((t) => (
                  <TableRow key={t.tenderType}>
                    <TableCell className="pl-5 font-medium">{t.label}</TableCell>
                    <TableCell className="text-right tabular-nums">{t.txCount}</TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatINR(t.collectedMinor)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {t.refundedMinor > 0 ? `-${formatINR(t.refundedMinor)}` : '₹0'}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatINR(t.tipMinor)}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {formatINR(t.netMinor)}
                    </TableCell>
                    <TableCell className="pr-5 text-right tabular-nums text-muted-foreground">
                      {t.sharePct.toFixed(1)}%
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </Card>
    </div>
  );
}
