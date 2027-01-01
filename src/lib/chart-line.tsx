'use client'

import {
  AreaFill,
  type AreaFillElements,
  areaPathThrough,
  fillPeak,
  paintFill,
} from '@/lib/area-fill'
import {
  acrossClassName,
  type AcrossUnit,
  type EntrancePhase,
  useChartActive,
} from '@/lib/chart-base'
import {
  CartesianChartFrame,
  type CartesianChartFrameProps,
  type CartesianChartValue,
  type CartesianStop,
  useCartesian,
} from '@/lib/chart-cartesian'
import { type CartesianModel, markLayer } from '@/lib/chart-frame'
import { seriesPoints } from '@/lib/chart-line-marks'
import { type ChartLive, ChartLiveLayer } from '@/lib/chart-live-clock'
import type { ChartDatum, ReadingDirection } from '@/lib/chart-math'
import { placeInWhole, showsPlace, type ViewSpan } from '@/lib/chart-range'
import { ChartRangeLayer } from '@/lib/chart-range-layer'
import {
  chartSideRoomClassName,
  forcedSeriesColor,
  forcedSeriesTextColor,
  plotLayerClassName,
  type MoveRole,
  seriesColor,
  stepBackInkClassName,
  useFromRest,
  usePointsMove,
} from '@/lib/chart-root'
import { bandCentre } from '@/lib/chart-scale'
import {
  alignLines,
  holdArrivals,
  bridgesThrough,
  type LineCurve,
  type LinePoint,
  lonePointsThrough,
  pathThrough,
  type PathCurve,
  pointsAt,
} from '@/lib/line-path'
import { LivePulse } from '@/lib/live'
import { placeholderBreatheClassName } from '@/lib/placeholder'
import { registerProperties } from '@/lib/run-progress'
import {
  type ComponentProps,
  createContext,
  type CSSProperties,
  memo,
  type ReactNode,
  type RefObject,
  use,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * What the charts drawn as lines share, on the chart core: the Line chart's
 * lines, the Area chart's areas and the Bump chart's ranks. Each series is a line drawn by d3-shape
 * from its points, with a fill under it for an area, and its points move on
 * one CSS transition of a number, `--line-progress`, so the feel, reduced
 * motion and a slowed playback time it as they time everything else. A frame
 * of that transition redraws the paths straight in the page, so nothing
 * re-renders while a line moves. Its paths are drawn in fractions of the
 * plot, in an SVG one unit square stretched over it, with strokes that keep
 * their width, so the server draws the lines the browser does and a plot
 * that changes size never redraws them.
 *
 * When a category is lit, a dot on each series marks it, gliding with the
 * axis's pill. A series brought forward, from the legend or the Bump
 * chart's pointer, stays as it is while every other one steps back whole.
 *
 * Each chart names the variables a buyer tunes after itself
 * (`--line-chart-width`, `--area-chart-width`): the root of each series reads
 * them into the `--trace-*` variables its parts draw with.
 */

/** Which chart a series belongs to, which names the variables it reads. */
type LineFamilyName = 'line-chart' | 'area-chart' | 'bump-chart' | 'composed-chart'

interface LineFamilyValue {
  name: LineFamilyName
  phase: EntrancePhase
  entrance: 'rise' | 'draw' | 'none'
  /** The lit category's dot on each series, by series, which a series' move carries with it. */
  litDots: RefObject<Map<string, HTMLElement>>
  /**
   * A series' points for the categories shown, with their baselines for an
   * area; along zero when `rising`, before the chart's entrance.
   */
  pointsOf: (key: string, rising: boolean) => LinePoint[]
  /** Where a series' lit dot sits on `category`, as a fraction of the plot from its top, or null with no value. */
  topOf: (key: string, stop: CartesianStop) => number | null
  /** Where a second lit dot marks the bottom of a value given as a range, as `topOf` does its top; null for a single value. */
  bottomOf?: (key: string, stop: CartesianStop) => number | null
  /** Where a series lies flat, such as one that arrives on an empty chart, as a fraction of the plot from its top: its axis's baseline. */
  restOf: (key: string) => number
}

/** The key the lit dot on the bottom of a series' range goes by among the lit dots. */
function bottomDotKey(key: string) {
  return `${key}\u0000bottom`
}

const LineFamilyContext = createContext<LineFamilyValue | null>(null)

function useLineFamily() {
  const family = use(LineFamilyContext)
  if (!family) throw new Error('`Line` and `Area` go inside their chart.')
  return family
}

/**
 * A series' points through the stops shown where it has a row, read
 * against its own value axis, as fractions of the plot: an area's baseline
 * too `withBase`, and all along its axis's baseline when it lies `flat`.
 * A stop where only another dataset has a row is skipped, never a gap.
 */
function framePoints(
  chart: Pick<CartesianChartValue, 'current' | 'rowOf'>,
  model: CartesianModel,
  key: string,
  flat: boolean,
  withBase: boolean,
): LinePoint[] {
  const { scale, baseline } = model.valueAxisOf(key)
  return seriesPoints(
    chart.current.filter((stop) => chart.rowOf(key, stop) !== null),
    model.spans[key] ?? [],
    scale,
    baseline,
    flat,
    withBase,
  )
}

/** Where a series' span on `category` ends, its value's far end or with `near` its near end, as a fraction of the plot from its top; null with no value. */
function frameTop(
  model: CartesianModel,
  key: string,
  stop: CartesianStop,
  near = false,
): number | null {
  const span = model.spans[key]?.[stop.index]
  const { scale } = model.valueAxisOf(key)
  return span ? 1 - scale.place(near ? span[0] : span[1]) : null
}

/** Where a series lies flat, as a fraction of the plot from its top: on its axis's baseline. */
function frameRest(model: CartesianModel, key: string): number {
  return 1 - model.valueAxisOf(key).baseline
}

/** The variables a series draws with, read from its chart's own. */
function traceVariables(name: LineFamilyName) {
  return {
    '--trace-width': `var(--${name}-width, 2px)`,
    '--trace-fill-top': `var(--${name}-fill-top, 0.32)`,
    '--trace-fill-bottom': `var(--${name}-fill-bottom, 0.04)`,
  } as CSSProperties
}

/**
 * The frame of a chart drawn as lines: the cartesian frame, with room
 * beside the plot for a dot on the first or last point, the placeholder
 * while it loads, and the dots that mark the lit category.
 */
function LineFamilyFrame({
  family,
  className,
  children,
  ...props
}: Omit<CartesianChartFrameProps, 'slot'> & {
  family: Omit<LineFamilyValue, 'litDots'>
}) {
  const litDots = useRef(new Map<string, HTMLElement>())
  useLayoutEffect(registerLineProperties, [])
  return (
    <LineFamilyContext value={{ ...family, litDots }}>
      <CartesianChartFrame
        slot={family.name}
        // A dot on the first or the last point reaches past the plot, where the pointer finds it too.
        className={cn(
          chartSideRoomClassName,
          '**:data-[slot=chart-columns]:before:absolute **:data-[slot=chart-columns]:before:inset-y-0 **:data-[slot=chart-columns]:before:-inset-x-(--chart-side-room)',
          className,
        )}
        {...props}
      >
        {children}
        <LineLitMarks />
      </CartesianChartFrame>
    </LineFamilyContext>
  )
}

/** The properties the series move on, so their transitions can run them. Once per page. */
function registerLineProperties() {
  registerProperties([
    // Where the lit dots sit across the plot, as a fraction, so they glide between categories.
    {
      name: '--lit-dot-x',
      syntax: '<number>',
      inherits: true,
      initialValue: '0',
    },
  ])
}

/** Everything a series draws for one set of points: the line, the bridges over its gaps, its lone points, its fill, and where its forecast starts. */
interface LineDrawing {
  line: string
  bridges: string
  lone: string
  /** The fill under the line, for an area; empty for a bare line. */
  area: string
  /** Where the fill is strongest, as a fraction of the plot from its top. */
  peak: number
  /** Where the dashed forecast starts, as a fraction of the plot from the reading start, or null with none. */
  split: number | null
}

/** What a series draws through `points`, in fractions of the plot, for an SVG of `unitFrame`. */
function drawingOf(
  points: readonly LinePoint[],
  curve: PathCurve,
  splitKey: string | null,
  fill: boolean,
): LineDrawing {
  const split =
    splitKey === null ? null : (points.find((point) => point.key === splitKey)?.x ?? null)
  return {
    line: pathThrough(points, curve, 1, 1),
    bridges: bridgesThrough(points, 1, 1),
    lone: lonePointsThrough(points, 1, 1),
    area: fill ? areaPathThrough(points, curve, 1, 1) : '',
    peak: fill ? fillPeak(points) : 0,
    split,
  }
}

/**
 * The frame of a series' SVGs: one unit square, stretched over the plot,
 * so a path drawn in fractions of it fills it at any size. Every stroke in
 * it keeps its width with `non-scaling-stroke`, dashes and round caps too.
 */
const unitFrame = { viewBox: '0 0 1 1', preserveAspectRatio: 'none' } as const

/** The elements a series redraws on each frame of a move. */
interface LineElements {
  paths: RefObject<(SVGPathElement | null)[]>
  bridges: RefObject<SVGPathElement | null>
  lone: RefObject<SVGPathElement | null>
  splits: RefObject<(SVGRectElement | null)[]>
  /** The fill's path and gradient, for an area. */
  fill: AreaFillElements
  dots: RefObject<Map<string, HTMLElement>>
  across: AcrossUnit
  /** The series' dots on the lit category, if they show: on its top, and on the bottom of a range. */
  litDots: () => readonly [HTMLElement | undefined, HTMLElement | undefined]
  /** A live series' hold, from its newest point on to the plot's end, at that point's value. */
  hold: RefObject<HTMLElement | null>
  /** The pulse where the hold meets the plot's end. */
  tip: RefObject<HTMLElement | null>
  /** The fill under a live area's hold. */
  holdFill: AreaFillElements
}

/**
 * Writes a drawing and its points into the series' elements. While the
 * series is `moving`, the lit category's dot rides on it; after, it goes
 * back to where the chart places it.
 */
function paint(
  elements: LineElements,
  drawing: LineDrawing,
  points: readonly LinePoint[],
  moving = false,
) {
  for (const path of elements.paths.current) path?.setAttribute('d', drawing.line)
  elements.bridges.current?.setAttribute('d', drawing.bridges)
  elements.lone.current?.setAttribute('d', drawing.lone)
  paintFill(elements.fill, drawing.area, drawing.peak)
  const [solid, dashed] = elements.splits.current
  if (drawing.split !== null) {
    solid?.setAttribute('width', String(Math.max(0, drawing.split + SPLIT_BLEED)))
    dashed?.setAttribute('x', String(drawing.split))
  }
  for (const point of points) {
    if (point.key === null) continue
    const dot = elements.dots.current.get(point.key)
    if (dot) dot.style.translate = dotPlace(point, elements.across)
  }
  const newest = points.filter((point) => point.defined).at(-1)
  if (newest) {
    const hold = elements.hold.current
    if (hold) hold.style.translate = `${percentOf(newest.x)}cqw ${percentOf(newest.y)}cqh`
    const tip = elements.tip.current
    if (tip) tip.style.translate = `100cqw ${percentOf(newest.y)}cqh`
    paintFill(elements.holdFill, drawing.area && holdArea(newest), drawing.peak)
  }
  paintLitDots(elements.litDots(), points, moving)
}

/**
 * Carries a series' lit dots, on its top and on the bottom of a range, with
 * its points while it is `moving`; after, they go back to where the chart
 * places them.
 */
function paintLitDots(
  [top, bottom]: readonly [HTMLElement | undefined, HTMLElement | undefined],
  points: readonly LinePoint[],
  moving: boolean,
) {
  for (const [litDot, heightOf] of [
    [top, (point: LinePoint) => point.y],
    [bottom, (point: LinePoint) => point.base],
  ] as const) {
    if (!litDot) continue
    const lit = moving
      ? points.find((point) => point.key === litDot.dataset.key)
      : undefined
    const height = lit && heightOf(lit)
    if (height !== undefined) {
      litDot.dataset.moving = ''
      litDot.style.setProperty('--lit-dot-y', `${height * 100}cqh`)
    } else {
      delete litDot.dataset.moving
      litDot.style.removeProperty('--lit-dot-y')
    }
  }
}

/** How far past the plot's edges a series' clips reach, as a share of the plot, so its caps aren't cut. */
const SPLIT_BLEED = 1

/**
 * Moves a series' elements to `to` whenever it changes: from wherever they
 * are, even halfway through a move, on the frames of `--line-progress`. A
 * change of curve alone redraws at once.
 */
function useLineMove(
  role: MoveRole,
  elements: LineElements,
  to: readonly LinePoint[],
  curve: PathCurve,
  splitKey: string | null,
  fill: boolean,
  start: readonly LinePoint[],
  origin: number,
  holds: boolean,
) {
  // The plot share the points last drawn were placed from, as the time a live chart draws its
  // rows against moves on: the points on screen move with it, so the move starts where they are.
  const drawnFrom = useRef(origin)
  usePointsMove(
    role,
    to,
    to
      .map(
        (point) =>
          `${point.key}:${point.x.toFixed(5)}:${point.y.toFixed(5)}:${point.base?.toFixed(5)}:${point.defined}`,
      )
      .join('|'),
    start,
    `${curve}|${splitKey}|${fill}`,
    {
      align: (from, next) => {
        const shift = drawnFrom.current - origin
        drawnFrom.current = origin
        const drawn =
          shift === 0 ? from : from.map((point) => ({ ...point, x: point.x + shift }))
        const aligned = alignLines(drawn, next, curve)
        return holds ? holdArrivals(aligned, drawn) : aligned
      },
      at: pointsAt,
      draw: (points, moving) =>
        paint(elements, drawingOf(points, curve, splitKey, fill), points, moving),
    },
  )
}

interface LineSeriesProps extends Omit<ComponentProps<'div'>, 'children' | 'color'> {
  /** The key of this series' values in the data, and of its entry in the config. */
  dataKey: string
  /** How the line runs between its points: a smooth curve that never overshoots them, straight, or in steps. */
  curve?: LineCurve
  /**
   * Marks every point with a dot, not only the one lit; `'last'` marks only
   * the last value, as a sparkline's end dot does, and `'live'` rings that
   * dot too while the value is still coming in. A chart with a `window` says
   * it is live at the plot's end already, so its dot never rings.
   */
  dots?: boolean | 'last' | 'live'
  /** Draws the whole line dashed, such as a target or last year's line. */
  dashed?: boolean
  /** The key of the first category that is a forecast: the line is dashed from the one before it on. */
  forecastFrom?: string
  /** Bridges each gap a missing value leaves with a dashed line, in place of a break. */
  connectNulls?: boolean
  /**
   * The series' own rows, on an x of times, in place of the chart's: each
   * with the chart's `index` and the series' `dataKey`, in time order, such
   * as a trend of two points or a second stream. Its line runs through its
   * own times only.
   */
  data?: readonly ChartDatum[]
}

/**
 * One series, in the series' colour: a layer of the plot holding its fill
 * for an area, its line, a dashed bridge over each missing value, and a dot
 * on each point. It steps back while another series is brought forward.
 */
function LineSeries({
  dataKey,
  data,
  curve = 'monotone',
  dots = false,
  dashed = false,
  forecastFrom,
  connectNulls = false,
  fill = false,
  className,
  style,
  ...props
}: Omit<LineSeriesProps, 'curve'> & {
  /** How the line runs between its points, a bump chart's S among them. */
  curve?: PathCurve
  /** Fills the area under the line, down to its baseline. */
  fill?: boolean
}) {
  const chart = useCartesian()
  const family = useLineFamily()
  const id = useId().replaceAll(':', '')
  const hidden = chart.hidden.includes(dataKey)
  const rising = !chart.entered && family.entrance === 'rise'
  // While the chart loads, the series folds into the placeholder's and fades, and grows back
  // out of it when the data arrives.
  const loading = chart.status === 'loading'
  const drawn = chart.status === 'ready' || chart.status === 'hidden' || loading
  const { pointsOf } = family
  // The placeholder fills the plot, which shows this much of the series' layer.
  const { start: viewStart, end: viewEnd } = chart.frame.view
  // Worked out again only when the data, the scale or the size change, never on a hover over the plot.
  const to = useMemo(
    () =>
      loading
        ? placeholderPoints(fill, { start: viewStart, end: viewEnd })
        : drawn
          ? pointsOf(dataKey, rising)
          : [],
    // `pointsOf` is made again whenever the chart's data, scale or shown series change.
    [pointsOf, dataKey, rising, loading, drawn, fill, viewStart, viewEnd],
  )
  const first = to.findIndex((point) => point.key === forecastFrom)
  const splitKey = first > 0 ? (to[first - 1]?.key ?? null) : null
  // A forecast from the first category on is the whole line.
  const allForecast = first === 0
  const paths = useRef<(SVGPathElement | null)[]>([])
  const bridges = useRef<SVGPathElement>(null)
  const lone = useRef<SVGPathElement>(null)
  const splits = useRef<(SVGRectElement | null)[]>([])
  // Each ref is its own call: the React Compiler keeps an object it builds once, skipping hooks
  // written inside it.
  const fillPath = useRef<SVGPathElement>(null)
  const fillGradient = useRef<SVGLinearGradientElement>(null)
  const fillElements = { path: fillPath, gradient: fillGradient }
  const dotElements = useRef(new Map<string, HTMLElement>())
  const hold = useRef<HTMLSpanElement>(null)
  const tip = useRef<HTMLSpanElement>(null)
  const holdFillPath = useRef<SVGPathElement>(null)
  const holdFillGradient = useRef<SVGLinearGradientElement>(null)
  const holdFill = { path: holdFillPath, gradient: holdFillGradient }
  const live = chart.frame.live
  const rest = family.restOf(dataKey)
  // Where a series that arrives on an empty chart starts: flat along its baseline.
  const start = useMemo(
    () =>
      to.map((point) => ({
        ...point,
        y: rest,
        ...(point.base === undefined ? {} : { base: rest }),
      })),
    [to, rest],
  )
  useLineMove(
    // The entrance draws the lines along their length, as a live chart draws each row in from
    // the line's end; every other change moves them.
    family.phase === 'entering' || live ? 'draw' : 'layout',
    {
      paths,
      bridges,
      lone,
      splits,
      fill: fillElements,
      dots: dotElements,
      across: chart.frame.across,
      litDots: () => [
        family.litDots.current.get(dataKey),
        family.litDots.current.get(bottomDotKey(dataKey)),
      ],
      hold,
      tip,
      holdFill,
    },
    to,
    curve,
    splitKey,
    fill,
    start,
    live ? live.anchor / live.window : 0,
    live !== null && chart.status === 'ready',
  )
  const drawing = useMemo(
    () => drawingOf(to, curve, splitKey, fill),
    [to, curve, splitKey, fill],
  )
  if (!drawn) return null
  const slot = chart.series.indexOf(dataKey)
  // The series steps back, whole, while another is brought forward.
  const stepsBack = chart.emphasis !== null && chart.emphasis !== dataKey
  const pathClass =
    'fill-none stroke-current [stroke-width:calc(var(--trace-width)*var(--trace-weight,1))] [stroke-linecap:round] [stroke-linejoin:round] [vector-effect:non-scaling-stroke]'
  const splitAt = drawing.split ?? 0
  return (
    <div
      data-slot={`${family.name}-series`}
      data-series={dataKey}
      data-own={data ? '' : undefined}
      data-hidden={hidden || loading ? '' : undefined}
      aria-hidden
      className={cn(
        plotLayerClassName,
        fill ? markLayer.area : markLayer.line,
        'transition-opacity duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-hidden:opacity-0',
        className,
      )}
      style={
        {
          '--mark-color': seriesColor(dataKey),
          ...traceVariables(family.name),
          ...style,
        } as CSSProperties
      }
      {...props}
    >
      {/* Rows past the plot's end, as arrive while it is held, wait out of sight. */}
      <ChartLiveLayer live={live} direction={chart.direction} reach='plot'>
        <EntranceWipe draws={family.entrance === 'draw'}>
          <ChartRangeLayer frame={chart.frame} direction={chart.direction}>
            <svg
              {...unitFrame}
              data-entering={family.phase === 'entering' ? '' : undefined}
              data-dim={stepsBack ? '' : undefined}
              className={cn(
                'absolute inset-0 size-full overflow-visible text-(--mark-ink) transition-[color] duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) forced-colors:data-dim:[--trace-weight:0.5] data-entering:duration-(--motion-draw-duration) data-entering:ease-(--motion-draw-fade-easing)',
                stepBackInkClassName,
                forcedSeriesTextColor(slot),
              )}
            >
              {splitKey && (
                <defs>
                  <clipPath id={`${id}-solid`}>
                    <rect
                      ref={(element) => {
                        splits.current[0] = element
                      }}
                      x={-SPLIT_BLEED}
                      y={-SPLIT_BLEED}
                      width={splitAt + SPLIT_BLEED}
                      height={1 + SPLIT_BLEED * 2}
                    />
                  </clipPath>
                  <clipPath id={`${id}-dashed`}>
                    <rect
                      ref={(element) => {
                        splits.current[1] = element
                      }}
                      x={splitAt}
                      y={-SPLIT_BLEED}
                      width={1 + SPLIT_BLEED}
                      height={1 + SPLIT_BLEED * 2}
                    />
                  </clipPath>
                </defs>
              )}
              <g transform={mirror(chart.direction)}>
                {fill && (
                  <AreaFill
                    id={`${id}-fill`}
                    path={drawing.area}
                    peak={drawing.peak}
                    height={1}
                    elements={fillElements}
                  />
                )}
                {connectNulls && (
                  <path
                    ref={bridges}
                    d={drawing.bridges}
                    className={cn(pathClass, 'opacity-60 [stroke-dasharray:2_4]')}
                  />
                )}
                <path
                  ref={(element) => {
                    paths.current[0] = element
                  }}
                  d={drawing.line}
                  clipPath={splitKey ? `url(#${id}-solid)` : undefined}
                  className={cn(
                    pathClass,
                    (dashed || allForecast) && '[stroke-dasharray:6_5]',
                  )}
                />
                <path
                  ref={lone}
                  d={drawing.lone}
                  className='fill-none stroke-current [stroke-width:calc(var(--trace-width)*3)] [stroke-linecap:round] [vector-effect:non-scaling-stroke]'
                />
                {splitKey && (
                  <path
                    ref={(element) => {
                      paths.current[1] = element
                    }}
                    d={drawing.line}
                    clipPath={`url(#${id}-dashed)`}
                    className={cn(pathClass, '[stroke-dasharray:6_5]')}
                  />
                )}
              </g>
            </svg>
          </ChartRangeLayer>
          {dots && chart.status === 'ready' && !hidden && (
            <ChartRangeLayer frame={chart.frame} direction={chart.direction} reach='room'>
              <LineDots
                dataKey={dataKey}
                points={to}
                dots={dotElements}
                last={dots === 'last' || dots === 'live'}
                live={dots === 'live' && !live}
                slot={slot}
                dimmed={stepsBack}
              />
            </ChartRangeLayer>
          )}
        </EntranceWipe>
      </ChartLiveLayer>
      {live && chart.status === 'ready' && !hidden && (
        <LineHold
          id={`${id}-fill-hold`}
          hold={hold}
          tip={tip}
          fill={fill ? { elements: holdFill, peak: drawing.peak } : null}
          points={to}
          live={live}
          fresh={live.fresh(dataKey)}
          slot={slot}
          dimmed={stepsBack}
        />
      )}
    </div>
  )
}

/**
 * A live series' hold: a faint line that carries its newest value on to the
 * plot's end, where a pulse says it is live, so the line always reaches now
 * and its end only moves up or down as each row lands. It shows while the
 * plot runs with the clock and rows keep arriving, and fades once it is
 * held, stopped or its own stream goes quiet, since it then says nothing true.
 * Under an area, the fill holds with it. It is not data: the tooltip and the
 * table read only the rows.
 */
function LineHold({
  id,
  hold,
  tip,
  fill,
  points,
  live,
  fresh,
  slot,
  dimmed,
}: {
  id: string
  hold: RefObject<HTMLSpanElement | null>
  tip: RefObject<HTMLSpanElement | null>
  fill: { elements: AreaFillElements; peak: number } | null
  points: readonly LinePoint[]
  live: ChartLive
  /** Whether the rows the series is drawn from are still arriving: its own, or the chart's. */
  fresh: boolean
  slot: number
  dimmed: boolean
}) {
  const { direction } = useCartesian()
  const newest = points.filter((point) => point.defined).at(-1)
  if (!newest) return null
  const shown = live.rest === null && fresh
  const flip = direction === 'rtl' && '-scale-x-100'
  return (
    <div
      data-slot='chart-live-hold'
      data-shown={shown ? '' : undefined}
      data-dim={dimmed ? '' : undefined}
      className={cn(
        forcedSeriesTextColor(slot),
        'pointer-events-none absolute inset-0 text-(--mark-ink) opacity-0 transition-[color,opacity] duration-(--motion-exit-duration) ease-(--motion-exit-fade-easing) data-shown:opacity-100 data-shown:duration-(--motion-enter-duration) data-shown:ease-(--motion-enter-fade-easing)',
        stepBackInkClassName,
      )}
    >
      <ChartLiveLayer live={live} direction={direction} reach='plot'>
        <div className={cn('absolute inset-0', flip)}>
          {fill && (
            <svg {...unitFrame} className='absolute inset-0 size-full overflow-visible'>
              <AreaFill
                id={id}
                path={holdArea(newest)}
                peak={fill.peak}
                height={1}
                elements={fill.elements}
              />
            </svg>
          )}
          {/* As long as the plot is wide, so it runs on to the plot's end from anywhere on it. */}
          <span
            ref={hold}
            className='absolute -top-[calc(var(--trace-width)/2)] left-0 h-(--trace-width) w-[100cqw] rounded-full bg-current opacity-35 forced-colors:bg-[CanvasText]'
            style={{ translate: `${percentOf(newest.x)}cqw ${percentOf(newest.y)}cqh` }}
          />
        </div>
      </ChartLiveLayer>
      <DotRoom>
        <span
          ref={tip}
          data-slot='chart-live-tip'
          className='absolute top-0 left-0 size-0'
          style={{ translate: `100cqw ${percentOf(newest.y)}cqh` }}
        >
          <LivePulse live={shown} className='absolute -top-1 -left-1 size-2' />
        </span>
      </DotRoom>
    </div>
  )
}

/** The fill under a hold: from its point on by a plot's width, down to the point's baseline, in a unit frame. */
function holdArea(point: LinePoint) {
  return `M${point.x},${point.y}H${point.x + 1}V${point.base ?? 1}H${point.x}Z`
}

/** The transform that runs a series' unit frame from the right, in right to left. */
function mirror(direction: ReadingDirection) {
  return direction === 'rtl' ? 'translate(1 0) scale(-1 1)' : undefined
}

/**
 * The chart's first appearance with `entrance='draw'`, when it `draws`: the
 * marks are wiped in on `draw`, from the reading start or, where the stops
 * run down the page, from the top, and stay whole from then on. It shows
 * 0.75rem past the plot by its clip alone, so its box never scrolls the page.
 */
function EntranceWipe({ draws, children }: { draws: boolean; children: ReactNode }) {
  const chart = useCartesian()
  if (!draws) return children
  return (
    <div
      data-entered={chart.entered ? '' : undefined}
      className={cn(
        'absolute inset-0 [container-type:size] transition-[clip-path] duration-(--motion-draw-duration) ease-(--motion-draw-easing) motion-reduce:transition-none',
        chart.orientation === 'horizontal'
          ? '[clip-path:inset(-0.75rem_-0.75rem_calc(100%+0.75rem)_-0.75rem)] data-entered:[clip-path:inset(-0.75rem)]'
          : chart.direction === 'rtl'
            ? '[clip-path:inset(-0.75rem_-0.75rem_-0.75rem_calc(100%+0.75rem))] data-entered:[clip-path:inset(-0.75rem)]'
            : '[clip-path:inset(-0.75rem_calc(100%+0.75rem)_-0.75rem_-0.75rem)] data-entered:[clip-path:inset(-0.75rem)]',
      )}
    >
      {children}
    </div>
  )
}

/**
 * Dots over the plot, cut at the room the frame keeps for them beside it, so
 * a ring that breathes past the chart never makes the page scroll.
 */
function DotRoom({ children }: { children: ReactNode }) {
  const { direction } = useCartesian()
  return (
    <div className='absolute inset-y-0 -inset-x-(--chart-side-room) overflow-x-clip'>
      <div
        className={cn(
          'absolute inset-y-0 inset-x-(--chart-side-room)',
          direction === 'rtl' && '-scale-x-100',
        )}
      >
        {children}
      </div>
    </div>
  )
}

/**
 * A dot on each of a series' points, moved with it on each frame, or with
 * `last` a solid one on its last value only, which rings while `live`.
 */
const LineDots = memo(function LineDots({
  dataKey,
  points,
  dots,
  last,
  live,
  slot,
  dimmed,
}: {
  dataKey: string
  points: readonly LinePoint[]
  dots: RefObject<Map<string, HTMLElement>>
  last: boolean
  /** The last dot rings, and fades its ring where it is once off. */
  live: boolean
  slot: number
  /** Every dot steps back, while another series is brought forward. */
  dimmed: boolean
}) {
  const {
    frame: { range, view, across },
  } = useCartesian()
  const final = points.map((point) => point.defined).lastIndexOf(true)
  return (
    <DotRoom>
      {points.map((point, at) =>
        point.defined && (!last || at === final) ? (
          <span
            key={point.key}
            ref={(element) => {
              if (!element || point.key === null) return
              dots.current.set(point.key, element)
              return () => {
                if (point.key !== null && dots.current.get(point.key) === element)
                  dots.current.delete(point.key)
              }
            }}
            data-dim={dimmed ? '' : undefined}
            data-series={dataKey}
            className={cn(
              forcedSeriesTextColor(slot),
              acrossClassName[across],
              'absolute top-0 left-0 transition-[color] duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) text-(--mark-ink)',
              // The next row's dot, past the edge in the room kept for the last one's.
              range && !showsPlace(point.x, view) && 'invisible',
              stepBackInkClassName,
            )}
            style={{ translate: dotPlace(point, across) }}
          >
            {/* Behind the dot, the same size, so its ring breathes out past the dot's edge. */}
            {last && <LivePulse live={live} className='absolute -top-1 -left-1 size-2' />}
            <span
              className={cn(
                'absolute -top-1 -left-1 size-2 rounded-full',
                last
                  ? cn('ring-background bg-current ring-2', forcedSeriesColor(slot))
                  : 'bg-background border-2 border-current',
              )}
            />
          </span>
        ) : null,
      )}
    </DotRoom>
  )
})

/** The lit dots of a line family's series, which its series' moves carry. */
function LineLitMarks() {
  const family = useLineFamily()
  return (
    <LitDots
      slot={`${family.name}-lit`}
      dots={family.litDots}
      topOf={family.topOf}
      bottomOf={family.bottomOf}
      style={traceVariables(family.name)}
    />
  )
}

/**
 * What marks the lit category on a chart of lines or layers: a dot on each
 * shown series where it crosses the category, on its top, and on the bottom
 * of a range. They glide from category to category with the tooltip, appear
 * in place after a rest, and fade where they are when the pointer leaves.
 * Each is kept in `dots` under its series' key, so the series' move carries
 * it (`paintLitDots`).
 */
function LitDots({
  slot,
  dots,
  topOf,
  bottomOf,
  style,
}: {
  slot: string
  dots: RefObject<Map<string, HTMLElement>>
  topOf: (key: string, stop: CartesianStop) => number | null
  bottomOf?: (key: string, stop: CartesianStop) => number | null
  style?: CSSProperties
}) {
  const chart = useCartesian()
  const at = useChartActive().spotlit
  const marks = useRef<HTMLDivElement>(null)
  const fromRest = useFromRest(at)
  // The category last lit, where the marks stay while they fade out.
  const [last, setLast] = useState(at)
  if (at !== null && at !== last) setLast(at)
  const shownAt = at ?? last
  const category = shownAt === null ? undefined : chart.current[shownAt]
  if (chart.status !== 'ready' || !category || !chart.entered) return null
  const { range, view } = chart.frame
  const centre = bandCentre(category.band)
  const x = chart.direction === 'rtl' ? 1 - centre : centre
  const shown = chart.series.filter((key) => !chart.hidden.includes(key))
  const move =
    'absolute top-0 left-0 transition-[translate] duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-snap:transition-none motion-reduce:transition-none'
  const snap = fromRest ? '' : undefined
  return (
    <div
      ref={marks}
      aria-hidden
      data-slot={slot}
      data-hidden={at === null ? '' : undefined}
      className={cn(
        plotLayerClassName,
        'z-20 transition-opacity duration-(--motion-enter-duration) ease-(--motion-enter-easing) data-hidden:opacity-0 data-hidden:duration-(--motion-exit-duration) data-hidden:ease-(--motion-exit-easing)',
      )}
      style={style}
    >
      <ChartLiveLayer live={chart.frame.live} direction={chart.direction}>
        <ChartRangeLayer frame={chart.frame} direction={chart.direction} reach='room'>
          {/* Across the plot, the dots move on a property, so they turn back smoothly when a glide
          changes course. */}
          <div
            data-snap={snap}
            className='absolute inset-0 transition-[--lit-dot-x] duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-snap:transition-none motion-reduce:transition-none'
            style={{ '--lit-dot-x': x } as CSSProperties}
          >
            {shown.flatMap((key) => {
              // A series with no row here marks its nearest own row, as the tooltip reads it.
              const near = chart.nearOf(key, category)
              const top = near && topOf(key, near)
              const bottom = (near && bottomOf?.(key, near)) ?? null
              if (!near || top === null) return []
              // Its own row's distance from the lit one, as a share of the plot.
              const shift = (bandCentre(near.band) - centre) / (view.end - view.start)
              const dx = chart.direction === 'rtl' ? -shift : shift
              const dot = (name: string, y: number) => (
                <span
                  key={name}
                  className={cn(
                    'absolute top-0 left-0',
                    range
                      ? 'h-0 w-full [translate:calc(var(--lit-dot-x)*100%)_0]'
                      : 'size-0 [translate:calc(var(--lit-dot-x)*100cqw)_0]',
                  )}
                >
                  <span
                    ref={(element) => {
                      if (!element) return
                      dots.current.set(name, element)
                      return () => {
                        if (dots.current.get(name) === element) dots.current.delete(name)
                      }
                    }}
                    data-key={near.key}
                    data-snap={snap}
                    // While the series moves, it carries the dot on `--lit-dot-y`, frame by frame.
                    className={cn(move, 'size-0 data-moving:transition-none')}
                    style={
                      {
                        translate: `${dx * 100}cqw var(--lit-dot-y, ${y * 100}cqh)`,
                        '--mark-color': seriesColor(key),
                      } as CSSProperties
                    }
                  >
                    {/* A series that steps back while another is brought forward takes its dot with it. */}
                    <span
                      data-dim={
                        chart.emphasis !== null && chart.emphasis !== key ? '' : undefined
                      }
                      className={cn(
                        'bg-(--mark-ink) ring-background absolute -top-1 -left-1 size-2 rounded-full ring-2 transition-[background-color] duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)',
                        stepBackInkClassName,
                        forcedSeriesColor(chart.series.indexOf(key)),
                      )}
                    />
                  </span>
                </span>
              )
              return bottom === null
                ? [dot(key, top)]
                : [dot(key, top), dot(bottomDotKey(key), bottom)]
            })}
          </div>
        </ChartRangeLayer>
      </ChartLiveLayer>
    </div>
  )
}

/** The placeholder's line while the data loads, as fractions of the plot: a fixed, gentle rise, so it reads as a chart. */
const PLACEHOLDER_VALUES = [0.38, 0.52, 0.46, 0.64, 0.58, 0.72, 0.66] as const

/** The placeholder's points across `view`, with a baseline along the plot's bottom when it is `filled`. */
function placeholderPoints(
  filled = false,
  view: ViewSpan = { start: 0, end: 1 },
): LinePoint[] {
  return PLACEHOLDER_VALUES.map((value, at) => ({
    key: null,
    x: placeInWhole(at / (PLACEHOLDER_VALUES.length - 1), view),
    y: 1 - value,
    ...(filled ? { base: 1 } : {}),
    defined: true,
  }))
}

/**
 * The placeholder while the data loads: a soft line breathing slowly, with
 * a soft fill under it for an area, which the series grow out of when the
 * data arrives.
 */
function LinePlaceholder({ name, fill }: { name: LineFamilyName; fill: boolean }) {
  const id = useId().replaceAll(':', '')
  const points = placeholderPoints(fill)
  return (
    <div
      data-slot={`${name}-placeholder`}
      aria-hidden
      className={cn(
        plotLayerClassName,
        'z-10 transition-opacity duration-(--motion-enter-duration) ease-(--motion-enter-easing) group-data-mounted/chart:starting:opacity-0',
      )}
      style={traceVariables(name)}
    >
      <div
        className={cn(
          'text-foreground/10 dark:text-foreground/15 absolute inset-0 forced-colors:text-[GrayText]!',
          placeholderBreatheClassName,
        )}
      >
        {/* The line is already a faint tint, so its fill is drawn stronger under it. */}
        <svg
          {...unitFrame}
          className='absolute inset-0 size-full overflow-visible [--trace-fill-top:0.6] [--trace-fill-bottom:0.15]'
        >
          {fill && (
            <AreaFill
              id={`${id}-fill`}
              path={areaPathThrough(points, 'monotone', 1, 1)}
              peak={fillPeak(points)}
              height={1}
            />
          )}
          <path
            d={pathThrough(points, 'monotone', 1, 1)}
            className='fill-none stroke-current [stroke-width:var(--trace-width)] [stroke-linecap:round] [vector-effect:non-scaling-stroke]'
          />
        </svg>
      </div>
    </div>
  )
}

/** A place from 0 to 1 as a percentage, rounded so the server and the browser write the same style. */
function percentOf(place: number) {
  return Math.round(place * 1e6) / 1e4
}

/** Where a point's dot sits: its `translate`, with its place across in `unit`. */
function dotPlace(point: LinePoint, unit: AcrossUnit) {
  return `${percentOf(point.x)}${unit} ${percentOf(point.y)}cqh`
}

export {
  framePoints,
  mirror,
  registerLineProperties,
  unitFrame,
  frameRest,
  frameTop,
  EntranceWipe,
  LineFamilyFrame,
  type LineFamilyName,
  type LineFamilyValue,
  LinePlaceholder,
  LineSeries,
  LitDots,
  paintLitDots,
  type LineSeriesProps,
  useLineFamily,
}
