'use client';

import { useMemo, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Download01Icon } from '@hugeicons/core-free-icons';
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
  addCalendarMonths,
  buildZReportsCsv,
  formatCompactINR,
  formatDayShort,
  formatSignedINR,
  rangeMonthCount,
  toIstMonthKey,
  type ReportsRangeKey,
  type ZReportRow,
} from '@/lib/analytics-helpers';
import { formatINR, formatISTDate } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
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

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ZReportsClient({
  zReports,
  generatedAtIso,
  outletName,
}: {
  zReports: ZReportRow[];
  generatedAtIso: string;
  outletName?: string;
}) {
  const [range, setRange] = useState<ReportsRangeKey>('3m');
  const now = useMemo(() => new Date(generatedAtIso), [generatedAtIso]);
  const monthCount = rangeMonthCount(range);

  const filtered = useMemo(() => {
    const currentYm = toIstMonthKey(now);
    const startYm = addCalendarMonths(currentYm, -(monthCount - 1));
    const startDate = `${startYm}-01`;
    return zReports.filter((z) => z.businessDate >= startDate);
  }, [zReports, monthCount, now]);

  const totals = useMemo(() => {
    let salesMinor = 0;
    let varianceMinor = 0;
    let varianceDays = 0;
    let billCount = 0;
    for (const z of filtered) {
      salesMinor += z.grandTotalSumMinor;
      varianceMinor += z.varianceMinor;
      if (z.varianceMinor !== 0) varianceDays += 1;
      billCount += z.billCount;
    }
    return { salesMinor, varianceMinor, varianceDays, billCount };
  }, [filtered]);

  const kpis = useMemo<MetricStripItem[]>(
    () => [
      {
        id: 'z-days',
        label: 'Days closed',
        value: filtered.length,
        format: INT_FMT,
        note: `${totals.billCount} total bills closed`,
      },
      {
        id: 'z-sales',
        label: 'Total Z sales',
        value: totals.salesMinor / 100,
        format: INR_WHOLE,
        note:
          filtered.length > 0
            ? `Avg ${formatINR(Math.round(totals.salesMinor / filtered.length))} / day`
            : 'No closed days in range',
      },
      {
        id: 'z-variance',
        label: 'Net cash variance',
        value: totals.varianceMinor / 100,
        format: INR_WHOLE,
        prefix: totals.varianceMinor > 0 ? '+' : undefined,
        note:
          totals.varianceMinor === 0
            ? 'Cash drawers balanced'
            : `${totals.varianceMinor > 0 ? 'Overage' : 'Shortage'} across closures`,
      },
      {
        id: 'z-var-days',
        label: 'Days with variance',
        value: totals.varianceDays,
        format: INT_FMT,
        note:
          filtered.length > 0
            ? `${Math.round((totals.varianceDays / filtered.length) * 100)}% of closed days`
            : 'No closures yet',
      },
    ],
    [filtered.length, totals],
  );

  // Oldest -> newest for chart, capped to latest 31 closed days for clean readability
  const chartData = useMemo<ChartDatum[]>(() => {
    return [...filtered]
      .slice(0, 31)
      .reverse()
      .map((z) => ({
        date: z.businessDate,
        label: formatDayShort(z.businessDate),
        sales: z.grandTotalSumMinor / 100,
        variance: z.varianceMinor / 100,
      }));
  }, [filtered]);

  const salesConfig = useMemo<ChartConfig>(
    () => ({
      sales: { label: 'Closed day sales', color: 'var(--chart-1)' },
    }),
    [],
  );

  const varianceConfig = useMemo<ChartConfig>(
    () => ({
      variance: { label: 'Cash variance', color: 'var(--chart-warning)' },
    }),
    [],
  );

  function handleExportCsv() {
    const csv = buildZReportsCsv(filtered);
    const suffix = outletName ? outletName.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'outlet';
    downloadCsv(`rasava-z-reports-${suffix}-${range}.csv`, csv);
  }

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight">Day-end (Z) reports</h2>
          <p className="text-xs text-muted-foreground">
            Closed fiscal days, expected vs counted cash, and drawer variance.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="Z-report date range"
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
          <h3 className="mb-1 text-xs font-semibold tracking-tight">Daily closed sales</h3>
          <p className="mb-3 text-xs text-muted-foreground">Latest 31 closed business days.</p>
          <BarChart
            data={chartData}
            index="date"
            config={salesConfig}
            label="Daily Z-report sales totals"
            locale="en-IN"
            format={formatTooltipRupees}
            ordered
            categoryFormat={(val) => formatISTDate(String(val))}
            className="h-56"
            empty="No closed Z-reports in this range."
          >
            <ChartLegend />
            <ChartGrid />
            <ChartYAxis format={formatAxisRupees} />
            <ChartXAxis
              categoryFormat={(val) => {
                const row = chartData.find((r) => r.date === val);
                return String(row?.label ?? val);
              }}
            />
            <Bar dataKey="sales" />
            <ChartTooltip />
          </BarChart>
        </div>

        <div className="min-w-0">
          <h3 className="mb-1 text-xs font-semibold tracking-tight">Cash drawer variance</h3>
          <p className="mb-3 text-xs text-muted-foreground">
            Positive = overage, negative = shortage against expected cash.
          </p>
          <BarChart
            data={chartData}
            index="date"
            config={varianceConfig}
            label="Daily cash drawer variance"
            locale="en-IN"
            format={formatTooltipRupees}
            ordered
            categoryFormat={(val) => formatISTDate(String(val))}
            className="h-56"
            empty="No variance entries in this range."
          >
            <ChartLegend />
            <ChartGrid />
            <ChartYAxis format={formatAxisRupees} />
            <ChartXAxis
              categoryFormat={(val) => {
                const row = chartData.find((r) => r.date === val);
                return String(row?.label ?? val);
              }}
            />
            <Bar dataKey="variance" negativeColor="var(--chart-negative)" />
            <ChartTooltip />
          </BarChart>
        </div>
      </CardContent>

      <div className="border-t border-border/70">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Business Date</TableHead>
              <TableHead className="text-right">Bills</TableHead>
              <TableHead className="text-right">Sales</TableHead>
              <TableHead className="text-right">Tax</TableHead>
              <TableHead className="text-right">Expected Cash</TableHead>
              <TableHead className="text-right">Counted Cash</TableHead>
              <TableHead className="text-right">Variance</TableHead>
              <TableHead className="pr-5">Closed By</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
                  No Z-reports closed yet for this period.
                </TableCell>
              </TableRow>
            ) : (
              filtered.map((z) => (
                <TableRow key={z.id}>
                  <TableCell className="pl-5 font-medium whitespace-nowrap">
                    {formatISTDate(z.businessDate)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{z.billCount}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {formatINR(z.grandTotalSumMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatINR(z.taxTotalMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatINR(z.expectedCashMinor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {formatINR(z.countedCashMinor)}
                  </TableCell>
                  <TableCell className="text-right">
                    {z.varianceMinor === 0 ? (
                      <Badge variant="success" className="tabular-nums">
                        Balanced
                      </Badge>
                    ) : (
                      <Badge
                        variant={z.varianceMinor < 0 ? 'destructive' : 'warning'}
                        className="tabular-nums"
                      >
                        {formatSignedINR(z.varianceMinor)}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="pr-5 text-muted-foreground">
                    {z.closedByName || '—'}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </Card>
  );
}
