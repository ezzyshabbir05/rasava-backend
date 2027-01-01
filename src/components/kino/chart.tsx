'use client'

import {
  type AxisNames,
  axisLayerClassName,
  axisSlide,
  type ChartAxesValue,
  type ChartAxis,
  type ChartAxisName,
  type ChartFrame,
  ChartTooltipContent,
  ChartTooltipRow,
  ChartTooltipSeries,
  numberAxis,
  plotOffset,
  shortFormat,
  slideLine,
  StopNotesContext,
  stickTo,
  type StopTotal,
  TICK_SPACING,
  TickSteps,
  tickMove,
  timeAxis,
  type TooltipTotals,
  useChartAxes,
  useDeclared,
  useTicks,
  useTotalsRead,
} from '@/lib/chart-base'
import {
  cartesianSignature,
  type ChartPartDeclaration,
} from '@/lib/chart-cartesian'
import { VALUE_AXIS } from '@/lib/chart-frame'
import { ChartLiveLayer } from '@/lib/chart-live-clock'
import {
  axisNames,
  type AxisStride,
  namePitch,
  labelBox,
  isOnAxis,
  labelsMeet,
  restingLabels,
  type ChartSummary,
  physicalStart,
  type ReadingDirection,
  summaryOf,
} from '@/lib/chart-math'
import type { StopNote } from '@/lib/chart-notes'
import {
  bandInView,
  isWhole,
  placeInView,
  type ViewSpan,
  wholeView,
} from '@/lib/chart-range'
import {
  ChartRangeLayer,
  pinnedAt,
  pinnedClassName,
} from '@/lib/chart-range-layer'
import {
  noRoomBeside,
  TOOLTIP_OFFSET,
  ChartTooltipBox,
  type ChartFormat,
  ChartGroup,
  ChartLegendToggles,
  formatterOf,
  type ChartItem,
  type ChartAnchor,
  litNameClassName,
  plotLayerClassName,
  Swatch,
  useChartFocus,
  useChartMoves,
  isPale,
  keyColor,
  SeriesKey,
  useChartRootValue,
  useLeaving,
} from '@/lib/chart-root'
import {
  bandCentre,
  isNumberScale,
  lineLadder,
  type NumberScale,
  markClearance,
  tickLadder,
  timeLadder,
} from '@/lib/chart-scale'
import { type ChartTarget, sameTarget } from '@/lib/chart-state'
import { readTime, timeTickLabel } from '@/lib/dates'
import { GlideGroupMemory } from '@/lib/glide'
import {
  createHighlight,
  type Highlight,
  highlightClassName,
} from '@/lib/highlight'
import { Swap } from '@/lib/swap'
import { Tooltip as TooltipPrimitive } from '@ui-sdk/react/tooltip'
import {
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * The parts you write inside a chart: the grid, the axes, the legend, the
 * tooltip, and the lines and areas that mark a value. Each draws from the
 * chart it sits in, so it works the same in every kind of chart.
 */

/**
 * The lines across the plot at the value axis's ticks, all alike, except
 * the one on the category axis's edge, which the names stand in for. On a
 * chart whose x is a value too, such as a scatter, lines along the plot at
 * the x axis's ticks as well. They slide to their new place when the range
 * changes, and new ones fade in from where they would have been.
 */
function ChartGrid({ className, ...props }: Omit<ComponentProps<'div'>, 'children'>) {
  const axes = useChartAxes()
  const frame = framed(axes, 'ChartGrid')
  const valueLayer = useRef<HTMLDivElement>(null)
  const xLayer = useRef<HTMLDivElement>(null)
  return (
    <div
      data-slot='chart-grid'
      aria-hidden
      className={cn(plotLayerClassName, 'z-0 overflow-visible', className)}
      {...props}
    >
      <FaintLines axis={VALUE_AXIS} line={axes.orientation === 'vertical' ? 'y' : 'x'} />
      <GridLines
        layer={valueLayer}
        axis={VALUE_AXIS}
        line={axes.orientation === 'vertical' ? 'y' : 'x'}
      />
      {isNumberScale(frame.x.scale) && (
        <>
          <FaintLines axis='x' line='x' />
          <GridLines layer={xLayer} axis='x' line='x' />
        </>
      )}
    </div>
  )
}

/** The grid's lines at one axis's ticks: across the plot (`y`), or along it (`x`). */
function GridLines({
  layer,
  axis,
  line,
}: {
  layer: RefObject<HTMLDivElement | null>
  axis: ChartAxis
  line: 'x' | 'y'
}) {
  const { status, direction } = useChartRootValue()
  const axes = useChartAxes()
  const frame = numberAxis({ frame: framed(axes, 'ChartGrid') }, axis)
  const ladder = frame && tickLadder(frame.scale, tickSpacing[line])
  const ticks = useTicks(frame?.scale ?? null, ladder?.ticks)
  const id = useId()
  if (!frame || !ladder) return null
  const { scale, previous } = frame
  return (
    <div ref={layer} data-ticks={id} className='absolute inset-0 [container-type:size]'>
      {status === 'ready' && (
        <TickSteps
          id={id}
          ladder={ladder}
          before={tickLadder(previous, tickSpacing[line])}
          line={line}
        />
      )}
      {status === 'ready' &&
        ticks.map(({ value: tick, leaving }) => (
          <div
            key={tick}
            data-leaving={leaving ? '' : undefined}
            data-tick={tick}
            // The line at the axis's start sits on the plot's edge, unless the chart keeps an inset.
            data-edge={scale.place(tick) === 0 && !axes.inset ? '' : undefined}
            className={cn(
              'border-line border-dashed data-edge:opacity-0 forced-colors:border-[GrayText]',
              tickMove,
              slideLine[line],
              line === 'y' ? 'border-t' : 'border-l',
            )}
            style={axisSlide(line, scale.place(tick), previous.place(tick), direction)}
          />
        ))}
    </div>
  )
}

/**
 * The grid's faint lines with no label (`lines`), such as a log axis's 2s and
 * 5s, which keep a short axis readable once it labels only its powers of ten.
 * In their own layer, so the ticks' rules never reach them.
 */
function FaintLines({ axis, line }: { axis: ChartAxis; line: 'x' | 'y' }) {
  const { status, direction } = useChartRootValue()
  const axes = useChartAxes()
  const frame = numberAxis({ frame: framed(axes, 'ChartGrid') }, axis)
  const ladder = frame && lineLadder(frame.scale, FAINT_LINE_SPACING)
  const lines = useTicks(frame?.scale ?? null, ladder?.ticks ?? NO_LINES)
  const id = useId()
  if (!frame || !ladder || status !== 'ready' || lines.length === 0) return null
  const { scale, previous } = frame
  return (
    <div data-ticks={id} className='absolute inset-0 [container-type:size]'>
      <TickSteps
        id={id}
        ladder={ladder}
        before={lineLadder(previous, FAINT_LINE_SPACING)}
        line={line}
      />
      {lines.map(({ value, leaving }) => (
        <div
          key={value}
          data-leaving={leaving ? '' : undefined}
          data-tick={value}
          data-edge={scale.place(value) === 0 && !axes.inset ? '' : undefined}
          className={cn(
            'border-line/50 border-dashed data-edge:opacity-0 forced-colors:border-[GrayText]',
            tickMove,
            slideLine[line],
            line === 'y' ? 'border-t' : 'border-l',
          )}
          style={axisSlide(line, scale.place(value), previous.place(value), direction)}
        />
      ))}
    </div>
  )
}

const NO_LINES: readonly number[] = []

/** How far apart the grid's faint lines stand at least, closer than labelled ticks, since they carry no words. */
const FAINT_LINE_SPACING = 8

/** The chart's scales, for a part that reads them, which throws on a chart that has none, such as the Heatmap. */
function framed(axes: ChartAxesValue, part: string): ChartFrame {
  if (!axes.frame) throw new Error(`\`${part}\` needs a chart with a value axis.`)
  return axes.frame
}

/** How far apart ticks stand at least, by the way they stack: values one over another, or side by side. */
const tickSpacing = {
  y: TICK_SPACING.upright,
  x: TICK_SPACING.across,
} as const

interface AxisProps extends Omit<ComponentProps<'div'>, 'children'> {
  /** How the values on a value axis are written; the chart's `format`, shortened, by default. */
  format?: ChartFormat
  /** How the categories on a category axis are written; the chart's `categoryFormat` by default. */
  categoryFormat?: (value: unknown) => string
  /** The axis's title, such as its unit; what it measures, where the chart says, by default. */
  label?: ReactNode
}

type AxisSide = 'start' | 'end' | 'top' | 'bottom'

/**
 * The axis beside the plot: the values of upright bars, or the categories of
 * lying ones. At the reading start, or with `side='end'` at the end.
 */
function ChartYAxis({
  side = 'start',
  axis = VALUE_AXIS,
  format,
  categoryFormat,
  marks,
  ...props
}: AxisProps & {
  side?: 'start' | 'end'
  /** The value axis it shows, by the id series name in the config; the chart's own by default. */
  axis?: string
  /** On a value axis, values it marks in its gutter. */
  marks?: readonly ChartAxisMark[]
}) {
  const { names } = useChartAxes()
  if (names.y === null)
    return <ValueAxis side={side} format={format} axis={axis} marks={marks} {...props} />
  categoriesOnly('ChartYAxis', axis, marks)
  // A grid of cells names its rows down the side, and lying bars their categories.
  return (
    <CategoryAxis
      side={side}
      names={names.y}
      categoryFormat={categoryFormat}
      {...props}
    />
  )
}

/** Throws for a value axis, or values to mark, given to an axis that shows something else, which would show none of it. */
function categoriesOnly(
  part: string,
  axis: ChartAxis,
  marks: readonly ChartAxisMark[] | undefined,
) {
  if (axis !== VALUE_AXIS) {
    throw new Error(
      `\`${part}\` shows no value axis here, so it can't show \`${axis}\`. Name it on the axis the values run along.`,
    )
  }
  if (marks?.length) {
    throw new Error(
      `\`${part}\` shows no values here, so it can't mark any. Give \`marks\` to the axis the values run along.`,
    )
  }
}

/**
 * The axis under the plot: the categories of upright bars, the values of
 * lying ones, or on a chart whose x is a value too, such as a scatter, its
 * x values. With `side='top'`, above it.
 */
function ChartXAxis({
  side = 'bottom',
  axis = VALUE_AXIS,
  format,
  categoryFormat,
  marks,
  ...props
}: AxisProps & {
  side?: 'top' | 'bottom'
  /** On lying bars, the value axis it shows, by the id series name in the config; the chart's own by default. */
  axis?: string
  /** On an axis of values, values it marks in its gutter. */
  marks?: readonly ChartAxisMark[]
}) {
  const { names, frame } = useChartAxes()
  const along = frame && (isNumberScale(frame.x.scale) ? 'number' : frame.x.scale.kind)
  // A scatter's x is values of its own, which marks may mark.
  if (along === 'number') categoriesOnly('ChartXAxis', axis, undefined)
  else if (along === 'time' || names.x !== null) categoriesOnly('ChartXAxis', axis, marks)
  if (along === 'time') {
    if (names.x === null) throw new Error('`TimeAxis` names the times along x.')
    return (
      <TimeAxis
        side={side}
        names={names.x}
        format={format}
        categoryFormat={categoryFormat}
        {...props}
      />
    )
  }
  if (along === 'number')
    return <ValueAxis side={side} format={format} axis='x' marks={marks} {...props} />
  if (names.x === null)
    return <ValueAxis side={side} format={format} axis={axis} marks={marks} {...props} />
  // A grid of cells names its columns along it, and upright bars their categories.
  return (
    <CategoryAxis
      side={side}
      names={names.x}
      categoryFormat={categoryFormat}
      {...props}
    />
  )
}

const axisArea = {
  start: '[grid-area:start-axis]',
  end: '[grid-area:end-axis]',
  top: '[grid-area:top-axis]',
  bottom: '[grid-area:bottom-axis]',
} as const

/** An axis's frame: its area, and its title before or after the ticks. */
function AxisFrame({
  side,
  label,
  slot,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  side: AxisSide
  label?: ReactNode
  slot: string
}) {
  const { direction } = useChartRootValue()
  const across = side === 'start' || side === 'end'
  const title = label && (
    <span
      className={cn(
        'text-muted-foreground shrink-0 truncate font-medium',
        // Reads upwards with no rotation where the browser can, so it renders as sharply as the
        // ticks; a turned title is drawn softer, on Windows above all.
        across
          ? 'self-center [writing-mode:vertical-rl] rotate-180 supports-[writing-mode:sideways-lr]:[writing-mode:sideways-lr] supports-[writing-mode:sideways-lr]:rotate-none'
          : 'self-center',
      )}
    >
      {label}
    </span>
  )
  return (
    <div
      data-slot={slot}
      data-side={side}
      className={cn(
        'flex min-h-0 min-w-0 select-none',
        across ? 'flex-row gap-1' : 'flex-col gap-0.5',
        // While the chart scrolls sideways, an axis down a side stays in view over the marks
        // passing under it, on the colour behind the chart, at the width of its names (each
        // capped), which the plot's least width would otherwise squeeze out.
        across &&
          'group-data-scrolls/chart:sticky group-data-scrolls/chart:z-40 group-data-scroller/chart:min-w-max group-data-scrolls/chart:bg-(--chart-surface,var(--card))',
        across && stickTo(side, direction),
        axisArea[side],
        className,
      )}
      {...props}
    >
      {(side === 'start' || side === 'top') && title}
      {children}
      {(side === 'end' || side === 'bottom') && title}
    </div>
  )
}

/** A value an axis marks in its gutter, such as the highest and lowest of a range. */
interface ChartAxisMark {
  value: number
}

function ValueAxis({
  side,
  format,
  axis = VALUE_AXIS,
  marks = NO_MARKS,
  label,
  className,
  ...props
}: AxisProps & {
  side: AxisSide
  axis?: ChartAxis
  marks?: readonly ChartAxisMark[]
}) {
  const chart = useChartRootValue()
  const axes = useChartAxes()
  const { markerOf, locale, status, direction, textWidth } = chart
  const id = useId()
  const chartFrame = framed(axes, 'ValueAxis')
  const frame = numberAxis({ frame: chartFrame }, axis)
  const across = side === 'start' || side === 'end'
  const ladder = frame && tickLadder(frame.scale, tickSpacing[across ? 'y' : 'x'])
  // The axis's own format, shortened, or the chart's.
  const own = frame?.format ?? chart.format
  const write = formatterOf(
    locale,
    format ??
      (axes.percent && axis === VALUE_AXIS
        ? { style: 'percent' }
        : shortFormat(own, ladder?.ticks)),
  )
  const all = useTicks(frame?.scale ?? null, ladder?.ticks, write)
  if (!frame || !ladder) {
    throw new Error(
      `The chart has no value axis \`${axis}\`: no series in its config names it.`,
    )
  }
  const { scale, previous } = frame
  const layer = useRef<HTMLSpanElement>(null)
  // Beside another value axis over the same part of the plot, one that holds a single series is
  // titled with it and its key, so which axis reads which series never rests on colour. Axes in
  // bands apart read apart by where they draw.
  const onAxis = chart.series.filter((key) => chartFrame.axisOf(key) === axis)
  const band = chartFrame.y[axis]?.scale.band
  const shared =
    band !== undefined &&
    Object.entries(chartFrame.y).some(
      ([name, other]) =>
        name !== axis && other.scale.band[0] < band[1] && band[0] < other.scale.band[1],
    )
  // An axis whose series are all hidden reads nothing, so its ticks fade until one shows again.
  const reads = axis === 'x' || onAxis.some((key) => !chart.hidden.includes(key))
  const ticks = status === 'ready' && reads ? all : []
  const keyed = axis !== 'x' && shared && onAxis.length === 1 ? onAxis[0] : undefined
  const title = label ?? frame.label ?? (keyed && (chart.config[keyed]?.label ?? keyed))
  // A mark is one value, so it reads as exactly as the tooltip writes it, never shortened.
  const writeMark = formatterOf(
    locale,
    format ?? (axes.percent && axis === VALUE_AXIS ? { style: 'percent' } : own),
  )
  const [low, high] = scale.domain
  const marked = marks.flatMap((mark, at) =>
    mark.value >= Math.min(low, high) && mark.value <= Math.max(low, high)
      ? [{ at, value: mark.value, text: writeMark(mark.value) }]
      : [],
  )
  const texts = [
    ...ticks.flatMap((tick) => (tick.leaving ? [] : [tick.text])),
    ...marked.map((mark) => mark.text),
  ]
  const line = across ? 'y' : 'x'
  // A tick's label hides while a mark's would meet it: one line of text and a gap apart up the
  // axis, and a gap between their held boxes along it.
  const markText = new Map(marked.map((mark) => [mark.value, mark.text]))
  const clearance = markClearance(
    scale,
    ladder.ticks,
    marked.map((mark) => mark.value),
    across
      ? {
          tick: () => MARK_LINE,
          mark: () => MARK_LINE,
          gap: MARK_GAP_UPRIGHT,
          held: false,
        }
      : {
          tick: (tick) => textWidth(write(tick)),
          mark: (mark) => textWidth(markText.get(mark) ?? ''),
          gap: MARK_GAP_ACROSS,
          held: true,
        },
    axes.inset,
  )
  return (
    <AxisFrame
      side={side}
      label={
        keyed && title ? (
          <span className='inline-flex items-center gap-1.5'>
            <SeriesKey
              series={keyed}
              slot={chart.series.indexOf(keyed)}
              pattern={chart.patternOf(keyed)}
              color={keyColor(chart, keyed)}
              marker={markerOf(keyed) ?? undefined}
            />
            {title}
          </span>
        ) : (
          title
        )
      }
      slot='chart-value-axis'
      aria-hidden
      className={className}
      {...props}
    >
      <div
        className={cn(
          'text-muted-foreground relative grid flex-1 tabular-nums',
          side === 'start' && 'pe-2',
          side === 'end' && 'ps-2',
          side === 'bottom' && 'pt-1.5',
          side === 'top' && 'pb-1.5',
        )}
      >
        {/* The widest value holds the axis open; the ticks themselves are placed. */}
        <span className='invisible col-start-1 row-start-1 grid'>
          {texts.map((text, at) => (
            // oxlint-disable-next-line react/no-array-index-key -- ticks repeat no text
            <span key={at} className='col-start-1 row-start-1 whitespace-nowrap'>
              {text}
            </span>
          ))}
        </span>
        <span ref={layer} data-ticks={id} className={axisLayerClassName}>
          {status === 'ready' && (
            <TickSteps
              id={id}
              ladder={ladder}
              before={tickLadder(previous, tickSpacing[line])}
              line={line}
            />
          )}
          {status === 'ready' && (
            <MarkClearance id={id} clearance={clearance} line={line} />
          )}
          {ticks.map(({ value: tick, text, leaving }) => (
            <span
              key={tick}
              data-leaving={leaving ? '' : undefined}
              data-tick={tick}
              className={cn(tickMove, slideLine[across ? 'y' : 'x'])}
              style={axisSlide(
                across ? 'y' : 'x',
                scale.place(tick),
                previous.place(tick),
                direction,
              )}
            >
              <span
                {...axisLabel(side, scale.place(tick), previous.place(tick), direction)}
              >
                <bdi>{text}</bdi>
              </span>
            </span>
          ))}
          {status === 'ready' &&
            marked.map((mark) => (
              <span
                // A mark keeps its place in `marks`, so a new value glides to where it goes.
                // oxlint-disable-next-line react/no-array-index-key -- marks are told apart by their place in the list
                key={mark.at}
                data-mark={mark.value}
                data-leaving={reads ? undefined : ''}
                className={cn(tickMove, slideLine[line])}
                style={axisSlide(
                  line,
                  scale.place(mark.value),
                  scale.place(mark.value),
                  direction,
                )}
              >
                <span
                  className={cn(
                    'bg-muted-foreground/50 absolute forced-colors:bg-[GrayText]',
                    side === 'start' && 'end-0 top-0 h-px w-1.5',
                    side === 'end' && 'start-0 top-0 h-px w-1.5',
                    side === 'bottom' && 'top-0 left-0 h-1 w-px',
                    side === 'top' && 'bottom-0 left-0 h-1 w-px',
                  )}
                />
                <span
                  {...axisLabel(
                    side,
                    scale.place(mark.value),
                    scale.place(mark.value),
                    direction,
                    'text-muted-foreground',
                  )}
                >
                  <bdi>{mark.text}</bdi>
                </span>
              </span>
            ))}
        </span>
      </div>
    </AxisFrame>
  )
}

const NO_MARKS: readonly ChartAxisMark[] = []

/** A line of an axis's text, and the least room, in px, between a tick's label and a mark's: up the axis, and along it. */
const MARK_LINE = 16
const MARK_GAP_UPRIGHT = 4
const MARK_GAP_ACROSS = 8

/**
 * A value axis's label, a tick's or a mark's, on the line `axisSlide` puts
 * at `place` from `from`: beside the plot centred on it, or under or over
 * the plot centred on it but held from passing the plot's far edge, so a
 * label at the end stops there rather than hanging out of the chart. The hold slides
 * with the line, on the same role.
 */
function axisLabel(
  side: AxisSide,
  place: number,
  from: number,
  direction: ReadingDirection,
  className?: string,
): { className: string; style?: CSSProperties } {
  const base = cn('absolute whitespace-nowrap', className)
  if (side === 'start') return { className: cn(base, 'end-2 top-0 -translate-y-1/2') }
  if (side === 'end') return { className: cn(base, 'start-2 top-0 -translate-y-1/2') }
  return {
    className: cn(
      base,
      labelHold,
      side === 'bottom' ? 'top-0 left-0' : 'bottom-0 left-0',
    ),
    style: {
      '--hold-to': heldAt(place, direction),
      '--hold-from': heldAt(from, direction),
    } as CSSProperties,
  }
}

/**
 * The `translate` that centres a label on its line at `place` but keeps it
 * from passing the plot's far edge, out of the chart. At the start it stays
 * centred, under its gridline, over the axis's gutter.
 */
function heldAt(place: number, direction: ReadingDirection) {
  const at = plotOffset(direction === 'rtl' ? 1 - place : place, 'cqw')
  return direction === 'rtl'
    ? `max(-50%, calc(-1 * ${at})) 0`
    : `min(-50%, calc(100cqw - ${at} - 100%)) 0`
}

/** A label's hold, moving with `tickMove`'s slide on `layout`; under reduced motion it moves at once. */
const labelHold =
  '[translate:var(--hold-to)] transition-none group-data-mounted/chart:transition-[translate] duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-mounted/chart:starting:[translate:var(--hold-from)] motion-reduce:group-data-mounted/chart:transition-none'

/**
 * Hides each tick's label while the plot is shorter than `clearance` says,
 * where a mark's would meet it, by container queries, so it is right from
 * the first paint.
 */
function MarkClearance({
  id,
  clearance,
  line,
}: {
  id: string
  clearance: ReadonlyMap<number, number>
  line: 'x' | 'y'
}) {
  const size = line === 'y' ? 'height' : 'width'
  const rules = [...clearance].map(([tick, below]) => {
    const selector = `[data-ticks='${id}'] [data-tick='${tick}'] { opacity: 0 }`
    return Number.isFinite(below)
      ? `@container (${size} < ${below}px) { ${selector} }`
      : selector
  })
  if (rules.length === 0) return null
  // oxlint-disable-next-line react/no-danger -- the rules are worked out from the chart's own ticks and marks
  return <style dangerouslySetInnerHTML={{ __html: rules.join(' ') }} />
}

/** How long an axis is, in px, from the first layout on; 0 before it. */
function useAxisLength(ref: RefObject<HTMLElement | null>, size: 'width' | 'height') {
  const [length, setLength] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setLength(entry.contentRect[size])
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, size])
  return length
}

