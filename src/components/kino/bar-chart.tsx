'use client'

import { Swatch } from '@/components/kino/chart'
import {
  barKind,
  barMarks,
  type BarReading,
  bridgeMarks,
  bridgeSpans,
  checkBarGap,
  farEnd,
  runningTotals,
} from '@/lib/chart-bar-marks'
import {
  bandOf,
  barAcross,
  barDimmed,
  barFrom,
  barClip,
  cascadeDelay,
  isMissing,
  isOutermost,
  rowStops,
  stackedPlace,
  BarFrameContext,
  BarLayer,
  type BarFrameValue,
  BarLabel,
  type BarLabelPosition,
  type BarPlace,
  BarPlaceholder,
  BarShape,
  clearOfBehind,
  labelFits,
  labelPlace,
  layerChart,
  liveBand,
  missingMark,
  NO_TUCK,
  outsideRoom,
  RIBBON_TUCK,
  ribbonEnds,
  type RibbonLayout,
  ribbonClipPath,
  ribbonsOf,
  type RibbonTuck,
  type StackMarks,
  stackSeriesAt,
  trackClip,
  useBarFrame,
} from '@/lib/chart-bars'
import {
  type ChartWords,
  figureProps,
  pickedName,
  seriesWords,
  useChartActive,
  useDeclared,
  useLeavingItems,
} from '@/lib/chart-base'
import {
  CartesianChartFrame,
  cartesianChartKeys,
  type CartesianChartProps,
  type LogNeverStacks,
  type ValueScaleProps,
  type CartesianChartValue,
  cartesianSignature,
  type CartesianStop,
  cartesianTable,
  cartesianWords,
  marksAnchor,
  type ChartPartDeclaration,
  type ChartRoomState,
  everyStop,
  useCartesian,
  useCartesianChart,
} from '@/lib/chart-cartesian'
import { type CartesianModel, markLayer, VALUE_AXIS } from '@/lib/chart-frame'
import {
  addsUp,
  cascadeAt,
  type ChartDatum,
  type ChartOrientation,
  type ChartStack,
  numberOf,
  sumOf,
  physicalStart,
  rangeOf,
  type ReadingDirection,
  type Span,
  stacksOf,
  stepThrough,
} from '@/lib/chart-math'
import { placeInWhole } from '@/lib/chart-range'
import {
  chartRangeKeys,
  ChartRangeLayer,
  type ChartRangeProps,
  isStill,
} from '@/lib/chart-range-layer'
import {
  type ChartFormat,
  type ChartItem,
  type ChartMoves,
  type ChartAnchor,
  type ChartRootState,
  formatterOf,
  plotLayerClassName,
  seriesColor,
  signedWriter,
  stepBackInkClassName,
  tooltipQuietClassName,
  useBefore,
  useChartMoves,
  tooltipStackClassName,
} from '@/lib/chart-root'
import type { Band, BandGaps } from '@/lib/chart-scale'
import { useSize } from '@/lib/element-size'
import {
  type ComponentProps,
  createContext,
  type CSSProperties,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * The Bar chart: values across categories, side by side, stacked, or as
 * shares, upright or lying. Each bar is the clip of a layer as large as the
 * plot, so a new value, a new range, a series hidden or the categories
 * sorted is one CSS transition of each bar, which turns back from wherever
 * it is. The category under the pointer stays bright while the rest step
 * back, and the tooltip sits on the end of its bars. As a bridge, one
 * series' changes float from the running total before each to the total
 * after it, joined by thin lines, with totals standing on the axis.
 */

interface BarChartOwnProps extends CartesianChartProps, ChartRangeProps, ValueScaleProps {
  /**
   * Bars that stand on the axis, or a bridge: how a start becomes an end,
   * such as revenue to profit. A bridge's one series holds signed changes,
   * each floating from the running total before it, and the categories in
   * `totals` stand on the axis. Rows keep the data's order.
   */
  layout?: 'bars' | 'bridge'
  /**
   * The categories of a bridge that stand on the axis as totals: at their
   * value, which the run carries on from, such as an opening balance, or with
   * none, at the running total, worked out. A total is a sum of the steps,
   * so a chart that picks never picks one.
   */
  totals?: readonly string[]
  /** Upright bars over the categories, or bars lying along them. */
  orientation?: ChartOrientation
  /**
   * How each category's series combine: side by side; stacked; stacked as
   * shares of their total; or overlapped, where the series of one `stack`
   * stand in front of one another from the axis, the first written at the
   * back, such as hours booked in front of the hours there are, and the
   * stacks sit side by side.
   */
  stack?: ChartStack
  /**
   * Joins each series' bar in one stack to its bar in the next with a soft
   * ribbon, so its share reads across them, such as a country's cars from
   * one year to the next. For one stack, `stacked` or `expand`; the stops
   * then run in order, so the tooltip gives each change since the one before.
   */
  ribbons?: boolean
  /**
   * How the bars arrive the first time the chart comes into view: all
   * rising together, rising one after another, or simply there, the
   * default, since a page that loads doesn't animate into place.
   */
  entrance?: 'rise' | 'cascade' | 'none'
  /** Where a cascade starts: the reading start, the end, the centre, or the largest value. */
  cascadeFrom?: 'start' | 'end' | 'centre' | 'value'
  /** The space between two categories, as a share of one category's step. */
  categoryGap?: number
  /**
   * The space between bars side by side, as a share of one bar's slot, more
   * than -1 and less than 1. Below 0 each overlaps the one before by that
   * share, the later in front, such as this period just in front of the last.
   */
  barGap?: number
  /**
   * What each category holds, for a screen reader and the data table, in
   * place of each series' value: a day's state in a strip of days, whose
   * series are only its colours. `name` heads the data table's column.
   */
  describe?: { name: string; text: (datum: ChartDatum) => string }
}

/** A bridge's running totals add up, so it never stands on a log axis either. */
type BarChartProps = BarChartOwnProps &
  LogNeverStacks &
  ({ scale?: 'linear' } | { layout?: 'bars' })

const barChartKeys = [
  ...cartesianChartKeys,
  ...chartRangeKeys,
  'scale',
  'layout',
  'totals',
  'orientation',
  'stack',
  'ribbons',
  'entrance',
  'cascadeFrom',
  'categoryGap',
  'barGap',
  'describe',
]

/** Every series at a stop, read along x. */
const X_BROWSE = { kind: 'x' } as const

/** The legend's keys are plain swatches. */
function noMarker() {
  return null
}

/**
 * The chart's root: it works out each series' bars from the data, and
 * lays out the frame its parts draw in.
 */
function BarChart(props: BarChartProps) {
  const {
    layout = 'bars',
    totals,
    orientation = 'vertical',
    stack = 'none',
    ribbons = false,
    entrance = 'none',
    cascadeFrom = 'start',
    categoryGap,
    barGap = 0.12,
    describe,
    scale,
    description,
    empty,
    className,
    children,
    ref,
  } = props
  const gaps: BandGaps = categoryGap === undefined ? {} : { gap: categoryGap }
  const isTotal = layout === 'bridge' ? bridgeTotals(props, stack, totals ?? []) : null
  if (totals !== undefined && !isTotal) {
    throw new Error('`totals` names the totals of a bridge: give `layout="bridge"` too.')
  }
  if (isTotal && props.cascadeFrom !== undefined && props.cascadeFrom !== 'start') {
    throw new Error(
      'A bridge builds from its first step, as it reads: leave out `cascadeFrom`.',
    )
  }
  if (isTotal && scale === 'log') {
    throw new Error(
      "A bridge's running totals add up, which a log axis can't show: leave out `scale='log'`.",
    )
  }
  if (ribbons) ribbonsAllowed(stack, props)
  checkBarGap(barGap)
  const kind = isTotal ? bridgeMarks(isTotal) : barMarks
  // A bridge's bars start one after another, each as the one before has nearly landed, so none
  // hangs in the air before the bar it starts from.
  const cascadeFallback = isTotal
    ? Math.min(BRIDGE_STEP_WAIT * Math.max(0, props.data.length - 1), BRIDGE_CASCADE_MOST)
    : 0.8
  // Ribbons join stops in order, so each one's change since the one before means something.
  const cartesian = useCartesianChart(
    { ...props, ordered: props.ordered ?? ribbons },
    {
      kinds: [kind],
      // A bridge's totals are sums of its steps, with nothing of their own to pick.
      picks: isTotal ? (stop) => !isBridgeTotal(totals ?? [], stop) : everyStop,
      orientation,
      stack,
      entrance: entrance !== 'none',
      cascade:
        entrance === 'cascade'
          ? { variable: '--bar-chart-cascade', fallback: cascadeFallback }
          : undefined,
      gaps,
      y: { scale },
    },
  )
  const { chart, model, placeholder, fromPlaceholder, phase } = cartesian
  const stops = chart.current
  const bridge = useBridge(chart, isTotal, totals ?? [])
  // The bars' greatest thickness, `--bar-chart-max-thickness`, measured where the chart is.
  const capProbe = useRef<HTMLDivElement>(null)
  const capSize = useSize(capProbe)
  if (ribbons) oneStack(chart, model)
  // The cascade's order reads the bars against the chart's own value axis.
  const shown = totalled(chart).filter(model.totals)
  const reaches = stops.map((_, at) => farEnd(model.spans, shown, at))
  const order = reaches
    .map((reach, at) => ({ at, size: Math.abs(reach) }))
    .sort((a, b) => b.size - a.size)
  const cascade = stops.map((_, at) =>
    cascadeFrom === 'value'
      ? cascadeAt(
          at,
          stops.length,
          'start',
          order.findIndex((o) => o.at === at),
        )
      : cascadeAt(at, stops.length, cascadeFrom),
  )
  // What each stop holds, read out and in the data table, in place of each series' value.
  const own = describe
    ? {
        name: describe.name,
        text: (stop: ChartItem) => (stop.datum ? describe.text(stop.datum) : ''),
      }
    : null
  const bar: BarFrameValue = {
    model,
    kind,
    phase,
    fromPlaceholder,
    entrance,
    cascade,
    cascadeSpan: `var(--bar-chart-cascade, ${cascadeFallback})`,
    barGap,
    lights: ribbons ? 'series' : 'stop',
  }
  // The bars' cap as a share of what the ribbons and the pointer read them on, the whole period,
  // and of the plot, where the tooltip sits.
  const across: RibbonLayout = {
    orientation,
    direction: chart.direction,
    cap: capOf(capSize.width, layerChart(chart).plotSize, orientation),
  }
  const onPlot: RibbonLayout = {
    ...across,
    cap: capOf(capSize.width, chart.plotSize, orientation),
  }
  const words = bridge
    ? bridgeWords(chart, bridge)
    : seriesWords(chart, {
        ...cartesianWords(chart, own),
        // With ribbons, the series the keys bring forward is read out alone, so Up and Down are heard.
        alone: ribbons ? chart.liveEmphasis : null,
      })
  return (
    <BarFrameContext value={bar}>
      <CartesianChartFrame
        chart={cartesian}
        ref={ref}
        slot='bar-chart'
        description={description}
        empty={empty}
        className={className}
        placeholder={placeholder && <BarPlaceholder chart={chart} />}
        markerOf={noMarker}
        // The tooltip sits past the stop's bars, or on the lit one's side.
        anchor={(stop, series) =>
          (series === null ? null : segmentAnchor(chart, bar, stop, series, onPlot)) ??
          marksAnchor(cartesian, stop, orientation)
        }
        words={words}
        browse={
          ribbons
            ? {
                kind: 'x-series',
                seriesAt: (point) =>
                  stackSeriesAt(
                    stackMarks(chart, bar, across),
                    pointAcross(point, chart),
                    across,
                  ),
                step: (at, from, step) =>
                  stepThrough(segmentsOutward(chart, bar, at), from, step),
              }
            : X_BROWSE
        }
        {...figureProps(props, barChartKeys)}
      >
        {/* The bars' greatest thickness, measured, for where the pointer lands on a stack with
        ribbons and where its tooltip sits. Always there, so ribbons turned on later find it measured. */}
        <div
          ref={capProbe}
          aria-hidden
          className='invisible absolute h-0 w-(--bar-chart-max-thickness,4rem)'
        />
        {ribbons && <BarRibbons layout={across} />}
        <BridgeContext value={bridge}>{children}</BridgeContext>
      </CartesianChartFrame>
    </BarFrameContext>
  )
}

/* Ribbons. */

/** Throws on a chart ribbons can't join: one whose bars stand side by side. */
function ribbonsAllowed(stack: ChartStack, props: object) {
  if (!addsUp(stack)) {
    throw new Error(
      "Ribbons join each series from one stack to the next, which they add up to: give `stack='stacked'` or `stack='expand'` too.",
    )
  }
  // A bar chart's type has no window of time, but a chart written in JavaScript can pass one.
  const { window, live } = props as { window?: number; live?: boolean }
  if (window !== undefined || live) {
    throw new Error(
      'Ribbons join stacks that stand still: leave out `window` and `live`.',
    )
  }
}

/** Throws when the bars stand in more than one stack, whose ribbons would cross each other. */
function oneStack(chart: CartesianChartValue, model: CartesianModel) {
  const bars = chart.series.filter((key) => model.markOf(key) === 'bar')
  if (stacksOf(bars, model.stackOf).length > 1) {
    throw new Error(
      'Ribbons join one stack across the categories: give every `Bar` the same `stack` and axis in the config, and no rows of its own.',
    )
  }
}

/** The bars' greatest thickness, `px`, as a share of the plot across the categories; no cap before either is measured. */
function capOf(
  px: number,
  plot: { width: number; height: number },
  orientation: ChartOrientation,
) {
  const across = orientation === 'vertical' ? plot.width : plot.height
  return px > 0 && across > 0 ? px / across : Number.POSITIVE_INFINITY
}

/**
 * A point the pointer is on, from the reading start and the top as the
 * reader hands it, as the ribbons read it: across the categories from the
 * physical left (upright) or the top (lying), and along the value axis.
 */
function pointAcross(
  point: { x: number; y: number },
  { orientation, direction, frame }: CartesianChartValue,
) {
  return orientation === 'vertical'
    ? {
        across: placeInWhole(direction === 'rtl' ? 1 - point.x : point.x, frame.view),
        along: 1 - point.y,
      }
    : { across: point.y, along: point.x }
}

/**
 * Where the bar of `key` at `stop` stands once risen: a hidden series' where
 * it would stack, so its ribbons collapse with it; null with no value.
 */
function standingPlace(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  key: string,
): BarPlace | null {
  const span = bar.model.spans[key]?.[stop.index]
  if (!span) return null
  const { scale } = bar.model.valueAxisOf(key)
  return {
    band: bandOf(chart, bar, stop, key),
    from: scale.place(span[0]),
    to: scale.place(span[1]),
  }
}

/** One series' ribbon from the stack at `from` to the next, by their keys, and where its two bars stand. */
interface Ribbon {
  key: string
  series: string
  from: string
  to: string
  start: BarPlace
  end: BarPlace
  /** Whether its bar at each end is the outermost of its stack, whose far corners are rounded. */
  outer: readonly [boolean, boolean]
}

/** The chart's ribbons between its stops, each where its bars stand, a hidden series' collapsed. */
function ribbonsAt(chart: CartesianChartValue, bar: BarFrameValue): Ribbon[] {
  const stops = chart.current
  const bars = chart.series.filter((key) => bar.model.markOf(key) === 'bar')
  return ribbonsOf(bars, stops.length, (key, at) => {
    const stop = stops[at]
    return stop ? chart.valueOf(key, stop) : null
  }).flatMap((pair) => {
    const from = stops[pair.from]
    const to = stops[pair.to]
    const start = from && standingPlace(chart, bar, from, pair.series)
    const end = to && standingPlace(chart, bar, to, pair.series)
    if (!from || !to || !start || !end) return []
    return [
      {
        key: `${pair.series}\u0000${from.key}\u0000${to.key}`,
        series: pair.series,
        from: from.key,
        to: to.key,
        start,
        end,
        outer: [
          isOutermost(chart, bar, from, pair.series),
          isOutermost(chart, bar, to, pair.series),
        ] as const,
      },
    ]
  })
}

/** The bars and ribbons the pointer can land on: the shown series' only, once the bars have risen. */
function stackMarks(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  layout: RibbonLayout,
): StackMarks {
  if (!chart.entered) return { bars: [], ribbons: [] }
  const shown = (key: string) => !chart.hidden.includes(key)
  return {
    bars: chart.current.flatMap((stop) =>
      chart.series.filter(shown).flatMap((series) => {
        const place = standingPlace(chart, bar, stop, series)
        return place ? [{ series, place }] : []
      }),
    ),
    ribbons: ribbonsAt(chart, bar)
      .filter((ribbon) => shown(ribbon.series))
      .map((ribbon) => ({
        series: ribbon.series,
        ends: ribbonEnds(ribbon.start, ribbon.end, layout),
      })),
  }
}

/** The shown series with a bar at the stop at `index`, the one furthest along the value axis first, as they stand. */
function segmentsOutward(chart: CartesianChartValue, bar: BarFrameValue, index: number) {
  const stop = chart.current[index]
  if (!stop) return []
  return chart.series
    .filter((key) => !chart.hidden.includes(key))
    .flatMap((key) => {
      const place = standingPlace(chart, bar, stop, key)
      return place ? [{ key, middle: (place.from + place.to) / 2 }] : []
    })
    .sort((a, b) => b.middle - a.middle)
    .map(({ key }) => key)
}

/**
 * What the tooltip of a lit series opens from on its bar at `stop`: across
 * the bar at its middle, so it sits beside an upright bar, or above or below
 * a lying one, and covers none of the stack; null where the series has no bar.
 */
function segmentAnchor(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  series: string,
  layout: RibbonLayout,
): ChartAnchor | null {
  const place = chart.entered ? standingPlace(chart, bar, stop, series) : null
  if (!place) return null
  const { centre, half } = barAcross(place, layout)
  const middle = (place.from + place.to) / 2
  if (layout.orientation === 'vertical') {
    return {
      x: centre - half,
      y: 1 - middle,
      width: 2 * half,
      height: 0,
      side: 'inline-end',
    }
  }
  return {
    x: layout.direction === 'rtl' ? 1 - middle : middle,
    y: centre - half,
    width: 0,
    height: 2 * half,
    side: 'top',
  }
}

/** Where a ribbon's draw along its length starts: at the stack it leaves, or at the one it meets. */
function wipeFrom(
  origin: 'from' | 'to',
  orientation: ChartOrientation,
  direction: ReadingDirection,
) {
  // The clip that hides all but the side it grows from, as `inset()` sides: top, right, bottom, left.
  const start =
    orientation === 'vertical' ? (direction === 'rtl' ? 'right' : 'left') : 'top'
  const side = origin === 'from' ? start : OPPOSITE[start]
  const sides = { top: '0', right: '0', bottom: '0', left: '0' }
  sides[OPPOSITE[side]] = '100%'
  return `inset(${sides.top} ${sides.right} ${sides.bottom} ${sides.left})`
}

const OPPOSITE = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
} as const

