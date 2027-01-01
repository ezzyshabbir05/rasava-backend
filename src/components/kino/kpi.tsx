'use client'

import { AnimatedNumber } from '@/components/kino/animated-number'
import { Bar, BarChart, type BarChartProps } from '@/components/kino/bar-chart'
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/kino/card'
import { ChartTooltip } from '@/components/kino/chart'
import {
  Skeleton,
  SkeletonContent,
  SkeletonText,
} from '@/components/kino/skeleton'
import { Sparkline, type SparklineProps } from '@/components/kino/sparkline'
import { ChangeBadge, type ChangeTone } from '@/lib/change-badge'
import type { ChartDatum } from '@/lib/chart-math'
import { swatchClassName } from '@/lib/chart-root'
import { kpi as kpiPrimitive } from '@/lib/kpi-agent'
import {
  amountFormat,
  CHANGE_DECIMALS,
  type KpiBetter,
  kpiChange,
  type KpiChangeKind,
  kpiDifference,
} from '@/lib/kpi-change'
import { LivePulse } from '@/lib/live'
import { numberFormatter } from '@/lib/number-format'
import { placeholderFillClassName } from '@/lib/placeholder'
import { SwapText } from '@/lib/swap'
import {
  slidingFillClassName,
  slidingFillStyle,
  slidingMarkClassName,
  trackClassName,
  valuePercent,
} from '@/lib/track'
import {
  Meter as MeterPrimitive,
  MeterTrack as MeterTrackPrimitive,
} from '@ui-sdk/react/meter'
import { usePart, usePrimitive } from '@ui-sdk/react/primitive'
import { cva } from 'class-variance-authority'
import {
  type ComponentProps,
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  use,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * A key number on a card, and what it means: its value, how it moved since
 * the period before, and the picture its use needs. Every KPI shares the
 * card, the label, the value and the change; the picture is the variant,
 * each a part of its own: a trend over the period (with the period before
 * dashed behind it), progress to a goal or a limit with the pace it should
 * keep, a score in its bands, the parts of a whole, or a strip of days.
 *
 * Each part answers a new value in place, so the move explains the change:
 * the digits roll from the old value, the arrow turns to the new direction,
 * the trend reshapes, a fill or a marker glides to its new place, and the
 * parts of a whole make room for each other. Nothing moves on first paint.
 */

/** Whether a move or a state is good news, worth a look, bad news, or neither. */
type KpiTone = ChangeTone

interface KpiMessages {
  up: string
  down: string
  flat: string
  none: string
  noData: string
  /** A change in percentage points, already written as a number. */
  points: (size: string) => string
  /** The change and the value it is from, both written: "+8,336 from 39,874". */
  from: (change: string, previous: string) => string
  /** The share of the goal reached, or of the limit used, already written as a percentage. */
  ofTarget: (share: string, target: string) => string
  achieved: string
  onTrack: string
  behind: string
  /** What is left before the goal, already written. */
  toGo: (left: string) => string
  /** What is left before the limit, already written. */
  left: (left: string) => string
  /** How far past the limit it is, already written. */
  over: (by: string) => string
  overPace: string
  live: string
  /** What the last value of a live trend says in the tooltip: it is still coming in. */
  soFar: string
}

const kpiMessages: KpiMessages = {
  up: 'Up',
  down: 'Down',
  flat: 'No change',
  none: 'New',
  noData: 'No data',
  points: (size) => `${size} pts`,
  from: (change, previous) => `${change} from ${previous}`,
  ofTarget: (share, target) => `${share} of ${target}`,
  achieved: 'Achieved',
  onTrack: 'On track',
  behind: 'Behind pace',
  toGo: (left) => `${left} to go`,
  left: (left) => `${left} left`,
  over: (by) => `Over by ${by}`,
  overPace: 'Over pace',
  live: 'Live',
  soFar: 'so far',
}

interface KpiContextValue {
  value: number | null
  previous: number | null
  locale: Intl.LocalesArgument
  format: Intl.NumberFormatOptions | undefined
  better: KpiBetter
  loading: boolean
  labelId: string
  messages: KpiMessages
  /** What the label and the change tell the KPI's agent entry: that a label names it, and how its change is measured. */
  setParts: Dispatch<SetStateAction<KpiParts>>
}

interface KpiParts {
  labelled: boolean
  change: KpiChangeKind | null
}

const KpiContext = createContext<KpiContextValue | null>(null)

function useKpi() {
  const kpi = use(KpiContext)
  if (!kpi) throw new Error('KPI parts go inside a `Kpi`.')
  return kpi
}

/**
 * The change in words, as the badge says it to a screen reader: "Up 21%",
 * "Down 2.3 pts", "No change", or "New" with a zero before a share; null
 * with no value, or none before to compare with.
 */
function kpiChangeWords(
  kpi: Pick<
    KpiContextValue,
    'value' | 'previous' | 'locale' | 'format' | 'better' | 'messages'
  >,
  measure: KpiChangeKind,
): string | null {
  const { value, previous, locale, format, better, messages } = kpi
  if (value === null || previous === null) return null
  const { size, kind, direction } = kpiChange(value, previous, measure, better, format)
  if (direction === 'none' || size === null) return messages.none
  if (direction === 'flat') return messages.flat
  return `${messages[direction]} ${kpiChangeSizeText(Math.abs(size), kind, { locale, format, points: messages.points })}`
}

/**
 * The change with its sign, from the value before, as a line under the value
 * says it: "+8,336 from 39,874", or "+0.8 pts from 6.2%" for a change in
 * points; null with no value, or none before. A share is written as the
 * difference, since the badge beside it gives the share.
 */
function kpiFromWords(
  kpi: Pick<KpiContextValue, 'value' | 'previous' | 'locale' | 'format' | 'messages'>,
  kind: KpiChangeKind,
): string | null {
  const { value, previous, locale, format, messages } = kpi
  if (value === null || previous === null) return null
  const difference = kpiDifference(value, previous, kind, format)
  const write =
    kind === 'points'
      ? (size: number) =>
          messages.points(
            numberFormatter(locale, {
              ...pointsFormat(difference * 100),
              signDisplay: 'exceptZero',
            }).format(size * 100),
          )
      : (size: number) =>
          numberFormatter(locale, { ...format, signDisplay: 'exceptZero' }).format(size)
  const change = write(difference)
  // "0 from 1" reads as a fall to nothing: a change that rounds to none says so.
  if (change === write(0)) return messages.flat
  return messages.from(change, numberFormatter(locale, format).format(previous))
}

/**
 * The KPI's value and change in words, as a screen reader hears them: its
 * value written in its format, or "No data" with none, and its change as
 * the badge says it, measured as `kind` says, or null with no change shown.
 * Its agent entry reads them, and a name that says them, such as a tile's.
 */
function kpiWords(
  kpi: Pick<
    KpiContextValue,
    'value' | 'previous' | 'locale' | 'format' | 'better' | 'messages'
  >,
  kind: KpiChangeKind | null,
): { value: string; change: string | null } {
  return {
    value:
      kpi.value === null
        ? kpi.messages.noData
        : numberFormatter(kpi.locale, kpi.format).format(kpi.value),
    change: kind === null ? null : kpiChangeWords(kpi, kind),
  }
}

/** The KPI's words, for a name that says them, such as a tile's. */
function useKpiWords(kind: KpiChangeKind | null) {
  return kpiWords(useKpi(), kind)
}

/** How a share is written: with its decimal below 10%, whole from 10% up, as 18% and 250% read. */
function shareFormat(share: number): Intl.NumberFormatOptions {
  const decimals = Math.abs(share) < 0.1 && share !== 0 ? CHANGE_DECIMALS : 0
  return {
    style: 'percent',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }
}

/** How a change's size is written, as the badge writes it: a share, the difference in the KPI's format, or points. */
function changeFormat(
  kind: KpiChangeKind,
  size: number,
  format?: Intl.NumberFormatOptions,
): Intl.NumberFormatOptions {
  return kind === 'points'
    ? pointsFormat(size)
    : kind === 'amount'
      ? amountFormat(format)
      : shareFormat(size)
}

function Kpi({
  value,
  previous = null,
  locale,
  format,
  better = 'higher',
  loading = false,
  messages,
  variant,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Card>, 'children'> & {
  /** The number now, or null with no data for the period. */
  value: number | null
  /** The number the period before, which the change and the trend compare with. */
  previous?: number | null
  /** The locale the numbers are written in. Give one, so the page's server and browser agree. */
  locale?: Intl.LocalesArgument
  /** How the value is written: a currency, a percentage, a unit, compact. */
  format?: Intl.NumberFormatOptions
  /** Which way of moving is good news. */
  better?: KpiBetter
  /** Shows each part's placeholder while the number loads. */
  loading?: boolean
  /** The words it says, for another language. */
  messages?: Partial<KpiMessages>
  children?: ReactNode
}) {
  const labelId = useId()
  const [parts, setParts] = useState<KpiParts>({
    labelled: false,
    change: null,
  })
  const kpi = {
    value,
    previous,
    locale,
    format,
    better,
    loading,
    labelId,
    messages: { ...kpiMessages, ...messages },
    setParts,
  }
  const handle = usePrimitive(kpiPrimitive, {
    ...kpiWords(kpi, parts.change),
    loading,
    labelled: parts.labelled,
  })
  const card = usePart(
    handle,
    'root',
    {},
    {
      render: <Card variant={variant} />,
      // A group named by its label, as `snapshot()` names it. With no label, such as a Metric tile's, nothing groups it.
      role: parts.labelled ? 'group' : undefined,
      'aria-labelledby': parts.labelled ? labelId : undefined,
      'aria-busy': loading || undefined,
      className,
      ...props,
      children,
    },
  )
  return <KpiContext value={kpi}>{card}</KpiContext>
}

/** The label and an action at its end, such as a period picker. */
function KpiHeader({ className, ...props }: ComponentProps<typeof CardHeader>) {
  return (
    <CardHeader
      data-slot='kpi-header'
      className={cn('items-center', className)}
      {...props}
    />
  )
}

/** What the number is: the card's title, which names the meters and charts below it. */
function KpiLabel({ className, ...props }: ComponentProps<typeof CardTitle>) {
  const { labelId, setParts } = useKpi()
  useEffect(() => {
    setParts((parts) => ({ ...parts, labelled: true }))
    return () => setParts((parts) => ({ ...parts, labelled: false }))
  }, [setParts])
  return (
    <CardTitle
      data-slot='kpi-label'
      className={cn('text-muted-foreground text-sm font-medium', className)}
      {...props}
      // The meters and charts below are named by it, so its id is the KPI's own.
      id={labelId}
    />
  )
}

/** An action at the label's end, in the label's row, so it never makes the header taller. */
function KpiAction({ className, ...props }: ComponentProps<typeof CardAction>) {
  // It keeps the Card's own slot, which the header lays it out by.
  return (
    <CardAction
      data-kpi-action=''
      className={cn('row-span-1 -my-2 self-center', className)}
      {...props}
    />
  )
}

/**
 * The figure and the picture under it. It takes the card's spare height and
 * the picture sits at its foot, so in a row of KPIs the numbers line up at
 * the top and the pictures at the bottom.
 */
function KpiContent({ className, ...props }: ComponentProps<typeof CardContent>) {
  return (
    <CardContent
      data-slot='kpi-content'
      className={cn(
        'flex flex-1 flex-col gap-4 *:not-first:data-[slot^=kpi-]:mt-auto',
        className,
      )}
      {...props}
    />
  )
}

function KpiFigure({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='kpi-figure'
      className={cn('flex flex-col items-start gap-2', className)}
      {...props}
    />
  )
}

/** How big a value is: `text-xl`, `text-2xl`, `text-3xl` or `text-4xl`. */
type KpiValueSize = 'sm' | 'md' | 'default' | 'lg'

/** The container widths a value's size steps at: 20rem, 24rem and 48rem. */
type KpiValueStep = '@xs' | '@sm' | '@3xl'

/**
 * One size, or a size for each width of the nearest `@container` around the
 * value: `{ base: 'sm', '@sm': 'default' }` is `text-xl` until the container
 * is 24rem wide, then `text-3xl`.
 */
type KpiValueSizes =
  | KpiValueSize
  | ({ base: KpiValueSize } & Partial<Record<KpiValueStep, KpiValueSize>>)

// Each size's class, at every width, written out whole so Tailwind sees every class. `md` is a
// tile's value in a row of five, such as Metric tiles'.
const KPI_VALUE_SIZES: Record<'base' | KpiValueStep, Record<KpiValueSize, string>> = {
  base: { sm: 'text-xl', md: 'text-2xl', default: 'text-3xl', lg: 'text-4xl' },
  '@xs': {
    sm: '@xs:text-xl',
    md: '@xs:text-2xl',
    default: '@xs:text-3xl',
    lg: '@xs:text-4xl',
  },
  '@sm': {
    sm: '@sm:text-xl',
    md: '@sm:text-2xl',
    default: '@sm:text-3xl',
    lg: '@sm:text-4xl',
  },
  '@3xl': {
    sm: '@3xl:text-xl',
    md: '@3xl:text-2xl',
    default: '@3xl:text-3xl',
    lg: '@3xl:text-4xl',
  },
}

// The colour comes from around it; the size stays the same across a row of KPIs.
const kpiValueVariants = cva('leading-none font-medium tracking-tight tabular-nums', {
  variants: { size: KPI_VALUE_SIZES.base },
  defaultVariants: { size: 'default' },
})

/** The number, rolling each digit that changes to its new one. */
function KpiValue({
  className,
  size,
  ...props
}: Omit<ComponentProps<'span'>, 'children'> & { size?: KpiValueSizes }) {
  const { value, locale, format, loading, messages } = useKpi()
  const sized = kpiValueClassName(size)
  return (
    <SkeletonContent
      loading={loading}
      // As wide as about six digits at the value's size, so a small tile holds a small one.
      placeholder={<SkeletonText className={cn(sized, 'w-[4em]')} />}
      className={cn(sized, className)}
    >
      {value === null ? (
        <span data-slot='kpi-value' className='text-muted-foreground' {...props}>
          <span aria-hidden>—</span>
          <span className='sr-only'>{messages.noData}</span>
        </span>
      ) : (
        <AnimatedNumber
          data-slot='kpi-value'
          value={value}
          locale={locale}
          format={format}
          {...props}
        />
      )}
    </SkeletonContent>
  )
}

/**
 * The change since the period before, as a badge: an arrow that turns to
 * the new direction and the size of the change, rolling, in green when it is
 * good news and red when it isn't. Its children say what it compares with,
 * such as "vs October", and read as one sentence with it.
 */
function KpiChange({
  kind = 'percent',
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  /** How the change is measured: a share, the difference, or percentage points for a rate. */
  kind?: KpiChangeKind
}) {
  const { value, previous, locale, format, better, loading, messages, setParts } =
    useKpi()
  useEffect(() => {
    setParts((parts) => ({ ...parts, change: kind }))
    return () => setParts((parts) => ({ ...parts, change: null }))
  }, [kind, setParts])
  const {
    size,
    kind: written,
    direction,
    tone,
  } = kpiChange(value, previous, kind, better, format)
  const magnitude = size === null ? null : Math.abs(size)
  // With no value, or none before to compare with, there is no change to show.
  if ((value === null || previous === null) && !loading) return null
  return (
    <div
      data-slot='kpi-change'
      data-direction={direction}
      data-tone={tone}
      className={cn('flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-sm', className)}
      {...props}
    >
      <SkeletonContent
        loading={loading}
        placeholder={<Skeleton className='h-5 w-14 rounded-(--control-radius-xs)' />}
        className='shrink-0'
      >
        <ChangeBadge
          direction={direction}
          tone={tone}
          words={direction === 'none' ? '' : messages[direction]}
          size={magnitude}
          renderSize={(size) => (
            <KpiChangeSize
              size={size}
              kind={written}
              format={format}
              locale={locale}
              points={messages.points}
            />
          )}
          none={messages.none}
        />
      </SkeletonContent>
      {children ? (
        <span className='text-muted-foreground min-w-0'> {children}</span>
      ) : null}
    </div>
  )
}

/** How a change's size is written, as `kind` measures it, and the words that carry a change in points. */
interface KpiChangeSizeOptions {
  /** How the values are written: an amount's change is written in it. */
  format?: Intl.NumberFormatOptions
  locale: Intl.LocalesArgument
  /** A change in percentage points, already written as a number: "8.0 pts". */
  points?: (size: string) => string
}

/** A change's size, never negative, in words as the badge writes it: "21%", "$1,200", "2.6 pts". */
function kpiChangeSizeText(
  size: number,
  kind: KpiChangeKind,
  { format, locale, points = kpiMessages.points }: KpiChangeSizeOptions,
): string {
  const written = numberFormatter(locale, changeFormat(kind, size, format)).format(size)
  return kind === 'points' ? points(written) : written
}

/**
 * A change's size, never negative, as the badge draws it: the number rolls
 * and, for points, the word after it stays. Any change badge's size, a
 * KPI's or a block's, draws through it.
 */
function KpiChangeSize({
  size,
  kind,
  format,
  locale,
  points = kpiMessages.points,
}: KpiChangeSizeOptions & { size: number; kind: KpiChangeKind }) {
  const number = (
    <AnimatedNumber
      value={size}
      locale={locale}
      format={changeFormat(kind, size, format)}
    />
  )
  if (kind !== 'points') return number
  const [before, after] = points('\u0000').split('\u0000')
  // Isolated, so right to left keeps the number before its word: "0.01 pts".
  return (
    <bdi>
      {before}
      {number}
      {after}
    </bdi>
  )
}

/**
 * How a change in points is written: to a tenth, as a rate's 2.6 pts, and to
 * a hundredth below a tenth, where an uptime's 0.03 pts still matters.
 */
function pointsFormat(size: number): Intl.NumberFormatOptions {
  const decimals = Math.abs(size) < 0.1 && size !== 0 ? 2 : CHANGE_DECIMALS
  return { minimumFractionDigits: decimals, maximumFractionDigits: decimals }
}

/**
 * The change with its sign and the value it is from, "+8,336 from 39,874":
 * the words under a value when a badge beside it gives the share. Nothing
 * with no value, or none before.
 */
function KpiFrom({
  kind = 'percent',
  ...props
}: Omit<ComponentProps<'bdi'>, 'children'> & {
  /** How the badge beside it measures the change: points write the difference in points. */
  kind?: KpiChangeKind
}) {
  const words = kpiFromWords(useKpi(), kind)
  if (words === null) return null
  return (
    <bdi data-slot='kpi-from' {...props}>
      {words}
    </bdi>
  )
}

/**
 * A line of small print at the foot, such as when the number was last
 * updated: at the card's bottom, so the footnotes of a row of KPIs line up.
 */
function KpiFooter({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      data-slot='kpi-footer'
      className={cn(
        'text-muted-foreground mt-auto px-(--surface-padding) text-xs',
        className,
      )}
      {...props}
    />
  )
}

/**
 * A live number's sign that it is live: a dot that breathes beside "Live".
 * Outside a KPI, such as in the header of a card of several, it says the
 * KPI's own word.
 */
function KpiLive({ className, children, ...props }: ComponentProps<'span'>) {
  const messages = use(KpiContext)?.messages ?? kpiMessages
  return (
    <span
      data-slot='kpi-live'
      className={cn(
        'text-success-foreground inline-flex items-center gap-1.5 text-xs font-medium',
        className,
      )}
      {...props}
    >
      <LivePulse className='text-success size-2' />
      {children ?? messages.live}
    </span>
  )
}

type KpiTrendProps = Omit<
  SparklineProps,
  | 'label'
  | 'locale'
  | 'format'
  | 'loading'
  | 'config'
  | 'dashed'
  | 'forecastFrom'
  | 'ordered'
> & {
  /** Names the trend, such as "Revenue each day in November". */
  label: string
  /** The key of each row's value in the period before, drawn dashed behind it, to compare with. */
  compareKey?: string
  /** The key of each row's value. */
  dataKey: string
  /** The value's name in the tooltip. */
  dataLabel?: string
  /** The period before's name in the tooltip. */
  compareLabel?: string
  /**
   * Marks the last value as still coming in, such as the minute now running:
   * dashed, and "so far" in the tooltip. The trend is a line then, since an
   * area can't dash its last stretch.
   */
  partial?: boolean
}

/**
 * The value over its period, as a sparkline under the number, with the
 * period before dashed behind it to compare with. The day under the pointer
 * or the keys reads in a tooltip, never in place of the value. A new period
 * moves every point from where it was.
 */
function KpiTrend({
  dataKey,
  dataLabel,
  compareKey,
  compareLabel,
  partial = false,
  variant = partial ? 'line' : 'area',
  endDot = true,
  className,
  children,
  messages,
  ...props
}: KpiTrendProps) {
  const kpi = useKpi()
  const last = props.data.at(-1)
  return (
    <Sparkline
      data-slot='kpi-trend'
      variant={variant}
      endDot={endDot}
      locale={kpi.locale}
      format={kpi.format}
      loading={kpi.loading}
      config={{
        ...(compareKey
          ? {
              [compareKey]: {
                label: compareLabel ?? compareKey,
                color: 'var(--muted-foreground)',
              },
            }
          : {}),
        [dataKey]: { label: dataLabel ?? dataKey },
      }}
      dashed={compareKey ? [compareKey] : []}
      forecastFrom={partial && last ? String(last[props.index]) : undefined}
      messages={{ forecast: kpi.messages.soFar, ...messages }}
      ordered
      fit
      className={cn('h-16', className)}
      {...props}
    >
      {/* Under the plot, so it never covers the number it explains. `null` draws none. */}
      {children === undefined ? <ChartTooltip side='bottom' /> : children}
    </Sparkline>
  )
}

/** The status of a value against its target, and what it says. */
function targetStatus(
  value: number,
  target: number,
  kind: 'goal' | 'limit',
  pace: number | undefined,
): {
  status: 'achieved' | 'onTrack' | 'behind' | 'left' | 'overPace' | 'over' | 'toGo'
  tone: KpiTone
} {
  // Where it ends at the pace it has kept so far.
  const projected = pace && pace > 0 ? value / pace : null
  if (kind === 'goal') {
    if (value >= target) return { status: 'achieved', tone: 'positive' }
    if (projected === null) return { status: 'toGo', tone: 'neutral' }
    return projected >= target
      ? { status: 'onTrack', tone: 'positive' }
      : { status: 'behind', tone: 'warning' }
  }
  if (value > target) return { status: 'over', tone: 'negative' }
  if (projected !== null && projected > target)
    return { status: 'overPace', tone: 'warning' }
  return { status: 'left', tone: 'positive' }
}

const TONE_TEXT: Record<KpiTone, string> = {
  positive: 'text-success-foreground',
  warning: 'text-warning-foreground',
  negative: 'text-destructive',
  neutral: 'text-muted-foreground',
}

/** A tone's fill stepped back toward the track's colour, for the bands the value isn't in. */
const TONE_FILL_DIM: Record<KpiTone, string> = {
  positive: 'bg-[color-mix(in_oklch,var(--success)_30%,var(--muted))]',
  warning: 'bg-[color-mix(in_oklch,var(--warning)_30%,var(--muted))]',
  negative: 'bg-[color-mix(in_oklch,var(--destructive)_30%,var(--muted))]',
  neutral: 'bg-muted',
}

const TONE_FILL: Record<KpiTone, string> = {
  positive: 'bg-success',
  warning: 'bg-warning',
  negative: 'bg-destructive',
  neutral: 'bg-muted-foreground/50',
}

/**
 * Progress to a target, as a bullet graph: a bar filled to the value, a
 * notch at the target, and a pale fill to where an even pace puts the value
 * now, which shows past the value's fill when it is behind, so "behind"
 * reads before the numbers do. A goal is good to
 * pass, such as a quota; a limit is not, such as a budget, whose fill turns
 * red past it. Past the target the scale grows, so the notch glides back to
 * make room. It is a meter, named by the KPI's label, that says its share,
 * its status and what is left.
 */
function KpiTarget({
  target,
  kind = 'goal',
  pace,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children'> & {
  /** The goal to reach, or the limit to stay under. */
  target: number
  /** Whether passing the target is good news (a goal) or bad news (a limit). */
  kind?: 'goal' | 'limit'
  /** How much of the period has gone, from 0 to 1: where an even pace puts the value now. */
  pace?: number
}) {
  const { value, locale, format, loading, labelId, messages } = useKpi()
  const now = value ?? 0
  const max = Math.max(target, now)
  const filled = valuePercent(now, 0, max)
  const notch = valuePercent(target, 0, max)
  // With no value there is no status to give: the bar stays empty and says so.
  const empty = value === null
  const { status, tone } = empty
    ? ({ status: 'noData', tone: 'neutral' } as const)
    : targetStatus(now, target, kind, pace)
  // A period that has ended has no pace left to keep.
  const showsPace = !loading && !empty && pace !== undefined && pace < 1
  const pacePercent = valuePercent(target * Math.min(1, pace ?? 0), 0, max)
  const write = numberFormatter(locale, format)
  const share = target > 0 ? now / target : 0
  const shareText = numberFormatter(locale, shareFormat(share)).format(share)
  const left = write.format(Math.abs(target - now))
  const statusText =
    status === 'noData'
      ? messages.noData
      : status === 'achieved'
        ? messages.achieved
        : status === 'onTrack'
          ? messages.onTrack
          : status === 'behind'
            ? messages.behind
            : status === 'toGo'
              ? messages.toGo(left)
              : status === 'over'
                ? messages.over(left)
                : status === 'overPace'
                  ? messages.overPace
                  : messages.left(left)
  const ofText = messages.ofTarget(shareText, write.format(target))
  return (
    <div
      data-slot='kpi-target'
      data-kind={kind}
      data-status={status}
      className={cn('flex flex-col gap-2', className)}
      {...props}
    >
      <MeterPrimitive
        value={now}
        min={0}
        max={max}
        aria-labelledby={labelId}
        getValueLabel={() => (empty ? statusText : `${ofText}, ${statusText}`)}
        // Room above and below the bar for the target's notch.
        className='relative py-1'
      >
        <MeterTrackPrimitive
          className={cn(
            trackClassName,
            'overflow-hidden',
            loading && placeholderFillClassName,
          )}
        >
          {showsPace && (
            // The stretch an even pace has reached and the value hasn't: a
            // pale fill, which the value's own fill covers when it is ahead.
            <span
              aria-hidden
              style={slidingFillStyle(pacePercent)}
              className={cn(
                slidingFillClassName,
                'bg-foreground/15 forced-colors:bg-[GrayText]!',
              )}
            />
          )}
          {!loading && !empty && (
            <span
              aria-hidden
              data-slot='kpi-target-fill'
              style={slidingFillStyle(filled)}
              className={cn(
                slidingFillClassName,
                tone === 'neutral' ? 'bg-primary' : TONE_FILL[tone],
              )}
            />
          )}
          {showsPace && (
            // Where an even pace puts the value now: a gap cut through the
            // bar, so it shows on the fill as well as past it.
            <span
              aria-hidden
              data-slot='kpi-target-pace'
              style={slidingFillStyle(pacePercent)}
              className={slidingMarkClassName}
            >
              <span className='bg-card -me-px h-full w-0.5 forced-colors:bg-[Canvas]' />
            </span>
          )}
        </MeterTrackPrimitive>
        {!loading && (
          <>
            {/* The target: a notch cut through the bar, standing past it above and below. */}
            <span
              aria-hidden
              style={slidingFillStyle(notch)}
              className={slidingMarkClassName}
            >
              {/* Ringed in the card's colour, so it cuts through a fill that has passed it. */}
              <span className='bg-foreground ring-card -me-px h-full w-0.5 rounded-full ring-2 forced-colors:bg-[CanvasText]' />
            </span>
          </>
        )}
      </MeterPrimitive>
      <div className='flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs'>
        {loading ? (
          <SkeletonText className='w-28' />
        ) : empty ? null : (
          <span className='text-muted-foreground tabular-nums'>
            <bdi>{ofText}</bdi>
          </span>
        )}
        {loading ? null : (
          <span
            data-slot='kpi-target-status'
            className={cn(
              'flex font-medium tabular-nums transition-colors duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)',
              TONE_TEXT[tone],
            )}
          >
            <SwapText text={statusText} />
          </span>
        )}
      </div>
    </div>
  )
}

interface KpiBand {
  /** Where the band ends, a value there being the next band's; the last band runs to the scale's end and needs none. */
  to?: number
  /** Where the band ends, a value there being its own, as a usual range holds its high; in place of `to`. */
  through?: number
  label: string
  tone: KpiTone
}

/** Each band's start and end, from `min` to `max`, with its share of the bar in percent, and the one `value` sits in. */
function bandsOf(
  bands: readonly KpiBand[],
  min: number,
  max: number,
  value: number | null,
) {
  let start = min
  const laid = bands.map((band, index) => {
    const end =
      index === bands.length - 1 ? max : Math.min(max, band.through ?? band.to ?? max)
    // Its width as a percentage of the scale: a flex-grow below 1 in all fills only that share of the bar.
    const share = max === min ? 0 : ((end - start) / (max - min)) * 100
    const span = { ...band, start, end, share }
    start = end
    return span
  })
  const at =
    value === null
      ? -1
      : laid.findIndex(
          (band, index) =>
            value < band.end ||
            (band.through !== undefined && value === band.end) ||
            index === laid.length - 1,
        )
  return { laid, at }
}

/**
 * A score on its scale of bands, such as a page's load time: Good, Needs
 * improvement, Poor. The bar is split into its bands, in their colours, the
 * one the value is in at full strength; a marker sits at the value and
 * glides to a new one, and the band's name under the bar says which it is
 * in, in words as well as in colour, swapping as the marker crosses into
 * another. It is a meter that says the value and its band.
 */
function KpiScore({
  bands,
  min = 0,
  max,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children'> & {
  /** The bands from the scale's start, each ending where the next begins. */
  bands: readonly KpiBand[]
  min?: number
  max: number
}) {
  const { value, locale, format, loading, labelId, messages } = useKpi()
  const { laid, at } = bandsOf(bands, min, max, value)
  const write = numberFormatter(locale, format)
  const current = laid[at]
  return (
    <div
      data-slot='kpi-score'
      className={cn('flex flex-col gap-2', className)}
      {...props}
    >
      {/* The band it is in, in words: they change as the marker crosses into another. */}
      <div aria-hidden className='flex text-xs'>
        {loading ? (
          <SkeletonText className='w-16' />
        ) : current ? (
          <span
            data-slot='kpi-score-band'
            className={cn(
              'flex font-medium transition-colors duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)',
              TONE_TEXT[current.tone],
            )}
          >
            <SwapText text={current.label} />
          </span>
        ) : null}
      </div>
      <MeterPrimitive
        value={Math.min(max, Math.max(min, value ?? min))}
        min={min}
        max={max}
        aria-labelledby={labelId}
        getValueLabel={() =>
          value === null || !current
            ? messages.noData
            : `${write.format(value)}, ${current.label}`
        }
        className='relative py-1'
      >
        <MeterTrackPrimitive
          className={cn(
            trackClassName,
            'flex gap-0.5 bg-transparent forced-colors:outline-0',
          )}
        >
          {laid.map((band, index) => (
            <span
              key={band.label}
              aria-hidden
              style={{ flexGrow: band.share }}
              className={cn(
                'h-full basis-0 transition-colors duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) first:rounded-s-full last:rounded-e-full forced-colors:bg-[GrayText]!',
                loading
                  ? placeholderFillClassName
                  : index === at
                    ? TONE_FILL[band.tone]
                    : TONE_FILL_DIM[band.tone],
                index === at && 'forced-colors:bg-[Highlight]!',
              )}
            />
          ))}
        </MeterTrackPrimitive>
        {!loading && value !== null && (
          <span
            aria-hidden
            data-slot='kpi-score-marker'
            style={slidingFillStyle(valuePercent(value, min, max))}
            className={cn(slidingMarkClassName, 'items-center')}
          >
            {/* The marker: a ring in the card's colour around the value's place. */}
            <span className='bg-foreground ring-card -me-1.5 size-3 rounded-full ring-2 forced-colors:bg-[CanvasText]' />
          </span>
        )}
      </MeterPrimitive>
      {/* Where each band ends, under the joins, so how close the value is to the next reads. */}
      <div
        aria-hidden
        className='text-muted-foreground relative h-4 text-xs tabular-nums'
      >
        {laid.slice(0, -1).map((band) => (
          <span
            key={band.label}
            style={{ insetInlineStart: `${valuePercent(band.end, min, max)}%` }}
            className='absolute top-0 [translate:calc(var(--dir)*-50%)_0] whitespace-nowrap'
          >
            {loading ? null : <bdi>{write.format(band.end)}</bdi>}
          </span>
        ))}
      </div>
    </div>
  )
}

interface KpiPart {
  key: string
  label: string
  value: number
  /** Its colour, from the status colours; the charts' colours in turn by default. */
  tone?: KpiTone
}

/** Where each part ends along the bar, as a percentage of the whole, from the start. */
function partEnds(parts: readonly KpiPart[]): number[] {
  const total = parts.reduce((sum, part) => sum + Math.max(0, part.value), 0)
  let reached = 0
  return parts.map((part) => {
    reached += Math.max(0, part.value)
    return total > 0 ? (reached / total) * 100 : 0
  })
}

/**
 * Each value's share of their total, rounded to `decimals` of a percent so
 * that they still add up to the whole: the shares that lost most to rounding
 * get the units left over, as a legend's 87%, 8% and 5% must make 100%.
 */
function sharesOf(values: readonly number[], decimals: number): number[] {
  const kept = values.map((value) => Math.max(0, value))
  const total = kept.reduce((sum, value) => sum + value, 0)
  if (total === 0) return kept.map(() => 0)
  // The units a share is counted in: a percent, or a tenth of one with a decimal.
  const units = 100 * 10 ** decimals
  const exact = kept.map((value) => (value / total) * units)
  const floors = exact.map(Math.floor)
  let left = units - floors.reduce((sum, value) => sum + value, 0)
  const order = exact
    .map((value, index) => ({ index, lost: value - Math.floor(value) }))
    .sort((a, b) => b.lost - a.lost)
  for (const { index } of order) {
    if (left <= 0) break
    floors[index] = (floors[index] ?? 0) + 1
    left -= 1
  }
  return floors.map((value) => value / units)
}

/** The charts' colours, in turn, for parts with no tone. */
const CHART_FILL = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4', 'bg-chart-5']

function partColor(part: KpiPart, index: number) {
  return part.tone ? TONE_FILL[part.tone] : CHART_FILL[index % CHART_FILL.length]
}

/**
 * A whole and its parts, such as the tickets that met their deadline and the
 * ones that missed it: one bar split into the parts, and a legend with each
 * part's count and share. Each part is a fill from the bar's start to its
 * end, laid over the ones after it, so a new count slides every end along
 * on the compositor and the parts make room for each other.
 */
function KpiBreakdown({
  parts,
  partFormat,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children'> & {
  parts: readonly KpiPart[]
  /** How each part's own count is written, such as a currency for revenue by plan. */
  partFormat?: Intl.NumberFormatOptions
}) {
  const { locale, format, loading } = useKpi()
  const ends = partEnds(parts)
  // Shares written as the value is when it is a share too, so a 93.8% value reads 93.8% beside its part.
  const shareOf: Intl.NumberFormatOptions =
    format?.style === 'percent' ? format : { style: 'percent', maximumFractionDigits: 0 }
  const shares = sharesOf(
    parts.map((part) => part.value),
    numberFormatter(locale, shareOf).resolvedOptions().maximumFractionDigits ?? 0,
  )
  return (
    <div
      data-slot='kpi-breakdown'
      className={cn('flex flex-col gap-3', className)}
      {...props}
    >
      <div
        aria-hidden
        className={cn(
          trackClassName,
          'isolate overflow-hidden',
          loading && placeholderFillClassName,
        )}
      >
        {!loading &&
          parts.map((part, index) => (
            <span
              key={part.key}
              style={{
                ...slidingFillStyle(ends[index] ?? 0),
                zIndex: parts.length - index,
              }}
              className={cn(
                slidingFillClassName,
                // The gap before the next part, in the card's colour.
                'border-card rounded-none border-e-2 last:border-e-0 forced-colors:border-[Canvas]',
                partColor(part, index),
              )}
            />
          ))}
      </div>
      <ul className='text-muted-foreground flex flex-col gap-1 text-xs'>
        {parts.map((part, index) => (
          <li key={part.key} className='flex min-w-0 items-center gap-2'>
            <span
              aria-hidden
              className={cn(
                swatchClassName,
                'forced-colors:bg-[CanvasText]!',
                partColor(part, index),
              )}
            />
            <span className='min-w-0 flex-1 wrap-break-word'>{part.label}</span>
            {loading ? (
              <SkeletonText className='w-16' />
            ) : (
              <>
                <AnimatedNumber
                  value={part.value}
                  locale={locale}
                  format={partFormat}
                  className='text-muted-foreground'
                />
                <AnimatedNumber
                  value={shares[index] ?? 0}
                  locale={locale}
                  format={shareOf}
                  className='text-foreground min-w-10 text-end font-medium'
                />
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A day's state in a strip of days. */
type KpiDayState = 'up' | 'degraded' | 'down' | 'none'

interface KpiHistoryMessages {
  /** Heads the data table's column of states. */
  state: string
  up: string
  degraded: string
  down: string
  none: string
}

const kpiHistoryMessages: KpiHistoryMessages = {
  state: 'Status',
  up: 'Operational',
  degraded: 'Degraded',
  down: 'Outage',
  none: 'No data',
}

/** The colour of each day's state. */
const DAY_COLOR: Record<KpiDayState, string> = {
  up: 'var(--success)',
  degraded: 'var(--warning)',
  down: 'var(--destructive)',
  none: 'var(--muted)',
}

/** The strip's rows: every day a full bar, coloured by its state. */
function historyRows(
  days: readonly { date: string; state: KpiDayState }[],
): ChartDatum[] {
  return days.map(({ date, state }) => ({ date, day: 1, state }))
}

/**
 * The state of each day in a period, as a strip of bars, a bar a day, such
 * as a service's uptime: green when all was well, amber when it was slow,
 * red when it was down. It is the Bar chart, so the day under the pointer
 * stays bright while the rest step back and its state reads in a tooltip,
 * and the strip is a slider the keys step through, day by day, each day
 * read as its state.
 */
function KpiHistory({
  days,
  messages,
  categoryFormat = String,
  className,
  ...props
}: Omit<
  BarChartProps,
  | 'data'
  | 'scale'
  | 'index'
  | 'config'
  | 'stack'
  | 'domain'
  | 'locale'
  | 'loading'
  | 'describe'
  | 'children'
> & {
  days: readonly { date: string; state: KpiDayState }[]
  messages?: Partial<KpiHistoryMessages>
}) {
  const { locale, loading } = useKpi()
  const words = { ...kpiHistoryMessages, ...messages }
  const stateText = (datum: ChartDatum) => words[(datum.state as KpiDayState) ?? 'none']
  const rows = useMemo(() => historyRows(days), [days])
  if (loading) {
    // A strip of days has no shape to hint at, so it waits as one flat bar.
    return <Skeleton data-slot='kpi-history' className={cn('h-9 w-full', className)} />
  }
  return (
    <BarChart
      data-slot='kpi-history'
      ordered
      categoryGap={0.3}
      categoryFormat={categoryFormat}
      {...props}
      data={rows}
      index='date'
      locale={locale}
      domain={[0, 1]}
      describe={{ name: words.state, text: stateText }}
      config={{ day: { label: words.state, color: DAY_COLOR.up } }}
      className={cn('h-9 grid-cols-[0_minmax(0,1fr)_0] py-0', className)}
    >
      <Bar
        dataKey='day'
        color={(datum) => DAY_COLOR[(datum.state as KpiDayState) ?? 'none']}
      />
      <ChartTooltip side='bottom'>
        {({ category: { value, datum } }) => (
          <div className='grid gap-0.5'>
            <div className='font-medium'>{categoryFormat(value)}</div>
            {datum && (
              <div className='text-background/75 forced-colors:text-[CanvasText]'>
                {stateText(datum)}
              </div>
            )}
          </div>
        )}
      </ChartTooltip>
    </BarChart>
  )
}

/** A value's classes for one size, or for a size at each container width it steps at, in the steps' order. */
function kpiValueClassName(size: KpiValueSizes = 'default') {
  if (typeof size === 'string') return kpiValueVariants({ size })
  const steps = (['@xs', '@sm', '@3xl'] as const).flatMap((step) => {
    const at = size[step]
    return at ? [KPI_VALUE_SIZES[step][at]] : []
  })
  return cn(kpiValueVariants({ size: size.base }), steps)
}

export {
  bandsOf,
  changeFormat,
  KpiChangeSize,
  type KpiChangeSizeOptions,
  kpiChangeSizeText,
  Kpi,
  KpiAction,
  type KpiBand,
  type KpiBetter,
  KpiBreakdown,
  KpiChange,
  type KpiChangeKind,
  kpiChange,
  kpiChangeWords,
  KpiContent,
  type KpiDayState,
  KpiFigure,
  KpiFooter,
  KpiFrom,
  kpiFromWords,
  KpiHeader,
  KpiHistory,
  KpiLabel,
  KpiLive,
  type KpiPart,
  KpiScore,
  KpiTarget,
  type KpiTone,
  KpiTrend,
  KpiValue,
  kpiValueClassName,
  type KpiValueSize,
  type KpiValueSizes,
  type KpiValueStep,
  partEnds,
  pointsFormat,
  sharesOf,
  targetStatus,
  useKpiWords,
}