/** An axis's pill, and what sends it to a name, or away with none. */
function usePill() {
  const { direction } = useChartRootValue()
  const highlight = useRef<Highlight | null>(null)
  const pill = useCallback((element: HTMLSpanElement | null) => {
    if (!element) return undefined
    const created = createHighlight(element)
    highlight.current = created
    return () => {
      created.stop()
      highlight.current = null
    }
  }, [])
  const placedIn = useRef(direction)
  const send = useCallback(
    (item: HTMLElement | null) => {
      // The page's direction read after the first paint moves every name: the pill goes with it at once.
      if (placedIn.current !== direction && item) highlight.current?.jump(item)
      else highlight.current?.move(item)
      placedIn.current = direction
    },
    [direction],
  )
  return { pill, send }
}

const pillClassName = cn(
  highlightClassName,
  litNameClassName,
  'z-10',
  // A pick in place before the chart has mounted, such as on an axis that changes side as the page loads, is there at once.
  'not-group-data-mounted/chart:transition-none!',
)

/**
 * The pill under a plot that names the row lit, `lit` by its key, gliding
 * from one to the next. `nameAt` gives a row's words and its place along the
 * axis from the physical left, or null for one it doesn't show.
 */
function AxisPill({
  lit,
  nameAt,
  length,
  shift = 0,
  view,
  className,
}: {
  lit: string | null
  nameAt: (key: string) => { place: number; text: string } | null
  length: number
  /** On a live plot, where the axis as it shows now starts in its layer, from the physical left. */
  shift?: number
  view: ViewSpan
  /** How far down its name sits, as the axis's own do. */
  className?: string
}) {
  const { live } = framed(useChartAxes(), 'AxisPill')
  const target = useRef<HTMLSpanElement>(null)
  const { pill, send } = usePill()
  // The name it shows: the one lit, kept once nothing is lit so the pill fades over it.
  // Only one, since two names close together would overlap inside the pill.
  const [named, setNamed] = useState<string | null>(null)
  if (lit !== null && named !== lit) setNamed(lit)
  useEffect(() => {
    send(lit === null ? null : target.current)
  }, [send, lit, length, view.start, view.end])
  const shown = named === null ? null : nameAt(named)
  const name = (copy: boolean) => {
    // Where the name's box starts: the layer's start, or the pill's, which sits where the axis
    // shows now.
    const origin = copy ? shift : 0
    const from = shift - origin
    return (
      shown && (
        <span className={axisLayerClassName}>
          <span
            key={named}
            ref={copy ? undefined : target}
            dir='auto'
            className={cn(
              'absolute top-0 left-0 rounded-(--control-radius-xs) px-1.5 py-0.5 whitespace-nowrap',
              className,
              // On the axis, the name is the pill's place; only the pill's copy shows it.
              !copy && 'opacity-0',
            )}
            // Kept inside the axis as it shows now: on a live plot, the stretch the layer has moved to.
            style={{
              translate: `clamp(${from * 100}cqw, ${(shown.place - origin) * 100}cqw - 50%, ${(1 + from) * 100}cqw - 100%) 0`,
            }}
          >
            {shown.text}
          </span>
        </span>
      )
    )
  }
  return (
    <>
      {name(false)}
      <span
        ref={pill}
        data-slot='chart-category-pill'
        className={pillClassName}
        // On a live plot, over the stretch of its layer the axis shows now, as its name is, so
        // the name is never cut at the layer's own end.
        style={live ? { translate: `${shift * 100}cqw 0` } : undefined}
      >
        {name(true)}
      </span>
    </>
  )
}