/**
 * The columns that stand still: those there before the last change to `keys`
 * while it moves, and all of them once its move has ended, so a ribbon to a
 * column that arrived runs on under its bars from then.
 */
function useStood(moves: ChartMoves, keys: readonly string[]) {
  const joined = keys.join('\u0000')
  const before = useBefore(keys, joined)
  const [settled, setSettled] = useState(joined)
  useLayoutEffect(() => {
    if (settled === joined) return
    let live = true
    void moves.request().then(() => {
      if (live) setSettled(joined)
    })
    return () => {
      live = false
    }
  }, [moves, joined, settled])
  return settled === joined ? keys : before
}
/**
 * The ribbons: a layer under the bars, each series' ribbons in its colour,
 * faint, brighter while its series is lit and stepping back with its bars.
 * Each is a clip of the plot that moves on the same transition as the bars'
 * clips, so it lands with them and turns back with them; a new one draws
 * along its length from the stack that stood before, and one that leaves
 * fades where it was.
 */
function BarRibbons({ layout }: { layout: RibbonLayout }) {
  const chart = useCartesian()
  const bar = useBarFrame()
  const moves = useChartMoves()
  const ready = chart.status === 'ready'
  // Each time the data comes back, such as after a reload, its ribbons are new elements, so one
  // still fading out draws in again with its stacks rather than coming back where it stood.
  const [arrival, setArrival] = useState({ ready, count: 0 })
  if (arrival.ready !== ready) {
    setArrival({ ready, count: arrival.count + (ready ? 1 : 0) })
  }
  const ribbons = ready
    ? ribbonsAt(chart, bar).map((ribbon) => ({
        ...ribbon,
        arrival: arrival.count,
      }))
    : NO_RIBBONS
  // In key order, current and leaving alike, so no ribbon's element moves in the page, which
  // would restart its wipe and drop its fade.
  const drawn = useLeavingItems(moves, ribbons, ribbonKey)
  const keys = chart.current.map((stop) => stop.key)
  const stood = useStood(moves, keys)
  const at = new Map(chart.current.map((stop) => [stop.key, stop.index]))
  const { orientation, direction } = layout
  const entrance = bar.phase !== 'settled' && bar.entrance !== 'none'
  // A ribbon runs on under its bars, and behind an outermost bar's rounded corner, which it
  // fills; one that leaves stops at their edges, since its bars go without it.
  const tuck = (outer: boolean, leaving: boolean): RibbonTuck =>
    leaving ? NO_TUCK : { share: RIBBON_TUCK, corner: outer }
  return (
    <div
      data-slot='bar-chart-ribbons'
      aria-hidden
      // Under the bars, which cover the ends of their ribbons. Only where a browser can draw a
      // ribbon's shape: elsewhere its unclipped layer would cover the plot.
      className={cn(
        plotLayerClassName,
        'z-7 hidden supports-[clip-path:shape(from_0_0,line_to_1px_1px)]:block',
      )}
    >
      <ChartRangeLayer frame={chart.frame} direction={chart.direction}>
        {chart.series.map((series) => {
          const own = drawn.filter((ribbon) => ribbon.series === series)
          if (own.length === 0) return null
          const lit = chart.emphasis === series
          return (
            <div
              key={series}
              data-series={series}
              data-lit={lit ? '' : undefined}
              data-dim={chart.emphasis !== null && !lit ? '' : undefined}
              className={cn(
                'absolute inset-0 opacity-(--bar-chart-ribbon,0.24) transition-none duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) group-data-mounted/chart:transition-opacity data-lit:opacity-[calc(var(--bar-chart-ribbon,0.24)*2)]',
                stepBackInkClassName,
              )}
              style={{ '--mark-color': seriesColor(series) } as CSSProperties}
            >
              {own.map((ribbon) => {
                const fresh = !stood.includes(ribbon.from) || !stood.includes(ribbon.to)
                const later = at.get(ribbon.to) ?? 0
                // On the entrance, a ribbon waits for its later stack to rise; a new one, for a
                // new stack to grow.
                const wait = entrance
                  ? `calc(var(--motion-draw-duration) * ${bar.entrance === 'cascade' ? `(${bar.cascadeSpan} * ${bar.cascade[later] ?? 0} + 1)` : 1})`
                  : fresh
                    ? 'var(--motion-layout-duration)'
                    : '0s'
                const leaving = Boolean(ribbon.leaving)
                return (
                  <div
                    key={`${ribbon.key}\u0000${ribbon.arrival}`}
                    data-waiting={bar.phase === 'waiting' ? '' : undefined}
                    data-leaving={leaving ? '' : undefined}
                    className='absolute inset-0 [clip-path:inset(0)] transition-none group-data-mounted/chart:[transition:clip-path_var(--motion-draw-duration)_var(--motion-draw-easing)_var(--ribbon-wait),opacity_var(--motion-exit-duration)_var(--motion-exit-fade-easing)] group-data-mounted/chart:starting:[clip-path:var(--ribbon-hidden)] data-leaving:opacity-0 data-waiting:[clip-path:var(--ribbon-hidden)] motion-reduce:group-data-mounted/chart:[transition:opacity_var(--motion-exit-duration)_var(--motion-exit-fade-easing)]'
                    style={
                      {
                        '--ribbon-hidden': wipeFrom(
                          stood.includes(ribbon.from) || !stood.includes(ribbon.to)
                            ? 'from'
                            : 'to',
                          orientation,
                          direction,
                        ),
                        '--ribbon-wait': wait,
                      } as CSSProperties
                    }
                  >
                    <div
                      data-entering={bar.phase === 'entering' ? '' : undefined}
                      className='absolute inset-0 bg-(--mark-ink) transition-none duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] [clip-path:var(--ribbon-clip)] group-data-mounted/chart:transition-[background-color,clip-path] data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing)] motion-reduce:ease-(--motion-layout-fade-easing) motion-reduce:group-data-mounted/chart:transition-[background-color] forced-colors:bg-[GrayText]'
                      style={
                        {
                          // A variable, as the bars' clip is, so the two read alike.
                          '--ribbon-clip': ribbonClipPath(
                            ribbon.start,
                            ribbon.end,
                            layout,
                            [
                              tuck(ribbon.outer[0], leaving),
                              tuck(ribbon.outer[1], leaving),
                            ],
                          ),
                        } as CSSProperties
                      }
                    />
                  </div>
                )
              })}
            </div>
          )
        })}
      </ChartRangeLayer>
    </div>
  )
}

