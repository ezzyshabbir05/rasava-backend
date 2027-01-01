'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowRight01Icon,
  ChefHatIcon,
  File01Icon,
  ReceiptDollarIcon,
} from '@hugeicons/core-free-icons';
import { Bar, BarChart } from '@/components/kino/bar-chart';
import {
  ChartGrid,
  ChartLegend,
  ChartTooltip,
  ChartXAxis,
  ChartYAxis,
} from '@/components/kino/chart';
import { DonutChart, DonutChartCentre } from '@/components/kino/donut-chart';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import { formatChannelLabel } from '@/lib/analytics-helpers';
import type { OperationsHubData } from '@/lib/hub-queries';
import { formatINR } from '@/lib/format';
import { MetricStrip, type MetricStripItem } from '@/components/analytics/metric-strip';
import { Card, CardContent } from '@/components/ui/card';

const CHANNEL_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
];

const INT_FMT: Intl.NumberFormatOptions = { maximumFractionDigits: 0 };

const QUICK_LINKS = [
  {
    title: 'Orders',
    description: 'Browse open, billed, and settled guest checks.',
    href: '/operations/orders',
    icon: ReceiptDollarIcon,
  },
  {
    title: 'Kitchen (KOTs)',
    description: 'Monitor live kitchen prep tickets across stations.',
    href: '/operations/kots',
    icon: ChefHatIcon,
  },
  {
    title: 'Invoices',
    description: 'Review tax invoices, bills of supply, and credit notes.',
    href: '/operations/invoices',
    icon: File01Icon,
  },
];

export function OperationsHubClient({
  data,
  outletName,
  showKots,
}: {
  data: OperationsHubData;
  outletName: string;
  showKots: boolean;
}) {
  const kpis = useMemo<MetricStripItem[]>(
    () => [
      {
        id: 'ops-open',
        label: 'Open orders',
        value: data.openOrdersCount,
        format: INT_FMT,
        note: 'Active checks in progress',
      },
      {
        id: 'ops-kots',
        label: 'Active KOTs',
        value: showKots ? data.activeKotsCount : 0,
        format: INT_FMT,
        note: showKots ? 'Pending, preparing & ready' : 'KDS disabled for outlet',
      },
      {
        id: 'ops-bills',
        label: "Today's bills",
        value: data.todayBillsCount,
        format: INT_FMT,
        sparkline: data.hourlyOrders.map((h) => h.orders),
        sparklineColor: 'var(--chart-1)',
        note: 'Issued since IST midnight',
      },
      {
        id: 'ops-unpaid',
        label: 'Unpaid / partial',
        value: data.unpaidInvoicesCount,
        format: INT_FMT,
        note: `${formatINR(data.unpaidDueMinor)} due to settle`,
      },
    ],
    [data, showKots],
  );

  const channelConfig = useMemo<ChartConfig>(() => {
    const cfg: ChartConfig = {};
    data.channelMix.forEach((c, idx) => {
      cfg[c.channel] = {
        label: formatChannelLabel(c.channel),
        color: CHANNEL_COLORS[idx % CHANNEL_COLORS.length],
      };
    });
    return cfg;
  }, [data.channelMix]);

  const channelData = useMemo<ChartDatum[]>(
    () => data.channelMix.map((c) => ({ channel: c.channel, orders: c.orders })),
    [data.channelMix],
  );

  const hourlyConfig = useMemo<ChartConfig>(
    () => ({ orders: { label: 'Orders', color: 'var(--chart-1)' } }),
    [],
  );

  const hourlyData = useMemo<ChartDatum[]>(
    () => data.hourlyOrders.map((h) => ({ hour: h.label, orders: h.orders })),
    [data.hourlyOrders],
  );

  const links = showKots ? QUICK_LINKS : QUICK_LINKS.filter((l) => l.href !== '/operations/kots');

  return (
    <div className="space-y-4">
      <Card className="gap-0 overflow-hidden py-0">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold tracking-tight">Live operations overview</h2>
          <p className="text-xs text-muted-foreground">
            Real-time checks, kitchen load, and channel activity for {outletName}.
          </p>
        </div>

        <MetricStrip items={kpis} columns={4} size="lg" />

        <CardContent className="grid gap-6 px-5 py-5 lg:grid-cols-2">
          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Orders by hour (today)</h3>
            <p className="mb-3 text-xs text-muted-foreground">
              Order volume trend across service hours (IST).
            </p>
            <BarChart
              data={hourlyData}
              index="hour"
              config={hourlyConfig}
              label="Hourly orders today"
              locale="en-IN"
              ordered
              className="h-60"
              empty="No orders placed today yet."
            >
              <ChartGrid />
              <ChartYAxis />
              <ChartXAxis />
              <Bar dataKey="orders" />
              <ChartTooltip />
            </BarChart>
          </div>

          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Channel mix (7 days)</h3>
            <p className="mb-3 text-xs text-muted-foreground">
              Share of non-cancelled orders across channels.
            </p>
            <DonutChart
              data={channelData}
              index="channel"
              dataKey="orders"
              config={channelConfig}
              label="Orders by channel in last 7 days"
              valueLabel="Orders"
              innerRadius={0.68}
              locale="en-IN"
              className="h-64"
              empty="No recent orders recorded yet."
            >
              <ChartLegend position="bottom" />
              <DonutChartCentre />
              <ChartTooltip />
            </DonutChart>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-3">
        {links.map((item) => (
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