/** A tick's label on an axis of times, by its place from the reading start: along the axis, or along the whole period on a chart that shows a range. */
interface TimeLabel {
  tick: number
  text: string
  place: number
  /** Where it stood before the data changed. */
  from: number
  /** Past the axis's range now, and fading. */
  leaving: boolean
  /** Stepping aside for the pill. */
  covered: boolean
}

/**
 * The labels of an axis of times, each centred on its time but held inside
 * the plot. On a chart that shows a range they stand in its layer, which a
 * drag moves under the plot, and go past the edge once their time has. On a
 * live plot they scroll past its ends, and are held inside while it rests.
 */
function TimeLabels({ labels }: { labels: readonly TimeLabel[] }) {
  const { direction } = useChartRootValue()
  const frame = framed(useChartAxes(), 'TimeLabels')
  const { live, range, view, across } = frame
  return (
    <ChartRangeLayer frame={frame} direction={direction} reach='room' pins>
      {labels.map(({ tick, text, place, from, leaving, covered }) => {
        const pinned = range && pinnedAt(place, view, direction)
        // One that leaves stays kept inside the axis as it was, rather than jumping to where its
        // place past the end would keep it.
        const kept = leaving ? from : place
        const at = direction === 'rtl' ? 1 - kept : kept
        const isScrolling = live && (live.rest === null || !isOnAxis(place - live.rest))
        // Where the axis starts in the layer, from the physical left.
        const start = direction === 'rtl' ? -(live?.rest ?? 0) : (live?.rest ?? 0)
        return (
          <span
            key={tick}
            data-leaving={leaving ? '' : undefined}
            data-tick={tick}
            data-covered={covered ? '' : undefined}
            className={cn(
              tickMove,
              range ? 'absolute inset-0' : slideLine.x,
              'data-covered:opacity-0',
              live &&
                'group-data-mounted/chart:transition-opacity duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)',
            )}
            style={axisSlide('x', place, from, direction, across)}
          >
            <span
              dir='auto'
              data-pin={pinned?.['data-pin']}
              className={cn(
                'absolute top-0 left-0 mt-1 py-0.5 whitespace-nowrap',
                range
                  ? pinnedClassName
                  : 'transition-none group-data-mounted/chart:transition-[translate] duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:group-data-mounted/chart:transition-none',
              )}
              // A tick near either end stays in view, and reaching an end or leaving it, it eases
              // there as it slides. Scrolling past on a live plot, it stays centred.
              style={
                pinned?.style ?? {
                  translate: isScrolling
                    ? '-50% 0'
                    : `clamp(${(start - at) * 100}cqw, -50%, ${(1 + start - at) * 100}cqw - 100%) 0`,
                }
              }
            >
              {text}
            </span>
          </span>
        )
      })}
    </ChartRangeLayer>
  )
}

