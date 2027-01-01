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
import {
  Bar as ComposedBar,
  ComposedChart,
  type ComposedChartConfig,
  Line as ComposedLine,
} from '@/components/kino/composed-chart';
import {
  Heatmap,
  HeatmapChart,
  HeatmapLegend,
} from '@/components/kino/heatmap-chart';
import {
  SegmentedControl,
  SegmentedControlItem,
} from '@/components/kino/segmented-control';
import { TreemapChart, TreemapPath } from '@/components/kino/treemap-chart';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import {
  buildCategoryTreemapNodes,
  buildMonthlyRevenueSummary,
  buildPeakHoursMatrix,
  buildRevenueCsv,
  buildSparklineValues,
  computePercentDelta,
  formatCompactINR,
  formatSignedINR,
  rangeMonthCount,
  type CategoryRevenueRow,
  type MonthlyChannelRow,
  type PeakHourRow,
  type ReportsRangeKey,
  type TopDishRow,
} from '@/lib/analytics-helpers';
import { formatINR } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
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

type ChartMode = 'channel' | 'composed';

// Signature Blue-Ramp ordered Royal -> Azure -> Sky -> Indigo -> Cool Slate
const CHANNEL_PALETTE = [
  'var(--chart-2)',
  'var(--chart-1)',
  'var(--chart-3)',
  'var(--chart-5)',
  'var(--chart-4)',
];

