'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  Alert02Icon,
  ArrowRight01Icon,
  ClipboardIcon,
  Delete02Icon,
  DeliveryTruck01Icon,
  FactoryIcon,
  PackageIcon,
} from '@hugeicons/core-free-icons';
import { Bar, BarChart } from '@/components/kino/bar-chart';
import { BarList } from '@/components/kino/bar-list';
import {
  ChartGrid,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from '@/components/kino/chart';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import { formatCompactINR, formatDayShort } from '@/lib/analytics-helpers';
import type { InventoryHubData } from '@/lib/hub-queries';
import { formatINR } from '@/lib/format';
import { MetricStrip, type MetricStripItem } from '@/components/analytics/metric-strip';
import { Card, CardContent } from '@/components/ui/card';

const INT_FMT: Intl.NumberFormatOptions = { maximumFractionDigits: 0 };
const INR_WHOLE: Intl.NumberFormatOptions = {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
};

const formatAxisRupees = (val: number) => formatCompactINR(val * 100);
const formatTooltipRupees = (val: number) => formatINR(Math.round(val * 100));

const QUICK_LINKS = [
  { title: 'Raw Materials', description: 'Stock master, units & quick adjustments.', href: '/inventory/raw-materials', icon: PackageIcon },
  { title: 'Recipes & BOM', description: 'Dish recipes & sub-recipe production.', href: '/inventory/recipes', icon: FactoryIcon },
  { title: 'Purchase Orders', description: 'Approve & track supplier POs.', href: '/inventory/purchase-orders', icon: DeliveryTruck01Icon },
  { title: 'Wastage Entry', description: 'Spoilage, expiry & staff meal logs.', href: '/inventory/wastage', icon: Delete02Icon },
  { title: 'Stock Audit', description: 'Physical counts & variance ledger.', href: '/inventory/stock-audit', icon: ClipboardIcon },
  { title: 'Low Stock Alerts', description: 'Items below reorder threshold.', href: '/inventory/low-stock', icon: Alert02Icon },
];

export function InventoryHubClient({
  data,
  outletName,
}: {
  data: InventoryHubData;
  outletName: string;
}) {
  const kpis = useMemo<MetricStripItem[]>(
    () => [
      { id: 'inv-items', label: 'Active materials', value: data.activeItemsCount, format: INT_FMT, note: data.inventoryTracked ? 'Tracked in stock ledger' : 'Tracking disabled' },
      { id: 'inv-low', label: 'Low stock alerts', value: data.lowStockCount, format: INT_FMT, note: 'At or below reorder level' },
      { id: 'inv-pos', label: 'Open POs', value: data.openPosCount, format: INT_FMT, note: 'Draft, approved, or sent' },
      {
        id: 'inv-waste',
        label: 'Wastage (30 days)',
        value: data.wastage30dMinor / 100,
        format: INR_WHOLE,
        sparkline: data.dailyWastage.map((d) => d.costMinor / 100),
        sparklineColor: 'var(--chart-negative)',
        note: 'Spoilage & shrinkage cost',
      },
    ],
    [data],
  );

  const stockListData = useMemo<ChartDatum[]>(
    () => data.stockByCategory.map((c) => ({ category: c.category, value: c.valueMinor / 100 })),
    [data.stockByCategory],
  );
  const stockListConfig = useMemo<ChartConfig>(
    () => ({ value: { label: 'Stock value', color: 'var(--chart-2)' } }),
    [],
  );

  const wasteData = useMemo<ChartDatum[]>(
    () =>
      data.dailyWastage.map((w) => ({
        day: w.day,
        label: formatDayShort(w.day),
        cost: w.costMinor / 100,
      })),
    [data.dailyWastage],
  );
  const wasteConfig = useMemo<ChartConfig>(
    () => ({ cost: { label: 'Wastage cost', color: 'var(--chart-negative)' } }),
    [],
  );

  return (
    <div className="space-y-4">
      <Card className="gap-0 overflow-hidden py-0">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold tracking-tight">Inventory &amp; supply chain overview</h2>
          <p className="text-xs text-muted-foreground">
            Valuation by category, reorder alerts, and 14-day wastage trend for {outletName}.
          </p>
        </div>

        <MetricStrip items={kpis} columns={4} size="lg" />

        <CardContent className="grid gap-6 px-5 py-5 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Stock value by category</h3>
            <p className="mb-3 text-xs text-muted-foreground">Weighted average cost valuation of active materials.</p>
            <BarList
              data={stockListData}
              index="category"
              config={stockListConfig}
              label="Inventory stock value by category"
              locale="en-IN"
              empty="No valued stock balances recorded yet."
            />
          </div>

          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Daily wastage cost (14 days)</h3>
            <p className="mb-3 text-xs text-muted-foreground">Logged spoilage, damage, and expired items.</p>
            <BarChart
              data={wasteData}
              index="day"
              config={wasteConfig}
              label="Daily wastage cost over last 14 days"
              locale="en-IN"
              format={formatTooltipRupees}
              ordered
              categoryFormat={(val) => formatDayShort(String(val))}
              className="h-60"
              empty="No wastage recorded in the last 14 days."
            >
              <ChartGrid />
              <ChartYAxis format={formatAxisRupees} />
              <ChartXAxis
                categoryFormat={(val) => {
                  const row = wasteData.find((r) => r.day === val);
                  return String(row?.label ?? val);
                }}
              />
              <Bar dataKey="cost" />
              <ChartTooltip />
            </BarChart>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {QUICK_LINKS.map((item) => (
          <Link key={item.href} href={item.href} className="group block">
            <Card className="h-full gap-2 px-5 py-4 transition-colors hover:border-[var(--chart-1)]/50 hover:bg-muted/30">
              <div className="flex items-center justify-between gap-2">
                <span className="flex size-8 items-center justify-center rounded-md bg-[var(--chart-1)]/10 text-[var(--chart-2)] dark:text-[var(--chart-3)]">
                  <HugeiconsIcon icon={item.icon} className="size-4" />
                </span>
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                />
              </div>
              <div className="text-sm font-semibold">{item.title}</div>
              <p className="text-xs text-muted-foreground">{item.description}</p>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