/** The least room between two tick labels on an axis of times, in px. */
const TIME_TICK_GAP = 16

/**
 * The axis under a plot whose x is times: ticks on the calendar's
 * boundaries, as many as fit its width, each saying only what changed at it
 * (14:00, 17 Nov, Dec, 2027), which slide when the range changes. The
 * category axis's pill glides along it to the time under the pointer, the
 * focus or picked, naming it whole, while the ticks it would cover step
 * aside.
 */
function TimeAxis({
  side,
  names,
  format,
  categoryFormat,
  label,
  className,
  ...props
}: AxisProps & { side: 'top' | 'bottom'; names: AxisNames }) {
  const { locale, status, direction, textWidth } = useChartRootValue()
  const axes = useChartAxes()
  const chartFrame = framed(axes, 'TimeAxis')
  const frame = timeAxis({ frame: chartFrame })
  const own = format ?? frame?.format
  const zone = frame?.scale.timeZone ?? 'UTC'
  const write =
    typeof own === 'function'
      ? own
      : (time: number) => timeTickLabel(time, locale, zone, frame?.scale.boundaryAt(time))
  const tickWidth = (tick: number) => textWidth(write(tick))
  const { range, view } = chartFrame
  const ladder = frame && timeLadder(frame.scale, tickWidth, TIME_TICK_GAP, view)
  const all = useTicks(frame?.scale ?? null, ladder?.ticks, write)
  const { current, spotlit, format: categoryText } = useAxisNames(names)
  const litKey = spotlit === null ? null : (current[spotlit]?.key ?? null)
  const ref = useRef<HTMLDivElement>(null)
  const length = useAxisLength(ref, 'width')
  const axisId = useId()
  if (!frame || !ladder) throw new Error('`TimeAxis` goes on a chart whose x is times.')
  const { scale } = frame
  // A window of time scrolls by its layer: a tick stays where its time is, with nothing to
  // slide, and goes past the axis's ends rather than being kept inside them.
  const live = chartFrame.live
  const previous = live ? scale : frame.previous
  // How far the layer has moved, which a held plot shows still, as the lit name is shown.
  const along = live ? (live.rest ?? live.offset()) : 0
  const writeName = categoryFormat ?? categoryText
  const physical = (place: number) => (direction === 'rtl' ? 1 - place : place)
  // A place on the axis as it shows now, where the layer has moved to.
  const shift = direction === 'rtl' ? -along : along
  const ticks = status === 'ready' ? all : []
  // The name of a row in view, where the axis shows it.
  const nameAt = (key: string) => {
    const name = current.find((category) => category.key === key)
    return name && name.index >= view.first && name.index <= view.last
      ? {
          place: physical(placeInView(bandCentre(name.band), view)),
          text: writeName(name.value),
        }
      : null
  }
  const lit = litKey === null ? null : nameAt(litKey)
  // The ticks the pill would cover, kept inside the axis as its names are.
  const litBox =
    lit && length > 0
      ? labelBox(lit.place - shift, textWidth(lit.text) + 12, length)
      : null
  // The ticks a live plot at rest shows whole: all those on the axis until it is measured.
  const restingTicks = (rest: number): ReadonlySet<number> => {
    const step =
      length > 0 ? ladder.steps.find(({ to }) => to === null || length < to) : null
    const onAxis = (step?.shown ?? ladder.ticks).map((tick) => ({
      tick,
      centre: scale.place(tick) - rest,
      width: tickWidth(tick),
    }))
    const shown = step ? restingLabels(onAxis, length, TIME_TICK_GAP) : null
    return new Set(
      onAxis
        .filter(({ centre }, at) => shown?.[at] ?? isOnAxis(centre))
        .map(({ tick }) => tick),
    )
  }
  const tickBox = (tick: number): readonly [number, number] => {
    const place = physical(placeInView(scale.place(tick), view)) - shift
    if (!live || live.rest !== null) return labelBox(place, tickWidth(tick), length)
    const centre = place * length
    return [centre - tickWidth(tick) / 2, centre + tickWidth(tick) / 2]
  }
  const resting = live && live.rest !== null ? restingTicks(live.rest) : null
  const covered = (tick: number) =>
    (resting !== null && !resting.has(tick)) ||
    (litBox !== null && labelsMeet(tickBox(tick), litBox, LABEL_GAP))
  return (
    <AxisFrame
      side={side}
      label={label ?? frame.label}
      slot='chart-time-axis'
      aria-hidden
      className={className}
      {...props}
    >
      <div
        ref={ref}
        data-axis={axisId}
        className={cn(
          'text-muted-foreground relative min-h-0 min-w-0 flex-1 tabular-nums [container-type:inline-size]',
          side === 'bottom' && 'pt-1',
          side === 'top' && 'pb-1',
        )}
      >
        {/* One name's height under the plot, before any tick is placed. */}
        <span className='invisible mt-1 block py-0.5'>&nbsp;</span>
        <ChartLiveLayer live={live} direction={direction} fade='moving'>
          <span data-ticks={axisId} className={axisLayerClassName}>
            {status === 'ready' && (
              <TickSteps
                id={axisId}
                ladder={ladder}
                before={range ? ladder : timeLadder(previous, tickWidth, TIME_TICK_GAP)}
                line='x'
              />
            )}
            <TimeLabels
              labels={ticks.map(({ value: tick, text, leaving }) => ({
                tick,
                text,
                leaving,
                covered: !leaving && covered(tick),
                place: scale.place(tick),
                from: previous.place(tick),
              }))}
            />
          </span>
        </ChartLiveLayer>
        <ChartLiveLayer live={live} direction={direction} fade='moving'>
          <AxisPill
            lit={lit && litKey}
            nameAt={nameAt}
            length={length}
            shift={shift}
            view={view}
            className='mt-1'
          />
        </ChartLiveLayer>
      </div>
    </AxisFrame>
  )
}

/** A label is never squeezed narrower than this, in px: below it, labels are skipped instead. */
const MIN_LABEL = 44

/** Past this many categories, labels are skipped rather than cut short, as dates always are. */
const MANY_CATEGORIES = 12

/** The room between two names on the axis, in px. */
const LABEL_GAP = 6

/**
 * The category axis. Each category's name sits under it; in a long run,
 * such as days, every few. A pill glides along the axis to the name of the
 * category under the pointer, or the one picked, which shows whole while
 * the names it would land on step aside. On a chart that shows a range, the
 * names stand in its layer, every few counted from the first of them all,
 * so the same ones show as the range slides.
 */