/** No ribbons, each as drawn: with the count of the data's arrival it came with. */
const NO_RIBBONS: readonly (Ribbon & { arrival: number })[] = []

function ribbonKey(ribbon: Ribbon) {
  return ribbon.key
}

/* The bridge. */

/** What a bridge's bars and words read. */
interface BridgeValue {
  /** Its one series. */
  key: string
  /** Whether a step, still in the data or just taken out, is a total. */
  isTotal: (stop: ChartItem) => boolean
  /** Each step's change, by its place in the data: null for a total or a missing change. */
  changes: readonly (number | null)[]
  /** The running total after each step, by its place. */
  runs: readonly number[]
  /** Where a step just taken out stood, by its key, so it folds into its start. */
  left: (key: string) => Span | null
}

const BridgeContext = createContext<BridgeValue | null>(null)

/** The share of `draw` a bridge's bar waits after the one before starts: by then that one has nearly landed. */
const BRIDGE_STEP_WAIT = 0.4

/** The most of `draw` a bridge's cascade spreads over, so a long one builds faster rather than slower. */
const BRIDGE_CASCADE_MOST = 1.6

/** A bridge's colours, each a variable a buyer sets on the chart or above it. */
const BRIDGE_TONES = {
  rise: 'var(--bar-chart-rise, var(--chart-1))',
  fall: 'var(--bar-chart-fall, var(--destructive))',
  total: 'var(--bar-chart-total, var(--chart-4))',
} as const

