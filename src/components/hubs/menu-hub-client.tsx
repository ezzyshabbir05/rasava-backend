'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowRight01Icon,
  File01Icon,
  GridViewIcon,
  Link01Icon,
  Restaurant01Icon,
  SlidersHorizontalIcon,
  Tag01Icon,
} from '@hugeicons/core-free-icons';
import { ChartLegend, ChartTooltip } from '@/components/kino/chart';
import { DonutChart, DonutChartCentre } from '@/components/kino/donut-chart';
import { TreemapChart, TreemapPath } from '@/components/kino/treemap-chart';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import type { MenuHubData } from '@/lib/hub-queries';
import { MetricStrip, type MetricStripItem } from '@/components/analytics/metric-strip';
import { Card, CardContent } from '@/components/ui/card';

const TREEMAP_PALETTE = [
  'var(--chart-4)',
  'var(--chart-2)',
  'var(--chart-1)',
  'var(--chart-3)',
  'var(--chart-5)',
];

const DIET_COLOR_MAP: Record<string, string> = {
  VEG: 'var(--chart-positive)',
  NON_VEG: 'var(--chart-negative)',
  EGG: 'var(--chart-warning)',
  VEGAN: 'var(--chart-3)',
};

const INT_FMT: Intl.NumberFormatOptions = { maximumFractionDigits: 0 };

const QUICK_LINKS = [
  { title: 'Base Menu', description: 'Dishes, pricing, GST slabs & routing.', href: '/menu/dishes', icon: Restaurant01Icon },
  { title: 'Categories', description: 'Organize sections & display ordering.', href: '/menu/categories', icon: Tag01Icon },
  { title: 'Add-on Groups', description: 'Reusable modifiers & toppings.', href: '/menu/addons', icon: GridViewIcon },
  { title: 'Availability', description: 'Toggle items & timed schedules.', href: '/menu/availability', icon: SlidersHorizontalIcon },
  { title: 'Special Notes', description: 'Preset kitchen instructions.', href: '/menu/notes', icon: File01Icon },
  { title: 'Channels', description: 'Dine-in & delivery price overrides.', href: '/menu/channels', icon: Link01Icon },
];

export function MenuHubClient({
  data,
  outletName,
}: {
  data: MenuHubData;
  outletName: string;
}) {
  const kpis = useMemo<MetricStripItem[]>(
    () => [
      { id: 'm-dishes', label: 'Total dishes', value: data.totalDishes, format: INT_FMT, note: 'Catalog items configured' },
      { id: 'm-cats', label: 'Active categories', value: data.activeCategories, format: INT_FMT, note: 'Live menu sections' },
      { id: 'm-addons', label: 'Add-on groups', value: data.addonGroupsCount, format: INT_FMT, note: 'Modifier sets available' },
      { id: 'm-oos', label: 'Unavailable now', value: data.outOfStockCount, format: INT_FMT, note: 'Turned off or out of stock' },
    ],
    [data],
  );

  const treemapData = useMemo<ChartDatum[]>(
    () => data.categories.map((c) => ({ category: c.category, dishes: c.dishes })),
    [data.categories],
  );
  const treemapConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    data.categories.forEach((c, idx) => {
      cfg[c.category] = {
        label: c.category,
        color: TREEMAP_PALETTE[idx % TREEMAP_PALETTE.length],
      };
    });
    return cfg;
  }, [data.categories]);

  const dietData = useMemo<ChartDatum[]>(
    () => data.dietaryMix.map((d) => ({ dietary: d.dietary, count: d.count })),
    [data.dietaryMix],
  );
  const dietConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    data.dietaryMix.forEach((d, idx) => {
      cfg[d.dietary] = {
        label: d.dietary.replaceAll('_', ' '),
        color: DIET_COLOR_MAP[d.dietary] ?? TREEMAP_PALETTE[idx % TREEMAP_PALETTE.length],
      };
    });
    return cfg;
  }, [data.dietaryMix]);

  return (
    <div className="space-y-4">
      <Card className="gap-0 overflow-hidden py-0">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold tracking-tight">Menu catalog overview</h2>
          <p className="text-xs text-muted-foreground">
            Catalog distribution, dietary mix, and quick management for {outletName}.
          </p>
        </div>

        <MetricStrip items={kpis} columns={4} size="lg" />

        <CardContent className="grid gap-6 px-5 py-5 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Dishes by category</h3>
            <p className="mb-3 text-xs text-muted-foreground">Proportional view of menu depth per section.</p>
            <TreemapChart
              data={treemapData}
              index="category"
              dataKey="dishes"
              config={treemapConfig}
              label="Menu dish count by category"
              valueLabel="Dishes"
              locale="en-IN"
              className="h-64"
              empty="Add categories and dishes to populate this map."
            >
              <TreemapPath />
              <ChartLegend position="bottom" />
              <ChartTooltip />
            </TreemapChart>
          </div>

          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Dietary mix</h3>
            <p className="mb-3 text-xs text-muted-foreground">Breakdown across Veg, Non-Veg, Egg &amp; Vegan.</p>
            <DonutChart
              data={dietData}
              index="dietary"
              dataKey="count"
              config={dietConfig}
              label="Menu items by dietary classification"
              valueLabel="Items"
              innerRadius={0.68}
              locale="en-IN"
              className="h-64"
              empty="No dishes configured yet."
            >
              <ChartLegend position="bottom" />
              <DonutChartCentre />
              <ChartTooltip />
            </DonutChart>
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