function CategoryAxis({
  side,
  names: axisNamesOf,
  categoryFormat,
  label,
  className,
  ...props
}: AxisProps & { side: AxisSide; names: AxisNames }) {
  const { direction, status, textWidth } = useChartRootValue()
  const across = side === 'start' || side === 'end'
  const { all, current, spotlit, active, format, keepInside, standing } =
    useAxisNames(axisNamesOf)
  const { frame } = useChartAxes()
  const range = frame?.range ?? null
  const view = frame?.view ?? wholeView(current.length)
  const ref = useRef<HTMLDivElement>(null)
  const names = useRef(new Map<string, HTMLElement>())
  const length = useAxisLength(ref, across ? 'height' : 'width')
  // The names move only once they have been drawn where the measured axis puts them, so
  // nothing fades or slides in on load.
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    if (settled || length === 0) return
    const frame = requestAnimationFrame(() => setSettled(true))
    return () => cancelAnimationFrame(frame)
  }, [settled, length])
  const { pill, send } = usePill()
  useEffect(() => {
    const key = spotlit === null ? undefined : current[spotlit]?.key
    send(key === undefined ? null : (names.current.get(key) ?? null))
  }, [send, spotlit, current, length])
  const write = categoryFormat ?? format
  // A name that leaves keeps the words it was written with: the format may now be for other
  // values, such as hours after days, and can't write the old ones.
  const inView = current.slice(view.first, view.last + 1)
  const writtenNow = inView.map((name) => ({
    ...name,
    text: write(name.value),
  }))
  const leaving = useLeaving(useChartMoves(), writtenNow, keyOfName, {
    fades: true,
  })
  const written = new Map(
    [...leaving, ...writtenNow].map((name) => [name.key, name.text]),
  )
  const nameOf = (name: ChartAxisName) => written.get(name.key) ?? ''
  // How wide a name is with its padding, measured in the chart's font.
  const nameLength = (name: ChartAxisName) => textWidth(write(name.value)) + 12
  // A few categories each keep a name, cut short if they must; a long run, or dates, which
  // say nothing cut short, show every few in full instead, as far apart as the longest of
  // them all, in view or not, so the stride holds as a range slides.
  const isCut =
    inView.length <= MANY_CATEGORIES &&
    !inView.every(
      // A bare number is as likely an id or a rating as a time.
      ({ value }) => typeof value !== 'number' && readTime(value) !== null,
    )
  const longest = isCut ? MIN_LABEL : Math.max(MIN_LABEL, ...current.map(nameLength))
  // In the data's order, so no name's element moves in the page, which would make it jump.
  const drawn = range
    ? [...writtenNow, ...leaving.map((name) => ({ ...name, leaving: true }))].sort(
        (a, b) => a.index - b.index,
      )
    : all
  const shown = status === 'loading' ? [] : drawn
  const centreOf = (name: ChartAxisName) => {
    const band = bandInView(name.band, view)
    return (
      (across ? band.start : physicalStart(band, 'inline', direction)) + band.size / 2
    )
  }
  const axisNamed = inView.map((category) => ({
    centre: centreOf(category),
    width: nameLength(category),
  }))
  const spacing = {
    minLength: longest + LABEL_GAP,
    gap: LABEL_GAP,
    first: isWhole(view) ? null : view.first,
  }
  // A name's place among those in view, by its place among them all.
  const inViewAt = (place: number | null) =>
    place === null || place < view.first || place > view.last ? null : place - view.first
  const roomFor = (lit: number | null) =>
    across || length === 0
      ? { room: 0, skipped: new Set<number>() }
      : axisNames(axisNamed, length, {
          ...spacing,
          lit,
          standing: standing(length),
        })
  // Only a name under the pointer or the focus shows whole, and the names it would land on
  // step aside; a picked one keeps its room, so its neighbours keep theirs while it stays
  // picked, unless the axis skips it. A range's pill shows every name whole.
  const spotlitInView = inViewAt(spotlit)
  const resting = range ? null : roomFor(inViewAt(active))
  const isRoomKept =
    resting !== null && (spotlitInView === null || !resting.skipped.has(spotlitInView))
  const whole = isRoomKept ? active : spotlit
  const { room, skipped } = isRoomKept ? resting : roomFor(spotlitInView)
  const litInView = inView[spotlitInView ?? -1]
  const axisId = useId()
  // Down the side, the name the pill marks shows whole, a picked one at rest included.
  const marked = spotlit === null ? null : (current[spotlit]?.index ?? null)
  const acrossLit = active ?? marked

  // Centred on its category, but kept inside the axis, so a whole name at either end stays in
  // view and inside the pill. Beside the plot, it sits against it. A grid's rows are each a
  // name's height or more, so each centres on its row, and names that `AcrossAxisNames` spaces
  // never meet at the ends.
  const placeOf = (name: ChartAxisName) => {
    const centre = `${centreOf(name) * 100}`
    if (across) {
      const beside =
        (side === 'start') === (direction === 'ltr')
          ? 'calc(100cqw - 100% - 0.125rem)'
          : '0.125rem'
      return {
        translate: `${beside} ${keepInside ? `clamp(0px, ${centre}cqh - 50%, 100cqh - 100%)` : `calc(${centre}cqh - 50%)`}`,
      }
    }
    return range
      ? pinnedAt(bandCentre(name.band), view, direction).style
      : {
          // `--axis-inset` keeps the names off the edge of a card whose chart runs to it.
          translate: `clamp(var(--axis-inset, 0px), ${centre}cqw - 50%, 100cqw - 100% - var(--axis-inset, 0px)) 0`,
        }
  }

  // The names, drawn twice: once on the axis, and once in the pill's colours inside the pill,
  // which shows only the part under it, so the name it slides onto reads in its colours. A
  // range's move under the pill, so there it shows the lit one alone (`AxisPill`).
  const drawNames = (copy: boolean) =>
    shown.map((category) => {
      const isLit = (across ? acrossLit : whole) === category.index && !category.leaving
      const isSkipped =
        !across && !isLit && !category.leaving && skipped.has(category.index - view.first)
      const place = bandCentre(category.band)
      const name = (
        <span
          key={category.key}
          // A skipped name is hidden, so a drag has nothing to hold inside the plot.
          data-pin={range && !isSkipped ? place : undefined}
          ref={
            copy
              ? undefined
              : (element) => {
                  if (element && !category.leaving) {
                    names.current.set(category.key, element)
                    return () => {
                      if (names.current.get(category.key) === element)
                        names.current.delete(category.key)
                    }
                  }
                  return undefined
                }
          }
          data-leaving={category.leaving ? '' : undefined}
          data-name={category.index}
          data-active={isLit ? '' : undefined}
          // A date or a name with digits reads in its own order whatever the page's direction.
          dir='auto'
          className={cn(
            // One element both slides and is the name, so the pill finds where it is going. It
            // moves only once the chart has painted and the axis is measured, so nothing fades in
            // on load.
            'absolute top-0 left-0 truncate px-1.5 py-0.5',
            !range &&
              'rounded-(--control-radius-xs) transition-none duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-leaving:opacity-0',
            settled &&
              !range &&
              'transition-[translate,opacity] duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-mounted/chart:starting:opacity-0 motion-reduce:transition-opacity',
            across ? 'max-w-[calc(100%-0.125rem)]' : 'text-center',
            side === 'bottom' && 'mt-1',
            range ? pinnedClassName : isSkipped && 'opacity-0',
          )}
          style={
            {
              // Its place, which `UnmeasuredAxisNames` picks names by.
              '--axis-name': category.index,
              ...placeOf(category),
              // Before the axis is measured, `UnmeasuredAxisNames` gives the room.
              maxWidth: across || isLit || length === 0 ? undefined : `${room}px`,
            } as CSSProperties
          }
        >
          {nameOf(category)}
        </span>
      )
      if (!range) return name
      // On its place in the range's layer, and out of the pill's way.
      return (
        <span
          key={category.key}
          data-leaving={category.leaving ? '' : undefined}
          data-covered={
            isSkipped || (!category.leaving && category.key === litInView?.key)
              ? ''
              : undefined
          }
          className={cn(tickMove, 'absolute inset-0 data-covered:opacity-0')}
          style={axisSlide('x', place, place, direction, frame?.across)}
        >
          {name}
        </span>
      )
    })

  return (
    <AxisFrame
      side={side}
      label={label}
      slot='chart-category-axis'
      aria-hidden
      className={className}
      {...props}
    >
      <div
        ref={ref}
        data-axis={axisId}
        // The name the pill marks, which `AcrossAxisNames` keeps whole.
        style={
          across ? ({ '--axis-lit': acrossLit ?? -1e3 } as CSSProperties) : undefined
        }
        className={cn(
          'text-muted-foreground relative min-h-0 min-w-0 flex-1',
          across ? 'grid max-w-[40cqw]' : '[container-type:inline-size]',
          side === 'start' && 'pe-1.5',
          side === 'end' && 'ps-1.5',
          side === 'bottom' && 'pt-1',
          side === 'top' && 'pb-1',
        )}
      >
        {across && (
          // The longest name holds the axis open, up to its cap; the names themselves are placed.
          <span className='invisible col-start-1 row-start-1 grid'>
            {shown.map((category) => (
              <span
                key={category.key}
                className='col-start-1 row-start-1 truncate px-1.5'
              >
                {nameOf(category)}
              </span>
            ))}
          </span>
        )}
        {across && <AcrossAxisNames id={axisId} count={current.length} />}
        {!across && length === 0 && (
          <UnmeasuredAxisNames
            id={axisId}
            names={axisNamed}
            {...spacing}
            standing={standing}
            cut={isCut}
          />
        )}
        {/* One name's height under the plot, before any name is placed. */}
        {!across && <span className='invisible block py-0.5'>&nbsp;</span>}
        {range ? (
          <>
            <span className={axisLayerClassName}>
              <ChartRangeLayer
                frame={{ range, view }}
                direction={direction}
                reach='room'
                pins
              >
                {drawNames(false)}
              </ChartRangeLayer>
            </span>
            <AxisPill
              lit={litInView?.key ?? null}
              nameAt={(key) => {
                const name = inView.find((some) => some.key === key)
                return name ? { place: centreOf(name), text: nameOf(name) } : null
              }}
              length={length}
              view={view}
              className={cn(side === 'bottom' && 'mt-1')}
            />
          </>
        ) : (
          <>
            <span className={axisLayerClassName}>{drawNames(false)}</span>
            <span ref={pill} data-slot='chart-category-pill' className={pillClassName}>
              <span className={axisLayerClassName}>{drawNames(true)}</span>
            </span>
          </>
        )}
      </div>
    </AxisFrame>
  )
}