/** The colour of a bridge's step: a total's, or a change's as it rises or falls. */
function bridgeTone(bridge: BridgeValue, stop: ChartItem, value: number | null) {
  return bridgeStepTone(bridge.isTotal(stop) ? 'total' : (value ?? 0))
}

/**
 * What a bridge works out from its rows as it renders: each step's change,
 * the running total after it and whether it joins the next, and where each
 * step just taken out stood. Null for bars that stand on the axis.
 */
function useBridge(
  chart: CartesianChartValue,
  isTotal: readonly boolean[] | null,
  totals: readonly string[],
): BridgeValue | null {
  const key = chart.series[0] ?? ''
  if (isTotal && chart.series.length > 1) {
    throw new Error(
      'A bridge draws one series: its changes from a start to an end. Give it one `Bar`, or use `layout="bars"`.',
    )
  }
  const values = chart.current.map((stop) => numberOf(chart.valueOf(key, stop)))
  const steps = bridgeSpans(values, isTotal ?? [])
  // Bars that stand on the axis keep nothing.
  const kept = useLeft(
    isTotal ? chart.current.map((stop) => stop.key) : [],
    steps,
    leavingKeys(chart),
    (span) => span?.join(',') ?? '',
  )
  if (!isTotal) return null
  return {
    key,
    isTotal: (stop) => isBridgeTotal(totals, stop),
    changes: values.map((value, at) => (isTotal[at] ? null : value)),
    runs: runningTotals(steps),
    // With no steps left, as while it loads, every step folds onto the axis, as bars do.
    left: (key) => (chart.current.length > 0 ? (kept(key) ?? null) : null),
  }
}