const TREEMAP_PALETTE = [
  'var(--chart-4)',
  'var(--chart-2)',
  'var(--chart-1)',
  'var(--chart-3)',
  'var(--chart-5)',
  'var(--chart-2)',
  'var(--chart-1)',
  'var(--chart-3)',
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

export function RevenueReportClient({
  monthlyChannels,
  peakHours = [],
  topDishes = [],
  categoryRevenue = [],
  generatedAtIso,
  outletName,
}: {
  monthlyChannels: MonthlyChannelRow[];
  peakHours?: PeakHourRow[];
  topDishes?: TopDishRow[];
  categoryRevenue?: CategoryRevenueRow[];
  generatedAtIso: string;
  outletName?: string;
}) {
  const [range, setRange] = useState<ReportsRangeKey>('12m');
  const [chartMode, setChartMode] = useState<ChartMode>('channel');
  const now = useMemo(() => new Date(generatedAtIso), [generatedAtIso]);
  const monthCount = rangeMonthCount(range);

  const summary = useMemo(
    () => buildMonthlyRevenueSummary(monthlyChannels, monthCount, now),
    [monthlyChannels, monthCount, now],
  );

  const channelChartConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    summary.channels.seriesKeys.forEach((key, idx) => {
      cfg[key] = {
        label: summary.channels.labels[key] ?? key,
        color: CHANNEL_PALETTE[idx % CHANNEL_PALETTE.length],
      };
    });
    return cfg;
  }, [summary.channels]);

  const channelChartData = useMemo<ChartDatum[]>(
    () =>
      summary.months.map((m) => {
        const row: ChartDatum = {
          month: m.month,
          label: m.label,
          fullLabel: m.isCurrent ? `${m.fullLabel} (so far)` : m.fullLabel,
        };
        for (const k of summary.channels.seriesKeys) {
          row[k] = Math.max(0, (m.channels[k] ?? 0) / 100);
        }
        return row;
      }),
    [summary.months, summary.channels.seriesKeys],
  );

  const composedConfig = useMemo<ComposedChartConfig>(
    () => ({
      revenue: { label: 'Net revenue', color: 'var(--chart-1)', mark: 'bar' },
      bills: { label: 'Bills issued', color: 'var(--chart-4)', axis: 'bills', mark: 'line' },
    }),
    [],
  );

  const composedData = useMemo<ChartDatum[]>(
    () =>
      summary.months.map((m) => ({
        month: m.month,
        label: m.label,
        fullLabel: m.isCurrent ? `${m.fullLabel} (so far)` : m.fullLabel,
        revenue: Math.max(0, m.netRevenueMinor / 100),
        bills: m.billCount,
      })),
    [summary.months],
  );

  const kpis = useMemo<MetricStripItem[]>(() => {
    const months = summary.months;
    const latest = months[months.length - 1];
    const first = months[0];
    const t = summary.totals;
    const avgBillMinor = t.billCount > 0 ? Math.round(t.netRevenueMinor / t.billCount) : 0;
    const grossBasis = t.netRevenueMinor + t.discountMinor + t.refundMinor;
    const effTaxPct =
      t.netRevenueMinor - t.taxMinor > 0
        ? (t.taxMinor / (t.netRevenueMinor - t.taxMinor)) * 100
        : 0;
    const leakageMinor = t.discountMinor + t.refundMinor;
    const leakagePct = grossBasis > 0 ? (leakageMinor / grossBasis) * 100 : 0;
    const deltaFirstToLast =
      first && latest && months.length > 1
        ? computePercentDelta(latest.netRevenueMinor, first.netRevenueMinor)
        : null;

    return [
      {
        id: 'total-revenue',
        label: `Revenue (${range.toUpperCase()})`,
        value: t.netRevenueMinor / 100,
        format: INR_WHOLE,
        deltaPct: deltaFirstToLast,
        sparkline: buildSparklineValues(months.map((m) => m.netRevenueMinor / 100)),
        sparklineColor: 'var(--chart-1)',
        note: `${t.billCount} bill${t.billCount === 1 ? '' : 's'} across ${monthCount} months`,
      },
      {
        id: 'avg-bill',
        label: 'Avg bill value',
        value: avgBillMinor / 100,
        format: INR_WHOLE,
        sparkline: buildSparklineValues(
          months.map((m) => (m.billCount > 0 ? m.netRevenueMinor / m.billCount / 100 : 0)),
        ),
        sparklineColor: 'var(--chart-2)',
        note:
          latest && latest.netRevenueMinor > 0
            ? `Latest month ${formatINR(latest.netRevenueMinor)}`
            : 'No bills in current month yet',
      },
      {
        id: 'tax-collected',
        label: 'GST collected',
        value: t.taxMinor / 100,
        format: INR_WHOLE,
        sparkline: buildSparklineValues(months.map((m) => m.taxMinor / 100)),
        sparklineColor: 'var(--chart-3)',
        note: `${effTaxPct.toFixed(1)}% effective tax rate`,
      },
      {
        id: 'discounts-cn',
        label: 'Discounts & refunds',
        value: leakageMinor / 100,
        format: INR_WHOLE,
        sparkline: buildSparklineValues(months.map((m) => (m.discountMinor + m.refundMinor) / 100)),
        sparklineColor: 'var(--chart-negative)',
        note: `${leakagePct.toFixed(1)}% of gross · CN ${formatINR(t.refundMinor)}`,
      },
    ];
  }, [summary, range, monthCount]);

  // Peak hours heatmap (last 90d IST)
  const peakMatrix = useMemo(() => buildPeakHoursMatrix(peakHours, 9, 23), [peakHours]);
  const heatmapData = useMemo<ChartDatum[]>(
    () =>
      peakMatrix.cells.map((c) => ({
        weekday: c.weekday,
        hour: c.hour,
        revenue: c.revenueRupees,
      })),
    [peakMatrix.cells],
  );
  const heatmapConfig = useMemo<ChartConfig>(
    () => ({
      revenue: { label: 'Revenue', color: 'var(--chart-2)' },
    }),
    [],
  );

  // Category treemap
  const treemapNodes = useMemo(
    () => buildCategoryTreemapNodes(categoryRevenue, 8),
    [categoryRevenue],
  );
  const treemapData = useMemo<ChartDatum[]>(
    () => treemapNodes.map((n) => ({ category: n.category, value: n.value })),
    [treemapNodes],
  );
  const treemapConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    treemapNodes.forEach((n, idx) => {
      cfg[n.category] = {
        label: n.category,
        color: TREEMAP_PALETTE[idx % TREEMAP_PALETTE.length],
      };
    });
    return cfg;
  }, [treemapNodes]);

  // Top dishes BarList
  const topDishData = useMemo<ChartDatum[]>(
    () =>
      topDishes.slice(0, 8).map((d) => ({
        dish: d.itemName,
        revenue: Math.max(0, d.revenueMinor / 100),
      })),
    [topDishes],
  );
  const topDishConfig = useMemo<ChartConfig>(
    () => ({ revenue: { label: 'Item sales', color: 'var(--chart-1)' } }),
    [],
  );

  const tableRows = useMemo(() => [...summary.months].reverse(), [summary.months]);
  const titleLabel =
    range === '3m' ? 'Last 3 months' : range === '6m' ? 'Last 6 months' : 'Last 12 months';

  function handleExportCsv() {
    const csv = buildRevenueCsv(summary.months, summary.channels);
    const suffix = outletName ? outletName.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'outlet';
    downloadCsv(`rasava-revenue-${suffix}-${range}.csv`, csv);
  }

  return (
    <div className="space-y-4">
      <Card className="gap-0 overflow-hidden py-0">
        {/* Header Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold tracking-tight">{titleLabel}</h2>
            <p className="text-xs text-muted-foreground">{summary.dateRangeLabel}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              aria-label="Revenue report range"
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

        {/* 4-Column Divided KPI Strip with inline Sparklines */}
        <MetricStrip items={kpis} columns={4} size="lg" />

        {/* Primary Chart with Mode Switcher: Stacked Channel vs Composed Revenue + Bills */}
        <CardContent className="px-5 pt-5 pb-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold tracking-tight">
                {chartMode === 'channel' ? 'Revenue by channel' : 'Revenue & bill volume'}
              </h3>
              <p className="text-xs text-muted-foreground">
                {chartMode === 'channel'
                  ? 'Net billed sales per order channel each month. Credit notes subtract from the issuing period.'
                  : 'Net billed revenue (bars) overlaid against total bills issued (line).'}
              </p>
            </div>
            <SegmentedControl
              aria-label="Chart visualization mode"
              value={chartMode}
              onValueChange={(next) => setChartMode(next as ChartMode)}
            >
              <SegmentedControlItem value="channel">By channel</SegmentedControlItem>
              <SegmentedControlItem value="composed">Revenue + bills</SegmentedControlItem>
            </SegmentedControl>
          </div>

          {chartMode === 'channel' ? (
            <BarChart
              data={channelChartData}
              index="month"
              config={channelChartConfig}
              label={`Monthly revenue by order channel for ${titleLabel.toLowerCase()}`}
              locale="en-IN"
              format={formatTooltipRupees}
              stack="stacked"
              ordered
              categoryFormat={(val) => {
                const row = channelChartData.find((r) => r.month === val);
                return String(row?.fullLabel ?? val);
              }}
              className="h-72"
              empty="No billed revenue recorded for this range yet."
            >
              <ChartLegend />
              <ChartGrid />
              <ChartYAxis format={formatAxisRupees} />
              <ChartXAxis
                categoryFormat={(val) => {
                  const row = channelChartData.find((r) => r.month === val);
                  return String(row?.label ?? val);
                }}
              />
              {summary.channels.seriesKeys.map((key) => (
                <Bar key={key} dataKey={key} />
              ))}
              <ChartTooltip />
            </BarChart>
          ) : (
            <ComposedChart
              data={composedData}
              index="month"
              config={composedConfig}
              axes={{ bills: { format: { maximumFractionDigits: 0 } } }}
              label={`Net revenue and bill volume for ${titleLabel.toLowerCase()}`}
              locale="en-IN"
              format={formatTooltipRupees}
              categoryFormat={(val) => {
                const row = composedData.find((r) => r.month === val);
                return String(row?.fullLabel ?? val);
              }}
              ordered
              className="h-72"
              empty="No billed revenue recorded for this range yet."
            >
              <ChartLegend />
              <ChartGrid />
              <ChartYAxis format={formatAxisRupees} />
              <ChartYAxis axis="bills" side="end" />
              <ChartXAxis
                categoryFormat={(val) => {
                  const row = composedData.find((r) => r.month === val);
                  return String(row?.label ?? val);
                }}
              />
              <ComposedBar dataKey="revenue" />
              <ComposedLine dataKey="bills" dots />
              <ChartTooltip />
            </ComposedChart>
          )}
        </CardContent>

        {/* Monthly Breakdown Table */}
        <div className="border-t border-border/70">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-5">Month</TableHead>
                {summary.channels.seriesKeys.map((key) => (
                  <TableHead key={key} className="text-right">
                    {summary.channels.labels[key] ?? key}
                  </TableHead>
                ))}
                <TableHead className="text-right">Net Sales</TableHead>
                <TableHead className="text-right">Tax (GST)</TableHead>
                <TableHead className="text-right">Discounts</TableHead>
                <TableHead className="text-right">Refunds</TableHead>
                <TableHead className="text-right">Bills</TableHead>
                <TableHead className="pr-5 text-right">Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tableRows.map((m) => (
                <TableRow key={m.month}>
                  <TableCell className="pl-5 font-medium whitespace-nowrap">
                    {m.fullLabel.split(' ')[0]}
                    {m.isCurrent && (
                      <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                        so far
                      </span>
                    )}
                  </TableCell>
                  {summary.channels.seriesKeys.map((key) => (
                    <TableCell key={key} className="text-right tabular-nums text-muted-foreground">
                      {formatINR(m.channels[key] ?? 0)}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatINR(m.netRevenueMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatINR(m.taxMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {m.discountMinor > 0 ? `-${formatINR(m.discountMinor)}` : '₹0'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {m.refundMinor > 0 ? `-${formatINR(m.refundMinor)}` : '₹0'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{m.billCount}</TableCell>
                  <TableCell
                    className={
                      m.changeMinor === null || m.changeMinor === 0
                        ? 'pr-5 text-right tabular-nums text-muted-foreground'
                        : m.changeMinor > 0
                          ? 'pr-5 text-right font-medium tabular-nums text-[var(--chart-positive)]'
                          : 'pr-5 text-right font-medium tabular-nums text-[var(--chart-negative)]'
                    }
                  >
                    {m.changeMinor === null ? '—' : formatSignedINR(m.changeMinor)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter>
              <TableRow>
                <TableCell className="pl-5 font-semibold">Total ({range.toUpperCase()})</TableCell>
                {summary.channels.seriesKeys.map((key) => (
                  <TableCell key={key} className="text-right font-medium tabular-nums">
                    {formatINR(summary.totals.channels[key] ?? 0)}
                  </TableCell>
                ))}
                <TableCell className="text-right font-semibold tabular-nums">
                  {formatINR(summary.totals.netRevenueMinor)}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {formatINR(summary.totals.taxMinor)}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {summary.totals.discountMinor > 0
                    ? `-${formatINR(summary.totals.discountMinor)}`
                    : '₹0'}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {summary.totals.refundMinor > 0
                    ? `-${formatINR(summary.totals.refundMinor)}`
                    : '₹0'}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {summary.totals.billCount}
                </TableCell>
                <TableCell className="pr-5 text-right text-xs text-muted-foreground">—</TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </div>
      </Card>

      {/* Peak Hours Heatmap (last 90d IST) */}
      <Card className="gap-0 overflow-hidden py-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold tracking-tight">Peak hours heatmap</h3>
            <p className="text-xs text-muted-foreground">
              Revenue intensity by weekday and hour (IST, last 90 days).
            </p>
          </div>
          {peakMatrix.peakLabel && (
            <span className="rounded-md bg-[var(--chart-1)]/10 px-2.5 py-1 text-xs font-medium text-[var(--chart-2)] dark:text-[var(--chart-3)]">
              Peak: {peakMatrix.peakLabel}
            </span>
          )}
        </div>
        <CardContent className="px-5 py-5">
          <div className="w-full overflow-x-auto">
            <div className="min-w-[640px]">
              <HeatmapChart
                data={heatmapData}
                x="hour"
                y="weekday"
                value="revenue"
                config={heatmapConfig}
                label="Peak revenue hours by weekday and hour"
                locale="en-IN"
                format={formatTooltipRupees}
                className="min-h-60"
                empty="Hourly revenue heatmap fills in as invoices sync."
              >
                <ChartXAxis />
                <ChartYAxis />
                <Heatmap />
                <ChartTooltip />
                <HeatmapLegend />
              </HeatmapChart>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Menu Category Treemap + Top Dishes Ranked BarList */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0 gap-0 overflow-hidden py-0">
          <div className="border-b border-border/70 px-5 py-4">
            <h3 className="text-sm font-semibold tracking-tight">Revenue by category</h3>
            <p className="text-xs text-muted-foreground">
              Proportional item sales across menu categories (last 12 months).
            </p>
          </div>
          <CardContent className="px-5 py-5">
            <TreemapChart
              data={treemapData}
              index="category"
              dataKey="value"
              config={treemapConfig}
              label="Menu category revenue share"
              valueLabel="Sales"
              locale="en-IN"
              format={formatTooltipRupees}
              className="h-72"
              empty="No categorized dish sales recorded yet."
            >
              <TreemapPath />
              <ChartLegend position="bottom" />
              <ChartTooltip />
            </TreemapChart>
          </CardContent>
        </Card>

        <Card className="min-w-0 gap-0 overflow-hidden py-0">
          <div className="border-b border-border/70 px-5 py-4">
            <h3 className="text-sm font-semibold tracking-tight">Top selling dishes</h3>
            <p className="text-xs text-muted-foreground">
              Highest-grossing items excluding voided and complimentary orders.
            </p>
          </div>
          <CardContent className="px-5 py-5">
            <BarList
              data={topDishData}
              index="dish"
              config={topDishConfig}
              label="Top selling dishes by revenue"
              locale="en-IN"
              empty="No dish sales recorded yet."
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