function keyOfName(name: { key: string }) {
  return name.key
}

/**
 * The names on an axis that names things, and which is under the pointer or
 * the focus (`active`) and which stays lit (`spotlit`), by place among the
 * names still in the data.
 */
function useAxisNames(names: AxisNames) {
  const { focus, spotlit } = useChartFocus()
  return {
    ...names,
    spotlit: spotlit === null ? null : names.nameOf(spotlit),
    active: focus === null ? null : names.nameOf(focus),
  }
}

/** How tall a name on an axis down the side is, with the room it keeps from the next, in px. */
const ACROSS_NAME = 18

/**
 * Every few names on an axis down the side, when its bands are shorter than
 * a name, such as a calendar's days: worked out by container queries on the
 * axis's height, so they are right from the first paint. The name the pill
 * marks shows whole, and those it would touch step aside.
 */
function AcrossAxisNames({ id, count }: { id: string; count: number }) {
  const scope = `[data-axis='${id}'] [data-name]:not([data-leaving])`
  const rules: string[] = []
  for (let every = 2; every <= count; every += 1) {
    // Below this height, each name's band times `every - 1` is shorter than a name.
    const below = (ACROSS_NAME * count) / (every - 1)
    const away =
      'max(var(--axis-name) - var(--axis-lit), var(--axis-lit) - var(--axis-name))'
    rules.push(
      `@container (height < ${below}px) { ${scope} { opacity: max(1 - min(1, ${away}), (1 - min(1, mod(var(--axis-name), ${every}))) * min(1, max(0, ${away} - ${every - 1}))) } }`,
    )
  }
  // `hidden`: ui-sdk's agent reads a row's words, a style's rules included (chart-root.tsx).
  // oxlint-disable-next-line react/no-danger -- the rules are worked out from the chart's own names
  return <style hidden dangerouslySetInnerHTML={{ __html: rules.join(' ') }} />
}

/**
 * The names a category axis shows before it is measured, as on the page's
 * first paint from the server: the same ones, with the same room, that
 * `axisNames` gives it once measured, worked out at widths `NAMES_SAMPLE` px
 * apart and picked by container queries on the axis's own width.
 */
function UnmeasuredAxisNames({
  id,
  names,
  minLength,
  gap,
  first = null,
  standing,
  cut,
}: {
  id: string
  names: readonly { centre: number; width: number }[]
  minLength: number
  gap: number
  /** The place among them all of the first name, on an axis that shows a range. */
  first?: number | null
  standing: AxisNames['standing']
  /** Whether a name is cut short to its room, as a few are, rather than shown whole. */
  cut: boolean
}) {
  const scope = `[data-axis='${id}'] [data-name]`
  const rules: string[] = []
  let run: { from: number; stride: AxisStride } | null = null
  const close = (to: number | null) => {
    if (!run) return
    const query = [
      run.from > NAMES_SAMPLE_FROM ? `(width >= ${run.from}px)` : '',
      to === null ? '' : `(width < ${to}px)`,
    ]
      .filter(Boolean)
      .join(' and ')
    // Every few show, by their place in `--axis-name`. A long run's names, and dates, show whole, as once measured; a few others are cut short if they must.
    const room = cut
      ? `; max-width: calc(100cqw * ${run.stride.every * namePitch(names)} - ${gap}px)`
      : ''
    const body = `${scope} { opacity: calc(1 - min(1, mod(var(--axis-name) - ${run.stride.from}, ${run.stride.every})))${room} }`
    rules.push(query ? `@container ${query} { ${body} }` : body)
  }
  for (
    let width = NAMES_SAMPLE_FROM;
    width <= NAMES_SAMPLE_UP_TO;
    width += NAMES_SAMPLE
  ) {
    // Each run of widths is laid out at its middle.
    const length = width + NAMES_SAMPLE / 2
    const { every, from } = axisNames(names, length, {
      minLength,
      gap,
      first,
      standing: standing(length),
    })
    if (run && run.stride.every === every && run.stride.from === from) continue
    close(width)
    run = { from: width, stride: { every, from } }
  }
  close(null)
  // `hidden`: ui-sdk's agent reads a row's words, a style's rules included (chart-root.tsx).
  // oxlint-disable-next-line react/no-danger -- the rules are worked out from the chart's own names
  return <style hidden dangerouslySetInnerHTML={{ __html: rules.join(' ') }} />
}

/** How far apart the widths `UnmeasuredAxisNames` works its names out at are, in px, and from and to where. */
const NAMES_SAMPLE = 4
const NAMES_SAMPLE_FROM = 120
const NAMES_SAMPLE_UP_TO = 2560

/** The value a reference line marks: worked out from the data, or the number given. */
function referenceValue(
  axes: ChartAxesValue,
  value: number | ChartSummary | undefined,
  axis: ChartAxis,
  scale: NumberScale,
) {
  const marked =
    value === undefined || typeof value === 'number'
      ? (value ?? null)
      : summaryOf(axes.summaryValues(axis), value)
  // A log axis holds no value at zero or below, so a reference there marks nothing.
  return scale.kind === 'log' && marked !== null && !(marked > 0) ? null : marked
}

/** The axis a reference's values are on: the chart's own value axis unless it names another. */
function referenceOn(axis: ChartAxis | undefined): ChartAxis {
  return axis ?? VALUE_AXIS
}

/**
 * The frame's axis a reference marks: `'x'` on a chart whose x is a
 * number, or the value axis named, which an x of categories means too.
 */
function referenceAxis(axes: ChartAxesValue, part: string, given: ChartAxis | undefined) {
  const chartFrame = framed(axes, part)
  const axis = referenceOn(given)
  const onX = axis === 'x' && isNumberScale(chartFrame.x.scale)
  const id = onX ? 'x' : axis === 'x' ? VALUE_AXIS : axis
  const frame = numberAxis({ frame: chartFrame }, id)
  if (!frame) {
    throw new Error(
      `The chart has no value axis \`${axis}\` for its reference: no series in its config names it.`,
    )
  }
  const { live, range, view, across } = chartFrame
  return { id, onX, live, range, view, across, ...frame }
}

/**
 * A label on a line across the page: centred on it, but held inside the
 * plot, so a line near either edge keeps its whole label in view. It slides
 * as the line does.
 */
const lineLabelAcross =
  'left-0 [translate:max(calc(-1*var(--line-x)),min(-50%,calc(100cqw-var(--line-x)-100%)))_0] transition-none group-data-mounted/chart:transition-[translate] duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:group-data-mounted/chart:transition-none'

// A label at the end of a line across the categories sits above the plot, in the
// room `LabelRoom` keeps there, where it never covers the first category's bar.
// `'start-above'` and `'end-above'` set it above a line across the values too, at that end.
const labelAbove = 'bottom-full mb-1'

/** Whether a label sits above its line, in the room `LabelRoom` keeps, rather than on it. */
function isAbove(position: ChartReferenceLabelPosition) {
  return position === 'start-above' || position === 'end-above'
}

/** Where a line across the values sets its label: on the line or above it, at its start or end. */
function labelOnLine(position: ChartReferenceLabelPosition) {
  const end = position === 'end' || position === 'end-above' ? 'end-0' : 'start-0'
  return isAbove(position) ? cn(end, labelAbove) : cn('top-0 -translate-y-1/2', end)
}

/** Where a line down the plot sets its label: above the plot, or at its foot for `'start'`. Its end is above the plot already. */
function labelOnDownLine(position: ChartReferenceLabelPosition, across: string) {
  return cn(across, position === 'start' ? 'bottom-0' : labelAbove)
}

function LabelRoom() {
  return <div aria-hidden className='h-5 [grid-area:top-axis]' />
}

function ReferenceLabel({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        'bg-background text-foreground absolute rounded-(--control-radius-xs) px-1 font-medium whitespace-nowrap ring-1 ring-foreground/15 tabular-nums',
        className,
      )}
    >
      <Swap>
        {/* Never a `<bdi>`: a label can be a row of parts, such as a name and its value, which a `<bdi>` would turn to its first letter's direction. */}
        <span className='[unicode-bidi:plaintext]'>{children}</span>
      </Swap>
    </span>
  )
}

/**
 * A line across the plot that marks `value`, such as a target, or one worked
 * out from the shown data (`'average'`, `'median'`, `'min'`, `'max'`), named
 * by `label` at the axis's end or start. The value axis reaches far enough to
 * show it, and it slides when the range changes. With `category` in place of
 * `value`, it marks that category instead, such as the day of a launch. With
 * `axis='x'`, on a chart whose x is a value too, such as a scatter, it marks
 * a value on the x axis.
 */
type ChartReferenceLineProps = Omit<ComponentProps<'div'>, 'children'> & {
  value?: number | ChartSummary
  /** The key of the category to mark, in place of a value. */
  category?: string
  /**
   * The axis `value` is on: the chart's value axis, another value axis by
   * the id its series name in the config, or `'x'` on a chart whose x is a
   * number too.
   */
  axis?: ChartAxis
  label?: ReactNode | ((value: number) => ReactNode)
  /**
   * Where the label sits: on the line at its `'start'` or `'end'`, or above
   * the line at that end, never on it, with `'start-above'` or `'end-above'`,
   * such as where a series passes under the line late in the range. A line
   * down the plot sets every label but `'start'` above the plot.
   */
  labelPosition?: ChartReferenceLabelPosition
}