/** Whether `stop` is one of a bridge's `totals`, named by its category. */
function isBridgeTotal(totals: readonly string[], stop: { value: unknown }) {
  return totals.includes(String(stop.value))
}

/** The keys of the stops just taken out, while they leave. */
function leavingKeys(chart: CartesianChartValue) {
  return chart.stops.filter((stop) => stop.leaving).map((stop) => stop.key)
}

/**
 * What each key last had, for the keys just taken out: kept from the render
 * before, while they leave, and let go once they have left. `signature`
 * writes a value, so a render that changes none keeps what it has.
 */
function useLeft<T>(
  keys: readonly string[],
  values: readonly T[],
  leaving: readonly string[],
  signature: (value: T | undefined) => string,
) {
  const said = keys.map((key, at) => `${key}=${signature(values[at])}`).join('\u0000')
  const now = new Map(keys.map((key, at) => [key, values[at]]))
  const [state, setState] = useState({
    said,
    now,
    gone: new Map<string, T | undefined>(),
  })
  let gone = state.gone
  if (state.said !== said) {
    gone = new Map([...state.gone, ...state.now])
    for (const key of keys) gone.delete(key)
    setState({ said, now, gone })
  } else if ([...gone.keys()].some((key) => !leaving.includes(key))) {
    // The data changes a render before its keys are marked leaving, so only a render after it lets them go.
    gone = new Map([...gone].filter(([key]) => leaving.includes(key)))
    setState({ ...state, gone })
  }
  return (key: string) => gone.get(key)
}

/**
 * A bridge's words: each step's change in words, so its sign never rests on
 * colour, and the running total after it, or a total's value; the tooltip's
 * change and running total; and a data table of both.
 */
function bridgeWords(chart: CartesianChartValue, bridge: BridgeValue): ChartWords {
  const { messages, valueText } = chart
  const signed = signedWriter(chart.locale, chart.format)
  const run = (stop: ChartItem) => valueText(bridge.runs[stop.index] ?? 0)
  const change = (stop: ChartItem) => bridge.changes[stop.index] ?? null
  return {
    describe: (stop) => {
      const name = pickedName(chart.stopText(stop), chart.selected === stop.key, messages)
      if (bridge.isTotal(stop)) return `${name}, ${messages.bridgeTotal(run(stop))}`
      const value = change(stop)
      const said =
        value === null
          ? messages.noValue
          : messages.change(value, valueText(Math.abs(value)))
      return `${name}, ${messages.bridgeStep(said, run(stop))}`
    },
    tooltip: (stop) => (
      <BridgeTooltipContent
        chart={chart}
        name={chart.stopText(stop)}
        tone={bridgeTone(bridge, stop, change(stop))}
        rows={
          bridge.isTotal(stop)
            ? [[messages.total, run(stop)]]
            : [
                [
                  messages.stepChange,
                  change(stop) === null ? messages.noValue : signed(change(stop) ?? 0),
                ],
                [messages.runningTotal, run(stop)],
              ]
        }
      />
    ),
    table: {
      ...cartesianTable(chart, [messages.stepChange, messages.runningTotal], (stop) => {
        const value = change(stop)
        return [
          bridge.isTotal(stop)
            ? messages.total
            : value === null
              ? messages.noValue
              : signed(value),
          run(stop),
        ]
      }),
      header: messages.step,
    },
  }
}

/**
 * A bridge step's colour as a key, as its tooltip draws it, so words beside
 * the chart, such as a list of what is in a step, key to its bar.
 */
function BridgeKey({
  change,
  className,
  ...props
}: Omit<ComponentProps<'span'>, 'children' | 'slot'> & {
  /** The step's change, whose sign picks its colour, or `'total'` for one of the totals. */
  change: number | 'total'
}) {
  return (
    <Swatch color={bridgeStepTone(change)} slot={0} className={className} {...props} />
  )
}

/** The colour of a bridge's step that changes the total by `change`, or of a total. */
function bridgeStepTone(change: number | 'total') {
  if (change === 'total') return BRIDGE_TONES.total
  return change < 0 ? BRIDGE_TONES.fall : BRIDGE_TONES.rise
}

