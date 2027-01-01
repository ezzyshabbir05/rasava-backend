'use client';

import { useMemo } from 'react';
import { AnimatedNumber } from '@/components/kino/animated-number';
import { Sparkline } from '@/components/kino/sparkline';
import { ChangeBadge, type ChangeDirection, type ChangeTone } from '@/lib/change-badge';
import type { ChartConfig, ChartDatum } from '@/lib/chart-math';
import { cn } from '@/lib/utils';

export interface MetricStripItem {
  id: string;
  label: string;
  value: number;
  format: Intl.NumberFormatOptions;
  /** Optional prefix such as "+" for signed movement cards */
  prefix?: string;
  /** Optional colored square swatch matching a chart series */
  swatchColor?: string;
  /** Optional percentage delta badge */
  deltaPct?: number | null;
  /** Override whether an upward delta is positive or negative news (e.g. refunds/discounts) */
  invertTrendTone?: boolean;
  /** Optional inline sparkline values rendered inside the KPI card */
  sparkline?: number[];
  /** Optional sparkline stroke/fill color (CSS variable) */
  sparklineColor?: string;
  /** Subtitle line below the value */
  note: string;
}

const PCT_FORMAT: Intl.NumberFormatOptions = {
  maximumFractionDigits: 0,
};

function resolveTrend(
  deltaPct: number | null | undefined,
  invert?: boolean,
): { direction: ChangeDirection; tone: ChangeTone; size: number | null; words: string } | null {
  if (deltaPct === undefined) return null;
  if (deltaPct === null) {
    return { direction: 'none', tone: 'neutral', size: null, words: 'No prior' };
  }
  if (deltaPct === 0) {
    return { direction: 'flat', tone: 'neutral', size: 0, words: 'Flat' };
  }
  const up = deltaPct > 0;
  const good = invert ? !up : up;
  return {
    direction: up ? 'up' : 'down',
    tone: good ? 'positive' : 'negative',
    size: Math.abs(deltaPct),
    words: up ? 'Up' : 'Down',
  };
}

function MiniSparkline({
  id,
  label,
  values,
  color,
}: {
  id: string;
  label: string;
  values: number[];
  color: string;
}) {
  const data = useMemo<ChartDatum[]>(
    () => values.map((v, i) => ({ idx: String(i), val: v })),
    [values],
  );
  const config = useMemo<ChartConfig>(
    () => ({ val: { label, color } }),
    [label, color],
  );
  if (values.length < 2) return null;
  return (
    <div className="w-16 shrink-0 xl:w-20">
      <Sparkline
        data={data}
        index="idx"
        config={config}
        label={`${label} trend`}
        variant="area"
        endDot
        ordered
        locale="en-IN"
        className="h-8 w-full"
        aria-describedby={`${id}-spark`}
      />
    </div>
  );
}

export function MetricStrip({
  items,
  columns = 4,
  size = 'lg',
  className,
}: {
  items: MetricStripItem[];
  columns?: 4 | 5;
  size?: 'lg' | 'md';
  className?: string;
}) {
  const gridCols =
    columns === 5
      ? 'sm:grid-cols-2 lg:grid-cols-5'
      : 'sm:grid-cols-2 lg:grid-cols-4';

  return (
    <div
      className={cn(
        'grid grid-cols-1 divide-y divide-border/70 border-y border-border/70 sm:divide-y-0',
        gridCols,
        className,
      )}
    >
      {items.map((item, idx) => {
        const trend = resolveTrend(item.deltaPct, item.invertTrendTone);
        const hasSpark = item.sparkline && item.sparkline.some((v) => v > 0);
        return (
          <div
            key={item.id}
            className={cn(
              'flex min-w-0 flex-col justify-between gap-1.5 overflow-hidden px-5 py-4',
              idx > 0 && 'lg:border-l lg:border-border/70',
              idx % 2 === 1 && 'sm:border-l sm:border-border/70 lg:border-l',
              idx >= 2 && 'sm:border-t sm:border-border/70 lg:border-t-0',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                {item.swatchColor && (
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-[2px]"
                    style={{ backgroundColor: item.swatchColor }}
                  />
                )}
                <span className="truncate">{item.label}</span>
              </div>
              {trend && (
                <ChangeBadge
                  direction={trend.direction}
                  tone={trend.tone}
                  words={trend.words}
                  size={trend.size}
                  renderSize={(s) => (
                    <span className="inline-flex items-center tabular-nums">
                      <AnimatedNumber value={s} locale="en-IN" format={PCT_FORMAT} />%
                    </span>
                  )}
                  none="—"
                />
              )}
            </div>

            <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-2 gap-y-1">
              <div
                className={cn(
                  'flex min-w-0 items-baseline gap-0.5 font-semibold tracking-tight whitespace-nowrap text-foreground tabular-nums',
                  size === 'lg' ? 'text-xl leading-tight xl:text-2xl' : 'text-lg leading-tight xl:text-xl',
                )}
              >
                {item.prefix && item.value > 0 && <span>{item.prefix}</span>}
                <AnimatedNumber value={item.value} locale="en-IN" format={item.format} />
              </div>
              {hasSpark && item.sparkline && (
                <MiniSparkline
                  id={item.id}
                  label={item.label}
                  values={item.sparkline}
                  color={item.sparklineColor ?? 'var(--chart-1)'}
                />
              )}
            </div>

            <p className="truncate text-xs text-muted-foreground">{item.note}</p>
          </div>
        );
      })}
    </div>
  );
}