type ChartReferenceLabelPosition = 'start' | 'end' | 'start-above' | 'end-above'

function ChartReferenceLine(props: ChartReferenceLineProps) {
  const {
    value,
    category,
    axis,
    label,
    labelPosition = 'end',
    className,
    ...rest
  } = props
  useDeclared('ChartReferenceLine', ChartReferenceLine.declare(props), cartesianSignature)
  const { direction, status } = useChartRootValue()
  const axes = useChartAxes()
  const { orientation } = axes
  const {
    id,
    onX,
    scale,
    previous,
    live: frameLive,
    range: frameRange,
    view,
    across,
  } = referenceAxis(axes, 'ChartReferenceLine', axis)
  const marked = referenceValue(axes, value, id, scale)
  // Which way the line runs: a value on an x axis, or a category along one, makes a line
  // down the plot, whose label sits above it.
  const along =
    category !== undefined
      ? orientation === 'vertical'
        ? 'x'
        : 'y'
      : onX || orientation === 'horizontal'
        ? 'x'
        : 'y'
  // The room stays while the chart loads or fails, so the plot keeps its size. A label above
  // a line across the values keeps it too, so a line at the top of the range has room for it.
  const room =
    label !== undefined &&
    (isAbove(labelPosition) || (labelPosition === 'end' && along === 'x')) ? (
      <LabelRoom />
    ) : null
  if (status !== 'ready') return room
  const named = typeof label === 'function' ? marked !== null && label(marked) : label
  // A line down a live plot scrolls with its rows, so its label centres on it rather than being
  // kept inside an axis that moves under it.
  const live = along === 'x' ? frameLive : null
  // Along a range too, its label held inside the plot while the line is in view.
  const range = along === 'x' ? frameRange : null
  const scrollWith = (node: ReactNode) => (
    <ChartLiveLayer live={live} direction={direction} reach='label' fade='ends'>
      <ChartRangeLayer frame={{ range, view }} direction={direction} reach='room' pins>
        {node}
      </ChartRangeLayer>
    </ChartLiveLayer>
  )
  const moves = live
    ? 'group-data-mounted/chart:transition-opacity duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)'
    : undefined
  const labelAcross = live
    ? 'left-0 [translate:-50%_0]'
    : range
      ? cn('left-0', pinnedClassName)
      : lineLabelAcross

  if (category !== undefined) {
    const at = axes.names[orientation === 'vertical' ? 'x' : 'y']?.current.find(
      (name) => name.key === category,
    )
    if (!at) return room
    // Across the value axis, at the category's centre.
    const line = along
    const centre =
      physicalStart(at.band, orientation === 'vertical' ? 'inline' : 'block', direction) +
      at.band.size / 2
    const place = line === 'x' ? (direction === 'rtl' ? 1 - centre : centre) : 1 - centre
    const pinned = range && pinnedAt(place, view, direction)
    return (
      <>
        {room}
        <div
          data-slot='chart-reference-line'
          className={cn(plotLayerClassName, 'z-15', className)}
          {...rest}
        >
          {scrollWith(
            <div
              data-pin={pinned?.['data-pin']}
              className={cn(
                tickMove,
                range ? 'absolute inset-0' : slideLine[line],
                moves,
              )}
              style={
                {
                  ...axisSlide(line, place, place, direction, across),
                  ...(pinned?.style ?? {
                    '--line-x': plotOffset(place, 'cqw'),
                  }),
                } as CSSProperties
              }
            >
              <div
                className={cn(
                  'border-foreground/60 absolute border-dashed forced-colors:border-[CanvasText]',
                  line === 'y' ? 'inset-x-0 top-0 border-t' : 'inset-y-0 left-0 border-l',
                )}
              />
              {named && (
                <ReferenceLabel
                  className={
                    line === 'x'
                      ? labelOnDownLine(labelPosition, labelAcross)
                      : labelOnLine(labelPosition)
                  }
                >
                  {named}
                </ReferenceLabel>
              )}
            </div>,
          )}
        </div>
      </>
    )
  }

  if (marked === null) return room
  const line = along
  return (
    <>
      {room}
      <div
        data-slot='chart-reference-line'
        className={cn(plotLayerClassName, 'z-15', className)}
        {...rest}
      >
        {scrollWith(
          <div
            className={cn(tickMove, slideLine[line], moves)}
            style={
              {
                ...axisSlide(
                  line,
                  scale.place(marked),
                  previous.place(marked),
                  direction,
                ),
                '--line-x': plotOffset(
                  direction === 'rtl' ? 1 - scale.place(marked) : scale.place(marked),
                  'cqw',
                ),
              } as CSSProperties
            }
          >
            <div
              className={cn(
                'border-foreground/60 absolute border-dashed forced-colors:border-[CanvasText]',
                line === 'y' ? 'inset-x-0 top-0 border-t' : 'inset-y-0 left-0 border-l',
              )}
            />
            {named && (
              <ReferenceLabel
                className={
                  line === 'y'
                    ? labelOnLine(labelPosition)
                    : labelOnDownLine(labelPosition, labelAcross)
                }
              >
                {named}
              </ReferenceLabel>
            )}
          </div>,
        )}
      </div>
    </>
  )
}

/**
 * A band across the plot from `from` to `to` on the value axis, such as a
 * goal range or what is normal, named by `label`. The value axis reaches far
 * enough to show it, and it moves with the range. With `axis='x'`, on a
 * chart whose x is a value too, such as a scatter, a band down the plot
 * between two x values.
 */
type ChartReferenceAreaProps = Omit<ComponentProps<'div'>, 'children'> & {
  from: number
  to: number
  /**
   * The axis `from` and `to` are on: the chart's value axis, another value
   * axis by the id its series name in the config, or `'x'` on a chart whose
   * x is a number too.
   */
  axis?: ChartAxis
  label?: ReactNode
}

function ChartReferenceArea(props: ChartReferenceAreaProps) {
  const { from, to, axis, label, className, ...rest } = props
  useDeclared('ChartReferenceArea', ChartReferenceArea.declare(props), cartesianSignature)
  const { direction, status } = useChartRootValue()
  const axes = useChartAxes()
  const { onX, scale } = referenceAxis(axes, 'ChartReferenceArea', axis)
  // A band on an x axis runs down the plot, as a lying bar chart's values do.
  const orientation = onX ? 'horizontal' : axes.orientation
  if (status !== 'ready') return null
  const low = scale.place(Math.min(from, to))
  const high = scale.place(Math.max(from, to))
  // Its edges as the plot's own places from the top, the left and the right.
  const top = plotOffset(1 - high, 'cqh')
  const bottom = `calc(100cqh - ${plotOffset(1 - low, 'cqh')})`
  const left = plotOffset(direction === 'rtl' ? 1 - high : low, 'cqw')
  const right = `calc(100cqw - ${plotOffset(direction === 'rtl' ? 1 - low : high, 'cqw')})`
  const clip =
    orientation === 'vertical'
      ? `inset(${top} 0 ${bottom} 0)`
      : `inset(0 ${right} 0 ${left})`
  return (
    <div
      data-slot='chart-reference-area'
      // Over the grid, which shows through its tint, so no grid line strikes through its label.
      className={cn(plotLayerClassName, 'z-1', className)}
      {...rest}
    >
      <div
        className='bg-foreground/5 dark:bg-foreground/8 absolute inset-0 duration-(--motion-layout-duration) ease-(--motion-layout-easing) [clip-path:var(--area-clip)] transition-none group-data-mounted/chart:transition-[clip-path] motion-reduce:group-data-mounted/chart:transition-none forced-colors:bg-[GrayText]!'
        style={{ '--area-clip': clip } as CSSProperties}
      />
      {label && (
        <span
          className='text-muted-foreground absolute end-1 top-1 font-medium whitespace-nowrap [translate:var(--area-label)] duration-(--motion-layout-duration) ease-(--motion-layout-easing) transition-none group-data-mounted/chart:transition-[translate] motion-reduce:group-data-mounted/chart:transition-none'
          style={
            {
              // At the band's far end: its top, or the end of a band down the plot.
              '--area-label':
                orientation === 'vertical'
                  ? `0 ${top}`
                  : direction === 'rtl'
                    ? `${left} 0`
                    : `calc(-1 * ${right}) 0`,
            } as CSSProperties
          }
        >
          {label}
        </span>
      )}
    </div>
  )
}

// The values a reference marks join its axis's range as the chart renders; one worked out
// from the data is in it already.
ChartReferenceLine.declare = ({
  value,
  category,
  axis,
}: ChartReferenceLineProps): ChartPartDeclaration => ({
  references:
    typeof value === 'number' && category === undefined
      ? [{ axis: referenceOn(axis), value }]
      : [],
})

ChartReferenceArea.declare = ({
  from,
  to,
  axis,
}: ChartReferenceAreaProps): ChartPartDeclaration => ({
  references: [
    { axis: referenceOn(axis), value: from },
    { axis: referenceOn(axis), value: to },
  ],
})

/**
 * One toggle for each series, which shows and hides it: its colour fills the
 * swatch while it shows, and only its outline is left once hidden. Pointing
 * at one, or focusing it, brings its series forward. Above the plot, or with
 * `position='bottom'` under it.
 */
