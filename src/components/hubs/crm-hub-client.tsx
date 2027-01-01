'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { HugeiconsIcon } from '@hugeicons/react';
import {
  ArrowRight01Icon,
  UserGroupIcon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import { BarList } from '@/components/kino/bar-list';
import { ChartLegend, ChartTooltip } from '@/components/kino/chart';
import { DonutChart, DonutChartCentre } from '@/components/kino/donut-chart';
import { Progress } from '@/components/kino/progress';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import type { CrmHubData } from '@/lib/hub-queries';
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

const QUICK_LINKS = [
  { title: 'Guest Directory', description: 'Browse synced customer profiles & phones.', href: '/crm/guests', icon: UserGroupIcon },
  { title: 'Khata Balances', description: 'Manage credit limits & outstanding dues.', href: '/crm/khata', icon: Wallet01Icon },
];

export function CrmHubClient({
  data,
  outletName,
}: {
  data: CrmHubData;
  outletName: string;
}) {
  const utilizationPct =
    data.totalCreditLimitMinor > 0
      ? Math.min(100, Math.round((data.totalReceivableMinor / data.totalCreditLimitMinor) * 100))
      : 0;

  const kpis = useMemo<MetricStripItem[]>(
    () => [
      { id: 'c-total', label: 'Total guests', value: data.totalGuests, format: INT_FMT, note: 'Synced guest profiles' },
      { id: 'c-credit', label: 'Khata enabled', value: data.creditEnabledCount, format: INT_FMT, note: 'House credit accounts' },
      { id: 'c-due', label: 'Total receivable', value: data.totalReceivableMinor / 100, format: INR_WHOLE, note: `${utilizationPct}% of total credit limit` },
      { id: 'c-blocked', label: 'Blocked accounts', value: data.blockedCount, format: INT_FMT, note: 'Credit restricted' },
    ],
    [data, utilizationPct],
  );

  const debtorData = useMemo<ChartDatum[]>(
    () =>
      data.topDebtors.map((d) => ({
        guest: d.name,
        balance: d.balanceMinor / 100,
      })),
    [data.topDebtors],
  );
  const debtorConfig = useMemo<ChartConfig>(
    () => ({ balance: { label: 'Due balance', color: 'var(--chart-2)' } }),
    [],
  );

  const creditDonutData = useMemo<ChartDatum[]>(() => {
    const used = Math.max(0, data.totalReceivableMinor / 100);
    const available = Math.max(0, (data.totalCreditLimitMinor - data.totalReceivableMinor) / 100);
    return used === 0 && available === 0
      ? []
      : [
          { status: 'used', amount: used },
          { status: 'available', amount: available },
        ];
  }, [data.totalReceivableMinor, data.totalCreditLimitMinor]);

  const creditDonutConfig = useMemo<ChartConfig>(
    () => ({
      used: { label: 'Used credit', color: 'var(--chart-2)' },
      available: { label: 'Available limit', color: 'var(--chart-5)' },
    }),
    [],
  );

  return (
    <div className="space-y-4">
      <Card className="gap-0 overflow-hidden py-0">
        <div className="px-5 py-4">
          <h2 className="text-sm font-semibold tracking-tight">Guests &amp; Khata overview</h2>
          <p className="text-xs text-muted-foreground">
            Customer base, outstanding receivables, and credit utilization for {outletName}.
          </p>
        </div>

        <MetricStrip items={kpis} columns={4} size="lg" />

        <CardContent className="grid gap-6 px-5 py-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <div>
              <h3 className="mb-1 text-xs font-semibold tracking-tight">Credit limit utilization</h3>
              <p className="mb-3 text-xs text-muted-foreground">
                {formatINR(data.totalReceivableMinor)} used of {formatINR(data.totalCreditLimitMinor)} total approved limit.
              </p>
              <Progress value={utilizationPct} aria-label="Credit limit utilization" />
            </div>
            <DonutChart
              data={creditDonutData}
              index="status"
              dataKey="amount"
              config={creditDonutConfig}
              label="Credit limit utilization"
              valueLabel="Amount"
              innerRadius={0.68}
              locale="en-IN"
              format={(v) => formatINR(Math.round(v * 100))}
              className="h-64"
              empty="Enable Khata credit limits to visualize utilization."
            >
              <ChartLegend position="bottom" />
              <DonutChartCentre />
              <ChartTooltip />
            </DonutChart>
          </div>

          <div className="min-w-0">
            <h3 className="mb-1 text-xs font-semibold tracking-tight">Top outstanding Khata balances</h3>
            <p className="mb-3 text-xs text-muted-foreground">
              Accounts with the highest receivable balances.
            </p>
            <BarList
              data={debtorData}
              index="guest"
              config={debtorConfig}
              label="Top Khata balances"
              locale="en-IN"
              empty="No outstanding Khata dues right now."
            />
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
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