/** A bridge step's tooltip: its name keyed by its colour, then its change and the running total after it, or a total's value. */
function BridgeTooltipContent({
  chart,
  name,
  tone,
  rows,
}: {
  chart: CartesianChartValue
  name: string
  /** The step's colour, which keys it to its bar. */
  tone: string
  rows: readonly (readonly [string, string])[]
}) {
  return (
    // The tooltip sits outside the chart, so it carries the chart's id, as every chart's does.
    <div data-chart={chart.id} className={tooltipStackClassName}>
      <div className='flex items-center gap-2'>
        <Swatch color={tone} slot={0} />
        <bdi className='font-medium'>{name}</bdi>
      </div>
      {rows.map(([term, value]) => (
        <div key={term} className='flex items-center gap-4'>
          <span className={cn(tooltipQuietClassName, 'flex-1')}>{term}</span>
          {/* A value with a unit reads in its own order whatever the page's direction. */}
          <span dir='auto' className='font-medium tabular-nums'>
            {value}
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * Where the bar of `key` at `stop` stands: a bridge's step from the running
 * total before it, any other bar as `stackedPlace` places it.
 */
function barPlace(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  key: string,
  bridge: BridgeValue | null,
): BarPlace {
  if (!bridge) return stackedPlace(chart, bar, stop, key)
  const { model } = bar
  const band = bandOf(chart, bar, stop, key)
  const { scale, baseline: zero } = model.valueAxisOf(key)
  // A step folds into where it starts: the running total before it.
  const span = stop.leaving ? bridge.left(stop.key) : model.spans[key]?.[stop.index]
  const start = span
    ? scale.place(span[0])
    : stop.leaving
      ? zero
      : scale.place(bridge.runs[stop.index] ?? 0)
  if (!span || stop.leaving || !chart.entered) return { band, from: start, to: start }
  return { band, from: start, to: scale.place(span[1]) }
}

/** What a bar's label says it reads: its value, its range, or a change with its sign; nothing for none. */
function readingText(
  reading: BarReading | undefined,
  write: (value: number) => string,
  signed: (value: number) => string,
) {
  if (!reading) return ''
  const { value } = reading
  if (typeof value !== 'number') return `${write(value[0])} – ${write(value[1])}`
  return reading.signed ? signed(value) : write(value)
}

type BarProps = Omit<ComponentProps<'div'>, 'children' | 'color'> & {
  /** The key of this series' values in the data, and of its entry in the config. */
  dataKey: string
  /**
   * The series' own rows, on an x of times, in place of the chart's: each
   * with the chart's `index` and the series' `dataKey`, in time order. Its
   * bars stand at their own times and stack with nothing.
   */
  data?: readonly ChartDatum[]
  /**
   * A colour for one bar, such as one that stands out, from the row it is
   * drawn from and its stop's place; the series' colour when it returns
   * nothing.
   */
  color?: (datum: ChartDatum, index: number) => string | undefined
  /** The colour of a bar below zero. */
  negativeColor?: string
  /** Writes each bar's value on it: `true` puts it past the bar's end. */
  label?: boolean | BarLabelPosition
  /** How the labels write values; the chart's `format` by default. */
  labelFormat?: ChartFormat
  /** Draws each bar's whole length behind it, for values out of a whole. */
  track?: boolean
  /** Fills the bars with the series' colour, or with it fading toward zero. */
  fill?: 'solid' | 'gradient'
}

/**
 * One series' bars: a layer of the plot holding a bar for each category,
 * in the series' colour. While the chart enters, the bars rise on `draw`,
 * one after another with `entrance='cascade'`; after that every change
 * moves on `layout`. A missing value shows a short dashed mark at zero, so
 * it reads apart from a zero.
 */
function Bar(props: BarProps) {
  const {
    dataKey,
    data,
    color,
    negativeColor,
    label = false,
    labelFormat,
    track = false,
    fill = 'solid',
    className,
    style,
    ...rest
  } = props
  useDeclared('Bar', Bar.declare(props), cartesianSignature)
  const chart = useCartesian()
  const { spotlit } = useChartActive()
  const bar = useBarFrame()
  const bridge = use(BridgeContext)
  if (bridge && negativeColor !== undefined) {
    throw new Error(
      'A bridge colours its falls with `--bar-chart-fall`, not `negativeColor`: set the variable on the chart.',
    )
  }
  if (chart.stack === 'overlap') {
    if (track) {
      throw new Error(
        'Overlapped bars stand in one place, so a track would cover the bars behind it: leave out `track`, or set the bars side by side with a `barGap` below zero.',
      )
    }
    if (label !== false && !inFront(chart, bar, dataKey)) {
      throw new Error(
        'Overlapped bars stand in one place, so only the one in front takes a `label`: put it on the last `Bar` of the stack, or set the bars side by side with a `barGap` below zero.',
      )
    }
  }
  const position = labelPosition(label)
  const { orientation } = chart
  const write = formatterOf(chart.locale, labelFormat ?? chart.format)
  if (chart.status === 'empty') return null
  const slot = chart.series.indexOf(dataKey)
  const zero = bar.model.valueAxisOf(dataKey).baseline
  const gradient =
    fill === 'gradient'
      ? `linear-gradient(${orientation === 'vertical' ? 'to top' : chart.direction === 'rtl' ? 'to left' : 'to right'}, transparent, color-mix(in oklab, var(--chart-surface,var(--card)) 50%, transparent) ${zero * 100}%, transparent)`
      : undefined
  const live = chart.frame.live
  // A stop lit steps the others back, unless the pointer lights a series across every stop.
  const dimmed = (stop: CartesianStop) => barDimmed(chart, bar, spotlit, stop, dataKey)
  return (
    <>
      <div
        data-slot='bar-chart-series'
        data-series={dataKey}
        data-own={data ? '' : undefined}
        aria-hidden
        className={cn(plotLayerClassName, markLayer.bar, className)}
        style={style}
        {...rest}
      >
        <BarLayer frame={chart.frame} direction={chart.direction}>
          {/* A live plot's rows that leave have scrolled out already, so only the rows still in it draw.
              A bar stands only where its series has a row. */}
          {rowStops(chart, live ? chart.current : chart.stops, dataKey).map((stop) => {
            const place = liveBand(barPlace(chart, bar, stop, dataKey, bridge), live)
            const row = chart.rowOf(dataKey, stop)
            const raw = row?.[dataKey]
            const value = numberOf(raw)
            const range = rangeOf(raw)
            const below = range ? range[1] < range[0] : value !== null && value < 0
            const own =
              (row && color?.(row, stop.index)) ??
              (bridge
                ? bridgeTone(bridge, stop, value)
                : below && negativeColor
                  ? negativeColor
                  : undefined)
            const outermost = isOutermost(chart, bar, stop, dataKey)
            const clip = barClip(chart, place, outermost)
            // A bridge's bar grows up from where it starts.
            const start = bridge ? place.from : zero
            const from = barFrom(chart, bar, stop, place.band, start)
            // A bridge's total with no value stands at the running total.
            const missing = isMissing(chart, stop, dataKey) && !bridge?.isTotal(stop)
            const delay = cascadeDelay(bar, stop.index)
            return (
              <BarShape
                key={stop.key}
                clip={clip}
                from={from}
                dim={dimmed(stop)}
                entering={bar.phase === 'entering'}
                delay={delay}
                color={own ?? seriesColor(dataKey)}
                pattern={chart.patternOf(dataKey)}
                gradient={gradient}
                slot={slot}
                still={isStill(chart.frame.range, stop)}
                track={track ? trackClip(chart, place.band) : undefined}
                // A bridge's missing change sits at the running total, which carries on past it.
                missing={missing ? missingMark(chart, place.band, start) : undefined}
              />
            )
          })}
        </BarLayer>
      </div>
      {/* A live chart's bars scroll past too fast to read a label on each. */}
      {position && chart.status === 'ready' && !live && (
        // Above the reference lines, so a line across a value never runs through it.
        <div aria-hidden className={cn(plotLayerClassName, 'z-20')}>
          <ChartRangeLayer frame={chart.frame} direction={chart.direction} reach='room'>
            <BarLabels
              dataKey={dataKey}
              position={position}
              write={write}
              signed={signedWriter(chart.locale, labelFormat ?? chart.format)}
              dimmed={dimmed}
            />
          </ChartRangeLayer>
        </div>
      )}
    </>
  )
}

/** Whether the series `key` stands in front of the rest of its stack, where they overlap. */
function inFront({ series }: CartesianChartValue, { model }: BarFrameValue, key: string) {
  const after = series.slice(series.indexOf(key) + 1)
  return !after.some((other) => model.stackOf(other) === model.stackOf(key))
}

/** The shown series standing behind `key` in an overlapped stack: none where bars don't overlap. */
function behindOf(chart: CartesianChartValue, { model }: BarFrameValue, key: string) {
  if (chart.stack !== 'overlap') return []
  return chart.series
    .slice(0, chart.series.indexOf(key))
    .filter(
      (other) =>
        !chart.hidden.includes(other) && model.stackOf(other) === model.stackOf(key),
    )
}

/** Where a bar's label sits, or null for none: `true` puts it past the bar's end. */
function labelPosition(label: BarProps['label']): BarLabelPosition | null {
  return label === true ? 'outside' : label || null
}

// A bar is its series; labels past the bars' ends keep room for themselves past the value
// axis's far end, worked out from what they will read.
Bar.declare = ({
  dataKey,
  data,
  label = false,
  labelFormat,
}: BarProps): ChartPartDeclaration => ({
  series: [{ key: dataKey, mark: 'bar' }],
  ...(data === undefined ? {} : { rows: data }),
  ...(labelPosition(label) === 'outside'
    ? {
        room: (chart: ChartRoomState) => {
          const format = labelFormat ?? chart.format
          const write = formatterOf(chart.locale, format)
          const signed = signedWriter(chart.locale, format)
          const readings = barKind(chart.kinds).reads(
            chart.rows.map((row) => row[dataKey]),
          )
          return outsideRoom(
            chart,
            readings.map((reading) => readingText(reading, write, signed)),
          )
        },
      }
    : {}),
})

/** Whether the bar at `stop` is one of those the chart shows, where a range leaves some out. */
function showsBar({ frame: { view } }: CartesianChartValue, stop: CartesianStop) {
  return stop.index >= view.first && stop.index <= view.last
}

/**
 * Each bar's value, written past its end, just inside it, or in its middle.
 * A label that doesn't fit its bar is skipped, and every label slides with
 * its bar.
 */
function BarLabels({
  dataKey,
  position,
  write,
  signed,
  dimmed,
}: {
  dataKey: string
  position: BarLabelPosition
  write: (value: number) => string
  /** How a bridge's change is written, with its sign. */
  signed: (value: number) => string
  dimmed: (stop: CartesianStop) => boolean
}) {
  const chart = useCartesian()
  const bar = useBarFrame()
  const bridge = use(BridgeContext)
  const readings = bar.kind.reads(
    chart.current.map((stop) => chart.valueOf(dataKey, stop)),
  )
  const texts = readings.map((reading) => readingText(reading, write, signed))
  // A label taken out keeps what it read as it fades, since its place in the data has gone.
  const kept = useLeft(
    chart.current.map((stop) => stop.key),
    texts,
    leavingKeys(chart),
    (text) => text ?? '',
  )
  if (chart.hidden.includes(dataKey)) return null
  return (
    <>
      {rowStops(chart, chart.stops, dataKey).map((stop) => {
        const own = barPlace(chart, bar, stop, dataKey, bridge)
        const span = bar.model.spans[dataKey]?.[stop.index]
        const text = (stop.leaving ? kept(stop.key) : texts[stop.index]) ?? ''
        const { place, onBar } =
          position === 'outside'
            ? clearOfBehind(
                layerChart(chart),
                own,
                behindOf(chart, bar, dataKey).map(
                  (key) => barPlace(chart, bar, stop, key, bridge).to,
                ),
                text,
              )
            : { place: own, onBar: false }
        const outermost = isOutermost(chart, bar, stop, dataKey)
        // Until the chart has entered, its bars haven't risen, so their labels wait unseen.
        const shown =
          chart.entered &&
          !stop.leaving &&
          span !== null &&
          span !== undefined &&
          text !== '' &&
          (position !== 'outside' || outermost) &&
          showsBar(chart, stop) &&
          labelFits(layerChart(chart), place, text, position)
        return (
          <BarLabel
            key={stop.key}
            {...labelPlace(chart, place, position)}
            shown={shown}
            dim={dimmed(stop)}
            entering={bar.phase === 'entering'}
            plate={!onBar}
            across={chart.frame.across}
            delay={cascadeDelay(bar, stop.index)}
          >
            {text}
          </BarLabel>
        )
      })}
    </>
  )
}

/**
 * The total of each category's stack, written past its end, for stacked
 * bars, whose length the tooltip alone would otherwise tell.
 */
type BarTotalsProps = Omit<ComponentProps<'div'>, 'children'> & {
  format?: ChartFormat
}

/**
 * The series a stack's total adds: the shown bars read against the chart's
 * own value axis, never a line or a point beside them, or a bar on an axis
 * of its own.
 */
function totalled(chart: Pick<ChartRootState, 'series' | 'hidden' | 'config'>) {
  return chart.series.filter(
    (key) =>
      !chart.hidden.includes(key) &&
      (chart.config[key]?.mark ?? 'bar') === 'bar' &&
      (chart.config[key]?.axis ?? VALUE_AXIS) === VALUE_AXIS,
  )
}

function BarTotals(props: BarTotalsProps) {
  const { format, className, ...rest } = props
  useDeclared('BarTotals', BarTotals.declare(props), cartesianSignature)
  const chart = useCartesian()
  if (chart.stack === 'overlap') {
    throw new Error(
      'Overlapped bars stand in front of one another and add up to nothing: leave out `BarTotals`, or stack them.',
    )
  }
  const { spotlit } = useChartActive()
  const bar = useBarFrame()
  const write = formatterOf(chart.locale, format ?? chart.format)
  // A series with rows of its own stacks with nothing, so it adds to no total.
  const shown = totalled(chart).filter(bar.model.totals)
  const scale = bar.model.y.value
  const zero = bar.model.baselines.value
  if (chart.status !== 'ready') return null
  return (
    <div
      data-slot='bar-chart-totals'
      aria-hidden
      className={cn(plotLayerClassName, 'z-20', className)}
      {...rest}
    >
      <ChartRangeLayer frame={chart.frame} direction={chart.direction} reach='room'>
        {/* A stop where only a series' own rows are has no stack. */}
        {chart.stops.flatMap((stop) => {
          if (stop.datum === null) return []
          const total = sumOf(shown.map((key) => chart.valueOf(key, stop)))
          if (total === null) return []
          const place = {
            band: stop.band,
            from: zero,
            to:
              stop.leaving || !chart.entered
                ? zero
                : scale.place(farEnd(bar.model.spans, shown, stop.index)),
          }
          return [
            <BarLabel
              key={stop.key}
              {...labelPlace(chart, place, 'outside')}
              shown={
                chart.entered &&
                !stop.leaving &&
                showsBar(chart, stop) &&
                labelFits(layerChart(chart), place, write(total), 'outside')
              }
              dim={bar.lights === 'stop' && spotlit !== null && spotlit !== stop.index}
              across={chart.frame.across}
            >
              {chart.stack === 'expand' ? '' : write(total)}
            </BarLabel>,
          ]
        })}
      </ChartRangeLayer>
    </div>
  )
}

type BarTickProps = Omit<ComponentProps<'div'>, 'children'> & {
  /**
   * The key of each row's value the tick marks: one its bars already reach,
   * such as a signed stack's net, which always lies between the stack's
   * ends, since the value axis is fitted to the bars.
   */
  dataKey: string
}

/**
 * A tick across each category's bars at a value of its own, such as a
 * signed stack's net: gains above zero, losses below, and the tick where
 * they leave the total. It moves with the bars to a new value, and where a
 * row has no value, or leaves, it sinks to zero and fades, as the bars do.
 */
function BarTick({ dataKey, className, ...rest }: BarTickProps) {
  const chart = useCartesian()
  const { spotlit } = useChartActive()
  const bar = useBarFrame()
  const scale = bar.model.y.value
  const zero = bar.model.baselines.value
  if (chart.status !== 'ready') return null
  const transformOf = (place: ReturnType<typeof barTickPlace>) =>
    chart.orientation === 'vertical'
      ? `translate(${place.x * 100}${chart.frame.across}, calc(${place.y * 100}cqh - 1px)) scaleX(${place.size})`
      : `translate(calc(${place.x * 100}cqw - 1px), ${place.y * 100}cqh) scaleY(${place.size})`
  return (
    <div
      data-slot='bar-chart-tick'
      aria-hidden
      className={cn(plotLayerClassName, 'z-20', className)}
      {...rest}
    >
      <ChartRangeLayer frame={chart.frame} direction={chart.direction}>
        {chart.stops.map((stop) => {
          const value = numberOf(stop.datum?.[dataKey])
          // A row without the value, or one leaving, sinks its tick to zero and fades it, as its bars go.
          const shown =
            chart.entered && !stop.leaving && value !== null && value !== undefined
          const from = barTickPlace(stop.band, zero, chart.orientation, chart.direction)
          const place = shown
            ? barTickPlace(
                stop.band,
                scale.place(value),
                chart.orientation,
                chart.direction,
              )
            : from
          return (
            <span
              key={stop.key}
              data-hidden={shown ? undefined : ''}
              data-dim={
                bar.lights === 'stop' && spotlit !== null && spotlit !== stop.index
                  ? ''
                  : undefined
              }
              data-entering={bar.phase === 'entering' ? '' : undefined}
              className={cn(
                // A ring in the plot's colour keeps the tick apart from the bar it crosses; forced colours keep it, as Canvas.
                'absolute top-0 left-0 bg-foreground shadow-[0_0_0_1.5px_var(--chart-surface,var(--card))] transition-none duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-fade-easing),var(--motion-layout-easing)] group-data-mounted/chart:transition-[background-color,opacity,transform] group-data-mounted/chart:starting:opacity-0 group-data-mounted/chart:starting:[transform:var(--bar-tick-from)] data-hidden:opacity-0 data-dim:bg-muted-foreground data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-fade-easing),var(--motion-draw-easing)] motion-reduce:group-data-mounted/chart:transition-[background-color,opacity] motion-reduce:ease-(--motion-layout-fade-easing) forced-colors:bg-[CanvasText] forced-colors:shadow-[0_0_0_1.5px_Canvas] forced-colors:forced-color-adjust-none',
                chart.orientation === 'vertical'
                  ? cn(
                      'h-0.5 origin-top-left',
                      chart.frame.range ? 'w-full' : 'w-[100cqw]',
                    )
                  : 'h-[100cqh] w-0.5 origin-top-left',
              )}
              style={
                {
                  transform: transformOf(place),
                  '--bar-tick-from': transformOf(from),
                  transitionDelay: cascadeDelay(bar, stop.index),
                } as CSSProperties
              }
            />
          )
        })}
      </ChartRangeLayer>
    </div>
  )
}

// The totals keep room for themselves past the value axis's far end.
BarTotals.declare = ({ format }: BarTotalsProps): ChartPartDeclaration => ({
  room: (chart) => {
    const write = formatterOf(chart.locale, format ?? chart.format)
    const shown = totalled(chart)
    return outsideRoom(
      chart,
      chart.stack === 'expand'
        ? []
        : chart.rows.flatMap((row) => {
            const total = sumOf(shown.map((key) => row[key]))
            return total === null ? [] : [write(total)]
          }),
    )
  },
})

/**
 * Whether each row of a bridge is a total: its category is in `totals`.
 * Throws on what a bridge can't be: on times, stacked, or with a total no
 * row has.
 */
function bridgeTotals(
  props: Pick<BarChartProps, 'data' | 'index' | 'indexType'>,
  stack: ChartStack,
  totals: readonly string[],
): boolean[] {
  if (props.indexType === 'time') {
    throw new Error(
      'A bridge steps through named changes, not times: leave out `indexType="time"`.',
    )
  }
  if (stack !== 'none') {
    throw new Error(
      'A bridge doesn’t stack: its one series runs from each step to the next.',
    )
  }
  const names = props.data.map((row) => String(row[props.index]))
  const unknown =
    props.data.length > 0 ? totals.find((name) => !names.includes(name)) : undefined
  if (unknown !== undefined) {
    throw new Error(
      `\`totals\` names "${unknown}", which no row's \`${props.index}\` has. Name a total by its category.`,
    )
  }
  return names.map((name) => totals.includes(name))
}

/**
 * Where a tick at `along` of the value axis lies across `band`, as fractions
 * of the plot from its physical left and top: the point its line starts
 * from, and the share of the plot it spans.
 */
function barTickPlace(
  band: Band,
  along: number,
  orientation: ChartOrientation,
  direction: ReadingDirection,
) {
  if (orientation === 'vertical') {
    return { x: physicalStart(band, 'inline', direction), y: 1 - along, size: band.size }
  }
  return {
    x: direction === 'rtl' ? 1 - along : along,
    y: physicalStart(band, 'block', direction),
    size: band.size,
  }
}

export {
  Bar,
  BarChart,
  type BarChartProps,
  type BarLabelPosition,
  type BarProps,
  BarTick,
  barTickPlace,
  type BarTickProps,
  BarTotals,
  BridgeKey,
  bridgeTotals,
  ribbonsAllowed,
}