function ChartLegend({
  position = 'top',
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  position?: 'top' | 'bottom'
  /** What ends the legend's row, outside its group of series, such as a line on where the data is heading. */
  children?: ReactNode
}) {
  const {
    series,
    config,
    hidden,
    setHidden,
    setEmphasis,
    patternOf,
    messages,
    markerOf,
    emphasis,
    restEmphasis,
    resting,
  } = useChartRootValue()
  const place = position === 'top' ? 'pb-3 [grid-area:top]' : 'pt-3 [grid-area:bottom]'
  const toggles = (
    <div
      data-slot='chart-legend'
      role='group'
      aria-label={messages.series}
      className={cn(
        'flex flex-wrap items-center gap-x-1 gap-y-0.5',
        children === undefined && place,
        children === undefined && className,
      )}
      {...props}
    >
      <ChartLegendToggles
        series={series}
        labelOf={(key) => config[key]?.label ?? key}
        nameOf={messages.legendItem}
        patternOf={patternOf}
        paleOf={
          restEmphasis === null ? undefined : (key) => isPale({ emphasis, resting }, key)
        }
        markerOf={(key) => markerOf(key) ?? undefined}
        hidden={hidden}
        onHiddenChange={setHidden}
        onEmphasisChange={setEmphasis}
      />
    </div>
  )
  if (children === undefined) return toggles
  return (
    <div
      data-chart-legend-row=''
      className={cn(
        'flex flex-wrap items-start justify-between gap-x-6 gap-y-1',
        place,
        className,
      )}
    >
      {toggles}
      {children}
    </div>
  )
}

/** What a tooltip of your own gets for what it shows. */
interface ChartTooltipItem {
  /** Its place in the data. */
  index: number
  /** What it shows: its key, its value under the chart's `index`, and its row, which is null for what isn't a row of the data. */
  category: ChartItem
}

type ChartTooltipProps = Omit<
  ComponentProps<typeof ChartTooltipBox>,
  'children' | 'anchor'
> & {
  /** Adds a row with the total of the shown values; on by default when the series stack. */
  total?: boolean
  /** Totals of yours under that one, such as the period before's, which the data table and screen readers get too. */
  totals?: readonly StopTotal[]
  /** What the tooltip shows for a category; `ChartTooltipContent` by default, which yours can wrap. */
  children?: (item: ChartTooltipItem) => ReactNode
}

/** The most notes a tooltip shows, so a day with many never hides the marks around it. */
const TOOLTIP_NOTES = 3

/** What the chart's parts say of the stop a tooltip shows, such as the events on its date, under its values. */
function TooltipNotes({ notes }: { notes: readonly StopNote[] }) {
  const { messages } = useChartRootValue()
  const more = notes.length - TOOLTIP_NOTES
  return (
    <div
      data-chart-notes=''
      className='border-background/20 mt-1.5 grid gap-1 border-t pt-1.5 forced-colors:border-[CanvasText]'
    >
      {notes.slice(0, TOOLTIP_NOTES).map(({ text, icon, date }, at) => (
        <div key={at} className='flex min-w-0 items-start gap-1.5'>
          {icon != null && (
            <span
              aria-hidden
              className='text-background/75 grid h-[1lh] shrink-0 place-items-center forced-colors:text-[CanvasText] [&_svg]:size-3'
            >
              {icon}
            </span>
          )}
          <span className='min-w-0 flex-1 wrap-anywhere'>{text}</span>
          {date !== null && (
            <span className='text-background/75 shrink-0 ps-2 forced-colors:text-[CanvasText]'>
              <bdi>{date}</bdi>
            </span>
          )}
        </div>
      ))}
      {more > 0 && (
        <div className='text-background/75 forced-colors:text-[CanvasText]'>
          {messages.moreNotes(more)}
        </div>
      )}
    </div>
  )
}

/**
 * The tooltip of the category under the pointer, the focus or the keys: its
 * name and each shown series' value, by default above the category's
 * marks, then what the chart's parts say of it, such as its events. It opens at once, since it follows the pointer like a crosshair
 * rather than opening on a rest, slides from category to category, and goes
 * to where the marks are going when they move.
 */
function ChartTooltip({
  side,
  align = 'center',
  total,
  totals,
  className,
  children,
  ...props
}: ChartTooltipProps) {
  useTotalsRead('ChartTooltip', ChartTooltip.declareTotals({ total, totals }))
  const { reader, tooltip, status, plot } = useChartRootValue()
  const { focus, setFocus } = useChartFocus()
  const notesAt = use(StopNotesContext)
  const { browse } = reader
  const open = browse !== null && focus !== null && status === 'ready'
  // What it last showed, which it keeps showing while it closes.
  const [shown, setShown] = useState<ChartTarget | null>(null)
  if (focus !== null && !sameTarget(focus, shown)) setShown(focus)
  if (!browse) return null
  const target = focus ?? shown
  const item = target === null ? null : reader.item(target)
  const content =
    target === null
      ? null
      : children && item
        ? children({ index: item.index, category: item })
        : browse.tooltip(target)
  const notes = item === null ? [] : notesAt(item.key)
  const point = target === null ? null : browse.anchor(target)
  const showing = target !== null && (item !== null || content != null)
  return (
    <GlideGroupMemory>
      <TooltipPrimitive
        controller={tooltip}
        open={open && showing}
        onOpenChange={(next, details) => {
          if (next) return
          // The plot clears it when the pointer leaves or focus goes, so only Escape and a press
          // away from the chart close it here. A press on the chart, or on another chart in its
          // group, leaves the values showing.
          if (details.reason === 'escape-key') {
            setFocus(null)
            return
          }
          if (details.reason !== 'outside-press') return
          const pressed = details.event?.target
          const figure = plot.current?.closest('figure')
          if (
            pressed instanceof Element &&
            (figure?.contains(pressed) || pressed.closest("[data-slot='chart-columns']"))
          )
            return
          setFocus(null)
        }}
      >
        {/* Always in the page, since the plot's trigger points at it from the start. An agent reads
            the values from the chart's table, so the bridge leaves the tooltip out. */}
        <ChartTooltipPopup
          data-agent-hidden
          mark={point}
          side={
            side ??
            (point?.side === 'inline-start'
              ? 'start'
              : point?.side === 'inline-end'
                ? 'end'
                : point?.side)
          }
          align={align}
          className={className}
          {...props}
        >
          {showing ? (
            <>
              {content}
              {notes.length > 0 && <TooltipNotes notes={notes} />}
            </>
          ) : null}
        </ChartTooltipPopup>
      </TooltipPrimitive>
    </GlideGroupMemory>
  )
}

ChartTooltip.declareTotals = ({
  total,
  totals = [],
}: Pick<ChartTooltipProps, 'total' | 'totals'>): TooltipTotals => ({ total, totals })

/**
 * The tooltip's popup, beside `mark`, the box the marks it shows are going to,
 * so it never waits behind them; above a long lying mark that leaves neither
 * of its ends the room. The box is a new anchor only when it changes,
 * as the popup sets its positioning up again for each new anchor.
 */
function ChartTooltipPopup({
  mark,
  side,
  className,
  children,
  ...props
}: ComponentProps<typeof ChartTooltipBox> & { mark: ChartAnchor | null }) {
  const { plot } = useChartRootValue()
  const x = mark?.x ?? 0
  const y = mark?.y ?? 0
  const width = mark?.width ?? 0
  const height = mark?.height ?? 0
  const anchor = useMemo(
    () => ({
      getBoundingClientRect: () => {
        const box = plot.current?.getBoundingClientRect()
        if (!box) return new DOMRect()
        return new DOMRect(
          box.left + x * box.width,
          box.top + y * box.height,
          width * box.width,
          height * box.height,
        )
      },
    }),
    [plot, x, y, width, height],
  )
  const popup = useRef<HTMLDivElement>(null)
  const [cramped, setCramped] = useState(false)
  const beside = side !== undefined && side !== 'top' && side !== 'bottom' && height > 0
  // Before paint, for each mark and each thing it says, which set the room it needs.
  useLayoutEffect(() => {
    const element = popup.current
    if (!beside || !element) return
    // Its whole width, not the one it is held to beside the mark.
    element.style.setProperty('--popup-available-width', '100vw')
    const needed = element.offsetWidth
    element.style.removeProperty('--popup-available-width')
    // Closed, it has no width, and keeps its side.
    if (needed === 0) return
    const page = element.ownerDocument.documentElement.clientWidth
    setCramped(noRoomBeside(anchor.getBoundingClientRect(), needed, page))
  }, [anchor, beside, children])
  const at = beside && cramped ? 'top' : side
  return (
    <ChartTooltipBox
      // A new side starts the popup afresh there, rather than sliding it across the marks.
      key={at}
      ref={popup}
      side={at}
      sideOffset={TOOLTIP_OFFSET}
      anchor={anchor}
      // No wider than the room on its side, where neither side of the mark holds it whole.
      className={cn(
        'max-w-[min(--spacing(72),var(--popup-available-width,100vw))] px-2.5 py-2',
        className,
      )}
      {...props}
    >
      {children}
    </ChartTooltipBox>
  )
}

export {
  ChartGrid,
  ChartGroup,
  ChartLegend,
  ChartReferenceArea,
  ChartReferenceLine,
  ChartTooltip,
  ChartTooltipContent,
  type ChartTooltipItem,
  ChartTooltipRow,
  ChartTooltipSeries,
  type ChartAxisMark,
  ChartXAxis,
  ChartYAxis,
  Swatch,
}
