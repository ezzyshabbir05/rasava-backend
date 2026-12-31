'use client'

import { barBand, type BarMarkKind } from '@/lib/chart-bar-marks'
import {
  acrossClassName,
  type AcrossUnit,
  type ChartFrame,
  type EntrancePhase,
  missingMarkClassName,
} from '@/lib/chart-base'
import type { CartesianChartValue, CartesianStop } from '@/lib/chart-cartesian'
import type { CartesianModel } from '@/lib/chart-frame'
import {
  type ChartLive,
  ChartLiveLayer,
  LIVE_SPAN,
} from '@/lib/chart-live-clock'
import {
  addsUp,
  type ChartOrientation,
  type ChartPattern,
  numberOf,
  physicalStart,
  plotPoint,
  rangeOf,
  type ReadingDirection,
  type Span,
} from '@/lib/chart-math'
import { bandInWhole, type ViewSpan } from '@/lib/chart-range'
import { ChartRangeLayer } from '@/lib/chart-range-layer'
import {
  type ChartRootState,
  forcedSeriesColor,
  patternStyle,
  plotLayerClassName,
  stepBackInkClassName,
} from '@/lib/chart-root'
import { type Band, bandAt } from '@/lib/chart-scale'
import {
  placeholderBreatheClassName,
  placeholderFillClassName,
} from '@/lib/placeholder'
import { createContext, type CSSProperties, memo, type ReactNode, use } from 'react'

import { cn } from '@/lib/utils'

/*
 * What the charts drawn as bars share: a bar as the clip of a layer as large
 * as the plot, its shape that dims, rises and glides, the label on its end,
 * the mark of a missing value and the placeholder's bars. The Bar chart and
 * the Funnel chart draw with it, so every bar looks and moves the same.
 */

const PLACEHOLDER_COUNT = 7

/** What a chart's bars stand in, which every `Bar` reads: the Bar chart's and the Composed chart's. */
interface BarFrameValue {
  /** The frame the bars stand in: each series' spans, a hidden one where it would sit, so it shrinks into place and grows back out of it, and the axis it is read against. */
  model: CartesianModel
  /** Its bars' kind of mark, which says what each bar's label reads. */
  kind: BarMarkKind
  phase: EntrancePhase
  /** The chart was loading, so its bars grow out of the placeholder. */
  fromPlaceholder: boolean
  entrance: 'rise' | 'cascade' | 'none'
  /** How far through the cascade each category's bars start, by its place in the data. */
  cascade: readonly number[]
  /** The share of `draw` a cascade's bars start over, as CSS: its chart's variable, with its default. */
  cascadeSpan: string
  barGap: number
  /**
   * What the pointer and the keys light: a stop's bars, the rest stepping
   * back, or a series' bars across every stop, as a Bar chart's ribbons do.
   */
  lights: 'stop' | 'series'
}

const BarFrameContext = createContext<BarFrameValue | null>(null)

function useBarFrame() {
  const bar = use(BarFrameContext)
  if (!bar) throw new Error('`Bar` goes inside a `BarChart` or a `ComposedChart`.')
  return bar
}

/** Which way a chart's bars lie and its text reads, which places and rounds them. */
interface BarLayout {
  orientation: ChartOrientation
  direction: ReadingDirection
}

/** What a bar's clip is drawn in: its layout, and the frame whose range layer it stands in, if it shows one. */
interface BarClipLayout extends BarLayout {
  frame: Pick<ChartFrame, 'range'>
}

/** What a chart's labels are fitted to: its bars' layout, the plot's size and its text, and how many stops share it. */
type BarLabelLayout = BarLayout &
  Pick<ChartRootState, 'plotSize' | 'textWidth'> & {
    current: readonly unknown[]
  }

/** Where a bar stands: the band it takes and the span of the value axis it covers, as fractions. */
interface BarPlace {
  band: Band
  from: number
  to: number
}

/**
 * A bar's place in its layer: on a live chart, a box `LIVE_SPAN` plots wide
 * from the plot's reading start, so a bar past the plot's end, which the
 * clock will bring into view, isn't clipped away.
 */
function liveBand(place: BarPlace, live: ChartLive | null): BarPlace {
  if (!live) return place
  const { start, size } = place.band
  return {
    ...place,
    band: { start: start / LIVE_SPAN, size: size / LIVE_SPAN },
  }
}

/**
 * The layer a series' bars move in: on a live chart, the clock's layer with a
 * box `LIVE_SPAN` plots wide inside it, which `liveBand`'s places are
 * fractions of; on a chart that shows a range, its layer; otherwise the
 * bars, as they are.
 */
function BarLayer({
  frame,
  direction,
  children,
}: {
  frame: ChartFrame
  direction: ReadingDirection
  children: ReactNode
}) {
  const { live } = frame
  if (!live) {
    return (
      <ChartRangeLayer frame={frame} direction={direction}>
        {children}
      </ChartRangeLayer>
    )
  }
  return (
    <ChartLiveLayer live={live} direction={direction} reach='plot'>
      <div
        className='absolute inset-y-0 start-0 [container-type:size]'
        style={{ width: `${LIVE_SPAN * 100}%` }}
      >
        {children}
      </div>
    </ChartLiveLayer>
  )
}

/** The stretch of the period a chart's range layers rest on, held through a drag so no bar's shape changes under it; null on a chart with no range. */
function layerView({ range }: Pick<ChartFrame, 'range'>): ViewSpan | null {
  return range && range.settled
}

/** The chart as its labels fit it: with a range, its plot as wide as the whole period needs. */
function layerChart<Chart extends Pick<CartesianChartValue, 'frame' | 'plotSize'>>(
  chart: Chart,
): Chart {
  const view = layerView(chart.frame)
  if (!view) return chart
  const { width, height } = chart.plotSize
  return { ...chart, plotSize: { width: width / (view.end - view.start), height } }
}

/** The bar's shape as a clip, rounded at the end its value reaches. */
function barClip(chart: BarClipLayout, place: BarPlace, outermost: boolean) {
  const insets = barInsets(
    place.band,
    place.from,
    place.to,
    chart.orientation,
    chart.direction,
  )
  const positive = place.to >= place.from
  const corners = outermost
    ? roundCorners(chart.orientation, chart.direction, positive)
    : ([false, false, false, false] as const)
  const far =
    place.to === place.from
      ? undefined
      : farSide(chart.orientation, chart.direction, positive)
  return barClipPath(insets, corners, chart.orientation, far, layerView(chart.frame))
}

/**
 * The placeholder while the data loads: one bar for each of a few
 * categories, at uneven heights, breathing slowly. It fades in while the
 * bars there were shrink away, and the real bars grow out of it when the
 * data arrives.
 */
function BarPlaceholder({
  chart,
  values = placeholderValues(PLACEHOLDER_COUNT),
}: {
  chart: BarLayout
  /** The bars' lengths, as fractions of the plot. */
  values?: readonly number[]
}) {
  return (
    <div
      data-slot='bar-chart-placeholder'
      aria-hidden
      className={cn(
        plotLayerClassName,
        'z-10 transition-opacity duration-(--motion-enter-duration) ease-(--motion-enter-easing) group-data-mounted/chart:starting:opacity-0',
      )}
    >
      <div className={cn('absolute inset-0', placeholderBreatheClassName)}>
        {values.map((value, at) => (
          <div
            // oxlint-disable-next-line react/no-array-index-key -- a fixed row
            key={at}
            className={cn('absolute inset-0', placeholderFillClassName)}
            style={{
              clipPath: placeholderClip(chart, at, value, values.length, null),
            }}
          />
        ))}
      </div>
    </div>
  )
}

/** The placeholder's bar at `at` of `count`, `value` long, as a clip on the plot, or on the range layer that rests on `view`. */
function placeholderClip(
  chart: BarLayout,
  at: number,
  value: number,
  count: number,
  view: ViewSpan | null,
) {
  const band = bandAt(at, count)
  return barClipPath(
    barInsets(
      view ? bandInWhole(band, view) : band,
      0,
      value,
      chart.orientation,
      chart.direction,
    ),
    roundCorners(chart.orientation, chart.direction, true),
    chart.orientation,
    undefined,
    view,
  )
}

/** Where a value label sits on its bar: past its end, just inside it, or in its middle. */
type BarLabelPosition = 'outside' | 'inside' | 'center'

/** The room a label past the bars' ends takes along the value axis, in px: a line of text upright; lying, its width and the gap before it. */
const OUTSIDE_ROOM = { vertical: 18, gap: 10 } as const

/** The room past the bars' ends that labels reading `texts` take, in px. */
function outsideRoom(
  chart: Pick<BarLabelLayout, 'orientation' | 'textWidth'>,
  texts: readonly string[],
) {
  if (chart.orientation === 'vertical') return OUTSIDE_ROOM.vertical
  return Math.ceil(Math.max(0, ...texts.map(chart.textWidth)) + OUTSIDE_ROOM.gap)
}

/**
 * One bar: its track, the bar, and the mark of a missing value. Memoised,
 * so a pointer moving between categories redraws only the bars it lights
 * or dims.
 */
const BarShape = memo(function BarShape({
  clip,
  from,
  dim,
  entering,
  delay,
  color,
  pattern = 'solid',
  gradient,
  slot,
  forced = forcedSeriesColor(slot),
  track,
  missing,
  mask,
  still = false,
}: {
  clip: string
  from: string
  dim: boolean
  entering: boolean
  delay: string | undefined
  color: string
  pattern?: ChartPattern
  /** A gradient laid over its colour, as a CSS `background-image`. It lets the colour through, never paints it, so the bar still fades as it steps back. */
  gradient?: string
  slot: number
  /** Its colour under forced colours, the series' own by default. */
  forced?: string
  /** Its track's clip, for a track behind the bar. */
  track?: string
  /** The mark of a missing value, in place of the bar. */
  missing?: CSSProperties
  /** A pattern the bar and its track are cut to, as a CSS `mask`, laid on the plot so it lines up across bars; the bar drops it under forced colours. */
  mask?: string
  /** Whether it takes its new shape at once, as a bar out of view does. */
  still?: boolean
}) {
  // Under forced colours the bar goes solid and its track keeps its lines, so the two read apart.
  const masked = mask && '[mask:var(--bar-mask)]'
  const barMasked = mask && '[mask:var(--bar-mask)] forced-colors:[mask:none]'
  return (
    <>
      {track && (
        <div
          className={cn(
            'bg-foreground/6 dark:bg-foreground/10 absolute inset-0 [clip-path:var(--bar-clip)] transition-none forced-colors:bg-[GrayText]!',
            !still &&
              'duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-mounted/chart:transition-[clip-path] motion-reduce:group-data-mounted/chart:transition-none',
            masked,
          )}
          style={{ '--bar-clip': track, '--bar-mask': mask } as CSSProperties}
        />
      )}
      <div
        data-entering={entering ? '' : undefined}
        data-dim={dim ? '' : undefined}
        className={cn(
          'absolute inset-0 bg-(--mark-ink) transition-none [clip-path:var(--bar-clip)] group-data-mounted/chart:starting:[clip-path:var(--bar-from)]',
          !still &&
            'duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing)] group-data-mounted/chart:transition-[background-color,clip-path] motion-reduce:group-data-mounted/chart:transition-[background-color] motion-reduce:ease-(--motion-layout-fade-easing)',
          stepBackInkClassName,
          forced,
          barMasked,
        )}
        style={
          {
            '--mark-color': color,
            '--bar-mask': mask,
            '--bar-from': from,
            // A variable, not `clipPath`, so the class's starting shape isn't overruled by an inline style.
            '--bar-clip': clip,
            ...patternStyle(pattern, gradient),
            transitionDelay: delay,
          } as CSSProperties
        }
      />
      {missing && (
        <div className='absolute' style={missing}>
          <div
            className={cn(
              'mx-auto max-w-(--bar-chart-max-thickness,4rem)',
              missingMarkClassName,
            )}
          />
        </div>
      )}
    </>
  )
})

/** A bar's whole length, from one end of the value axis to the other, in its band. */
function trackClip(chart: BarClipLayout, band: Band) {
  return barClipPath(
    barInsets(band, 0, 1, chart.orientation, chart.direction),
    [true, true, true, true],
    chart.orientation,
    undefined,
    layerView(chart.frame),
  )
}

/** Where the mark of a missing value sits: across its band, on `zero`, the fraction of the value axis bars grow from. */
function missingMark(chart: BarLayout, band: Band, zero: number): CSSProperties {
  const start = physicalStart(
    band,
    chart.orientation === 'vertical' ? 'inline' : 'block',
    chart.direction,
  )
  return chart.orientation === 'vertical'
    ? {
        left: `${start * 100}%`,
        width: `${band.size * 100}%`,
        bottom: `calc(${zero * 100}% - 1px)`,
      }
    : {
        top: `calc(${(band.start + band.size / 2) * 100}% - 1px)`,
        height: 2,
        width: 0,
        [chart.direction === 'rtl' ? 'right' : 'left']: `${zero * 100}%`,
      }
}

/** A line of the chart's 12px text, in px. */
const TEXT_HEIGHT = 16

/** The px between a bar's end and a label past it: `bottom-1`, or `left-1.5` on a lying bar. */
const LABEL_GAP = { vertical: 4, horizontal: 6 }

/** Where a label on the bar at `place` goes: the point it sits on, and which way is out from the bar's end. */
function labelPlace(chart: BarLayout, place: BarPlace, position: BarLabelPosition) {
  const { orientation, direction } = chart
  const positive = place.to >= place.from
  const along = position === 'center' ? (place.from + place.to) / 2 : place.to
  const point = plotPoint(place.band, along, orientation, direction)
  const out: 'up' | 'down' | 'left' | 'right' =
    orientation === 'vertical'
      ? positive
        ? 'up'
        : 'down'
      : positive === (direction === 'ltr')
        ? 'right'
        : 'left'
  return { x: point.x, y: point.y, out, position }
}

/**
 * A label on a bar, sliding with it: past its end, inside it, or in its
 * middle. Memoised, as the bars are.
 */
const BarLabel = memo(function BarLabel({
  x,
  y,
  out,
  position,
  shown,
  dim,
  entering = false,
  plate = true,
  across,
  delay,
  children,
}: {
  x: number
  y: number
  out: 'up' | 'down' | 'left' | 'right'
  position: BarLabelPosition
  shown: boolean
  dim: boolean
  /** Its bar is rising for the entrance, so it rises with it, on `draw`, after the same `delay`. */
  entering?: boolean
  /** Past the end, whether it hides the grid under it: not over a longer bar standing behind its own. */
  plate?: boolean
  /** What its layer places it across in: the frame's `across`. */
  across: AcrossUnit
  delay?: string
  children: ReactNode
}) {
  const outside = position === 'outside'
  const placeClass =
    // A physical `left-0` beside the centring translate, so it centres on the anchor in
    // either reading direction; right to left would start it from the anchor's right.
    position === 'center'
      ? 'left-0 top-0 -translate-x-1/2 -translate-y-1/2'
      : out === 'up'
        ? cn('left-0 -translate-x-1/2', outside ? 'bottom-1' : 'top-1')
        : out === 'down'
          ? cn('left-0 -translate-x-1/2', outside ? 'top-1' : 'bottom-1')
          : out === 'right'
            ? cn('-translate-y-1/2', outside ? 'left-1.5' : 'right-1.5')
            : cn('-translate-y-1/2', outside ? 'right-1.5' : 'left-1.5')
  return (
    <span
      data-dim={dim ? '' : undefined}
      data-entering={entering ? '' : undefined}
      className={cn(
        acrossClassName[across],
        'absolute top-0 left-0 [translate:var(--label-at)] duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-fade-easing),var(--motion-layout-easing)] transition-none group-data-mounted/chart:transition-[color,opacity,translate] data-dim:text-muted-foreground data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-fade-easing),var(--motion-draw-easing)] motion-reduce:group-data-mounted/chart:transition-opacity motion-reduce:ease-(--motion-layout-fade-easing)',
      )}
      style={
        {
          '--label-at': `${x * 100}${across} ${y * 100}cqh`,
          transitionDelay: delay,
        } as CSSProperties
      }
    >
      {/* A value with a sign or a unit reads in its own order whatever the page's direction. */}
      <span
        dir='auto'
        className={cn(
          'absolute w-max font-medium whitespace-nowrap tabular-nums transition-none duration-(--motion-enter-duration) ease-(--motion-enter-fade-easing) group-data-mounted/chart:transition-[opacity,color]',
          // Past the bar, it hides the grid under it in the colour of the surface the chart is on.
          outside
            ? plate && 'bg-(--chart-surface,var(--card))/85'
            : 'bg-background/85 text-foreground rounded-(--control-radius-xs) px-1',
          !shown && 'opacity-0',
          placeClass,
        )}
        // In a cascade it fades in as its bar starts to rise.
        style={{ transitionDelay: delay }}
      >
        {children}
      </span>
    </span>
  )
})

/**
 * Where a label past the end of the bar at `place` goes when longer bars
 * stand behind it, whose far ends are `behind`: just past its own bar, on the
 * ones behind, or past the end of any it would cross or touch.
 */
function clearOfBehind(
  chart: BarLabelLayout,
  place: BarPlace,
  behind: readonly number[],
  text: string,
) {
  const vertical = chart.orientation === 'vertical'
  const length = vertical ? chart.plotSize.height : chart.plotSize.width
  // Its own box, the gap it leaves to its bar, and as much again before the next end.
  const needs = vertical
    ? TEXT_HEIGHT + 2 * LABEL_GAP.vertical
    : chart.textWidth(text) + 2 * LABEL_GAP.horizontal
  const sign = place.to >= place.from ? 1 : -1
  // Nearest first, since clearing one end can bring the next too close.
  const past = behind
    .filter((end) => (end - place.to) * sign > 0)
    .sort((a, b) => (a - b) * sign)
  const to = past.reduce(
    (at, end) => ((end - at) * sign * length < needs ? end : at),
    place.to,
  )
  return { place: { ...place, to }, onBar: past.some((end) => (end - to) * sign > 0) }
}

/** Whether `text` fits where its label goes on the bar at `place`, at the chart's size. */
function labelFits(
  chart: BarLabelLayout,
  place: BarPlace,
  text: string,
  position: BarLabelPosition,
) {
  const { width, height } = chart.plotSize
  const vertical = chart.orientation === 'vertical'
  const thickness = place.band.size * (vertical ? width : height)
  const length = Math.abs(place.to - place.from) * (vertical ? height : width)
  const textWidth = chart.textWidth(text)
  if (position === 'outside') {
    // Past the end, a label may be wider than its bar, but not than its category's step.
    const step = (vertical ? width : height) / Math.max(1, chart.current.length)
    // Past the end, it fits between the bar and the plot's edge, which a short axis may not leave.
    const past =
      (place.to >= place.from ? 1 - place.to : place.to) * (vertical ? height : width)
    return vertical
      ? step >= textWidth + 4 && past >= TEXT_HEIGHT
      : thickness >= TEXT_HEIGHT - 2 && past >= textWidth + 4
  }
  // Inside, a label and its backdrop fit the bar's thickness and its length, past the inset
  // from the end; centred, its length.
  const inset = position === 'inside' ? (vertical ? 4 : 6) : 0
  return vertical
    ? thickness >= textWidth + 4 && length >= TEXT_HEIGHT + inset + 2
    : thickness >= TEXT_HEIGHT - 2 && length >= textWidth + 8 + inset + 2
}

/** The edges of a bar, as fractions of the plot from each side. */
interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

/**
 * Where a bar is drawn in the plot: across `band` of the category axis, and
 * along the value axis from `from` to `to`, both fractions of the value axis.
 * Upright bars run left to right in reading order and up from the bottom;
 * lying bars run down the page and away from the reading start.
 */
function barInsets(
  band: Band,
  from: number,
  to: number,
  orientation: ChartOrientation,
  direction: ReadingDirection,
): Insets {
  const low = Math.min(from, to)
  const high = Math.max(from, to)
  if (orientation === 'vertical') {
    const left = physicalStart(band, 'inline', direction)
    return { top: 1 - high, right: 1 - left - band.size, bottom: low, left }
  }
  return {
    top: band.start,
    right: direction === 'rtl' ? low : 1 - high,
    bottom: 1 - band.start - band.size,
    left: direction === 'rtl' ? 1 - high : low,
  }
}

/**
 * Which corners of a bar are round, as top left, top right, bottom right and
 * bottom left: the two at the end its value reaches, away from zero.
 */
function roundCorners(
  orientation: ChartOrientation,
  direction: ReadingDirection,
  positive: boolean,
): readonly [boolean, boolean, boolean, boolean] {
  if (orientation === 'vertical') {
    return positive ? [true, true, false, false] : [false, false, true, true]
  }
  const right = positive === (direction === 'ltr') ? true : false
  return right ? [false, true, true, false] : [true, false, false, true]
}

/** The side of the plot a bar's far end faces: the end its value reaches, away from zero. */
function farSide(
  orientation: ChartOrientation,
  direction: ReadingDirection,
  positive: boolean,
): keyof Insets {
  if (orientation === 'vertical') return positive ? 'top' : 'bottom'
  return positive === (direction === 'ltr') ? 'right' : 'left'
}

/**
 * The heights a loading chart's bars stand at, as fractions of the plot: a
 * fixed, uneven row, so it reads as a chart and never flickers between renders.
 */
function placeholderValues(count: number): number[] {
  const pattern = [0.42, 0.68, 0.55, 0.82, 0.61, 0.74, 0.48, 0.9, 0.58, 0.7, 0.38, 0.64]
  return Array.from({ length: count }, (_, index) => pattern[index % pattern.length]!)
}

/**
 * A bar as the `clip-path` of a layer as large as the plot, which must be a
 * size container: its edges from `insets`, its thickness capped at
 * `--bar-chart-max-thickness` and centred in its band, at least
 * `--bar-chart-min-length` long toward its `far` side, so a tiny value
 * still shows, and the `corners` from `roundCorners` rounded by
 * `--bar-chart-radius`, never past `--mark-radius-share` of the bar's thickness. Moving from one
 * bar to the next is then a transition of one property, which turns back
 * from wherever it is.
 *
 * In a range's layer, which a drag resizes, `view` is the stretch it shows:
 * the bar stands across it in percent, and its corner is capped by its
 * thickness at rest, so a drag never starts its transition again.
 */
function barClipPath(
  insets: Insets,
  corners: readonly [boolean, boolean, boolean, boolean],
  orientation: ChartOrientation,
  far: keyof Insets | undefined,
  view: ViewSpan | null,
): string {
  const across = view ? '%' : orientation === 'vertical' ? 'cqw' : 'cqh'
  const along = orientation === 'vertical' ? 'cqh' : 'cqw'
  const [start, end] =
    orientation === 'vertical' ? [insets.left, insets.right] : [insets.top, insets.bottom]
  const size = Math.max(0, 1 - start - end)
  const centre = start + size / 2
  const half = halfThickness(size, across)
  const near = `calc(${round(centre * 100)}${across} - ${half})`
  const farAcross = `calc(${round((1 - centre) * 100)}${across} - ${half})`
  const opposite = {
    top: 'bottom',
    bottom: 'top',
    left: 'right',
    right: 'left',
  } as const
  const edge = (side: keyof Insets) => {
    const at = `${round(insets[side] * 100)}${along}`
    if (side !== far) return at
    // Pulled in no further than leaves the bar its least length from its other end.
    return `min(${at}, 100${along} - ${round(insets[opposite[side]] * 100)}${along} - var(--bar-chart-min-length, 0px))`
  }
  const edges =
    orientation === 'vertical'
      ? [edge('top'), farAcross, edge('bottom'), near]
      : [near, edge('right'), farAcross, edge('left')]
  const radius = barRadius(
    view ? halfThickness(size / (view.end - view.start), 'cqw') : half,
  )
  // Never all square: Chromium can't run a clip-path transition off the main thread between
  // an inset with no `round` and one with, and a corner of 0px drops the `round`.
  const radii = corners.map((rounded) => (rounded ? radius : '0.01px'))
  return `inset(${edges.join(' ')} round ${radii.join(' ')})`
}

/**
 * Half a bar's thickness across `size` of the plot, in `unit` (`%` in a
 * shape that resolves against the plot), as CSS: capped at
 * `--bar-chart-max-thickness`.
 */
function halfThickness(size: number, unit: 'cqw' | 'cqh' | '%') {
  return `min(${round(size * 50)}${unit}, var(--bar-chart-max-thickness, 4rem) / 2)`
}

/**
 * A bar's rounded corner, as CSS: `--bar-chart-radius`, never past `--mark-radius-share` of its
 * thickness, twice `half`, so a thin bar keeps a thick one's shape rather than turning into a pill.
 */
function barRadius(half: string) {
  return `min(var(--bar-chart-radius, var(--control-radius-xs)), ${half} * 2 * var(--mark-radius-share))`
}

/** A fraction written to four decimals, enough for a plot thousands of px long. */
function round(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/*
 * Ribbons: each series of a stack joined from its bar in one column to its
 * bar in the next, so a viewer follows its share across them. A ribbon is a
 * clip of the plot, as a bar is, drawn from the same places, each of its two
 * edges a cubic that leaves one bar and meets the next flat.
 */

/** A ribbon of `series` from its bar in the column at `from` to the one at `to`, by their places in the data. */
interface RibbonPair {
  series: string
  from: number
  to: number
}

/**
 * The ribbons of a stack of `count` columns: one for each series between
 * each two neighbouring columns where it has a value at both. None crosses
 * a missing value or a change of sign, since its bars there stand on
 * opposite sides of zero; a zero joins either side, and its ribbon tapers to
 * a point there.
 */
function ribbonsOf(
  series: readonly string[],
  count: number,
  valueOf: (key: string, index: number) => unknown,
): RibbonPair[] {
  return series.flatMap((key) =>
    Array.from({ length: Math.max(0, count - 1) }, (_, at) => at).flatMap((at) => {
      const from = valueSign(valueOf(key, at))
      const to = valueSign(valueOf(key, at + 1))
      return from === null || to === null || from * to < 0
        ? []
        : [{ series: key, from: at, to: at + 1 }]
    }),
  )
}

/** Which side of zero a value or a `[from, to]` range runs to: 1, -1, or 0 for none; null for no value. */
function valueSign(raw: unknown): number | null {
  const value = numberOf(raw)
  if (value !== null) return Math.sign(value)
  const range = rangeOf(raw)
  return range ? Math.sign(range[1] - range[0]) : null
}

/** How a chart's ribbons are laid out: its bars', with the bars' greatest thickness as a share of the plot across the categories. */
interface RibbonLayout extends BarLayout {
  cap: number
}

/**
 * Where a ribbon meets a bar: the bar's edge that faces it, as a fraction of
 * the plot from its physical left (upright) or top (lying), and the bar's
 * span along the value axis, as fractions of it, which it covers whole.
 */
interface RibbonEnd {
  edge: number
  from: number
  to: number
}

/** The middle of a bar across the categories, and half its thickness, as fractions of the plot: capped as `barClipPath` caps it. */
function barAcross(place: BarPlace, layout: RibbonLayout) {
  const { band } = place
  const axis = layout.orientation === 'vertical' ? 'inline' : 'block'
  return {
    centre: physicalStart(band, axis, layout.direction) + band.size / 2,
    half: Math.min(band.size, layout.cap) / 2,
  }
}

/** The two ends of a ribbon from the bar at `start` to the bar at `end`: the edges that face each other, whichever way the columns run. */
function ribbonEnds(
  start: BarPlace,
  end: BarPlace,
  layout: RibbonLayout,
): readonly [RibbonEnd, RibbonEnd] {
  const a = barAcross(start, layout)
  const b = barAcross(end, layout)
  const forward = b.centre >= a.centre ? 1 : -1
  return [
    { edge: a.centre + forward * a.half, from: start.from, to: start.to },
    { edge: b.centre - forward * b.half, from: end.from, to: end.to },
  ]
}

/**
 * How a ribbon meets the bar at one end: running under it `share` of the way
 * from its edge to its middle, and, at the outermost bar of a stack, at least
 * as far as the bar's rounded corner reaches in, so the ribbon fills the
 * corner and runs on behind it.
 */
interface RibbonTuck {
  share: number
  corner: boolean
}

/**
 * How far a ribbon runs under its bars: halfway to their middles. The bars
 * cover it there, so it meets them with no seam whatever their thickness.
 */
const RIBBON_TUCK = 0.5

/** A ribbon that stops at its bars' edges. */
const NO_TUCK: RibbonTuck = { share: 0, corner: false }

/**
 * A ribbon as the `clip-path` of a layer as large as the plot: a `shape()`
 * from the end of its first bar's span to the end of the next's and back
 * along their starts, each edge a cubic whose handles sit halfway across, so
 * it leaves each bar flat. Its places across are the bars' own, in the same
 * CSS as `barClipPath`, so it meets each bar's edge at any size, and moving
 * it is one transition beside theirs, which lands with them and turns back
 * with them. Its edge along the ends of the spans stands
 * `--bar-chart-ribbon-gap` back, apart from the ribbon stacked past it.
 */
function ribbonClipPath(
  start: BarPlace,
  end: BarPlace,
  layout: BarLayout,
  [startTuck, endTuck]: readonly [RibbonTuck, RibbonTuck],
): string {
  const { orientation, direction } = layout
  const across = (place: BarPlace) => {
    const { band } = place
    const axis = orientation === 'vertical' ? 'inline' : 'block'
    return {
      centre: physicalStart(band, axis, direction) + band.size / 2,
      half: halfThickness(band.size, '%'),
    }
  }
  const a = across(start)
  const b = across(end)
  const forward = b.centre >= a.centre ? 1 : -1
  // A place across `sign` of the way out from a bar's middle, less how far it runs under the bar.
  const out = (
    { centre, half }: { centre: number; half: string },
    sign: number,
    tuck?: RibbonTuck,
  ) => {
    const reach = tuck
      ? // Never past the bar's middle.
        `(${half} - min(${half}, max(${half} * ${tuck.share}, ${barRadius(half)} * ${tuck.corner ? 1 : 0})))`
      : half
    return `calc(${round(centre * 100)}% ${sign < 0 ? '-' : '+'} ${reach})`
  }
  const startEdge = out(a, forward)
  const endEdge = out(b, -forward)
  const startUnder = out(a, forward, startTuck)
  const endUnder = out(b, -forward, endTuck)
  const middle = `calc((${startEdge} + ${endEdge}) / 2)`
  // A fraction of the value axis as a place along the plot, from its top (upright) or its left (lying).
  const place = (along: number) =>
    round((orientation === 'horizontal' && direction === 'ltr' ? along : 1 - along) * 100)
  // The end of a span, the gap back toward its start, never past it.
  const far = ({ from, to }: BarPlace) => {
    const near = place(from)
    const at = place(to)
    const gap = 'var(--bar-chart-ribbon-gap, 1px)'
    return at <= near
      ? `min(${near}%, calc(${at}% + ${gap}))`
      : `max(${near}%, calc(${at}% - ${gap}))`
  }
  const point = (acrossAt: string, along: string) =>
    orientation === 'vertical' ? `${acrossAt} ${along}` : `${along} ${acrossAt}`
  const startFar = far(start)
  const endFar = far(end)
  const startNear = `${place(start.from)}%`
  const endNear = `${place(end.from)}%`
  return `shape(${[
    `from ${point(startUnder, startFar)}`,
    `line to ${point(startEdge, startFar)}`,
    `curve to ${point(endEdge, endFar)} with ${point(middle, startFar)} / ${point(middle, endFar)}`,
    `line to ${point(endUnder, endFar)}`,
    `line to ${point(endUnder, endNear)}`,
    `line to ${point(endEdge, endNear)}`,
    `curve to ${point(startEdge, startNear)} with ${point(middle, endNear)} / ${point(middle, startNear)}`,
    `line to ${point(startUnder, startNear)}`,
    'close',
  ].join(', ')})`
}

/**
 * The span of the value axis a ribbon covers at `across`, as fractions, or
 * null where it doesn't reach: each edge read off its cubic, whose share of
 * the way across is `1.5t - 1.5t² + t³` and of the way along `3t² - 2t³`.
 */
function ribbonSpanAt(
  [start, end]: readonly [RibbonEnd, RibbonEnd],
  across: number,
): Span | null {
  const width = end.edge - start.edge
  if (width === 0) return null
  const share = (across - start.edge) / width
  if (share < 0 || share > 1) return null
  // The curve's share across only grows, so halving finds its `t`.
  let low = 0
  let high = 1
  for (let step = 0; step < 32; step += 1) {
    const t = (low + high) / 2
    if (1.5 * t - 1.5 * t * t + t * t * t < share) low = t
    else high = t
  }
  const t = (low + high) / 2
  const eased = 3 * t * t - 2 * t * t * t
  return [
    start.from + (end.from - start.from) * eased,
    start.to + (end.to - start.to) * eased,
  ]
}

/** What the pointer can land on in a stack with ribbons: each series' bars and its ribbons. */
interface StackMarks {
  bars: readonly { series: string; place: BarPlace }[]
  ribbons: readonly { series: string; ends: readonly [RibbonEnd, RibbonEnd] }[]
}

/**
 * The series whose bar or ribbon holds a point, `across` the categories as
 * the ribbon ends have it and `along` the value axis, both fractions of the
 * plot; null over neither, such as past a stack's end or where no ribbon
 * crosses a missing value. A mark with no length holds nothing.
 */
function stackSeriesAt(
  marks: StackMarks,
  point: { across: number; along: number },
  layout: RibbonLayout,
): string | null {
  const inside = (span: Span) => {
    const low = Math.min(span[0], span[1])
    const high = Math.max(span[0], span[1])
    return high > low && point.along >= low && point.along <= high
  }
  const bar = marks.bars.find(({ place }) => {
    const { centre, half } = barAcross(place, layout)
    return Math.abs(point.across - centre) <= half && inside([place.from, place.to])
  })
  if (bar) return bar.series
  const ribbon = marks.ribbons.find(({ ends }) => {
    const span = ribbonSpanAt(ends, point.across)
    return span !== null && inside(span)
  })
  return ribbon?.series ?? null
}

/* What a series' bars are placed and timed by, which every mark drawn as bars reads. */

/** The part of a category's band the bar of `key` at `stop` takes, beside the chart's other stacks. */
function bandOf(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  key: string,
) {
  return barBand(
    stop.band,
    key,
    chart.series.filter((k) => bar.model.markOf(k) === 'bar'),
    chart.hidden,
    chart.stack,
    bar.model.stackOf,
    bar.barGap,
    (k) => chart.rowOf(k, stop) !== null,
  )
}

/**
 * Where the bar of `key` at `stop` stands, in its slot of the band side by
 * side or across it stacked. A hidden series, a missing value, a bar that
 * hasn't risen yet and a category that leaves all stand at zero.
 */
function stackedPlace(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  key: string,
): BarPlace {
  const band = bandOf(chart, bar, stop, key)
  const { scale, baseline: zero } = bar.model.valueAxisOf(key)
  const span = stop.leaving ? null : bar.model.spans[key]?.[stop.index]
  if (!span || !chart.entered) return { band, from: zero, to: zero }
  return { band, from: scale.place(span[0]), to: scale.place(span[1]) }
}

/** Whether the bar of `key` is the last of its stack on its side of zero, which takes the round end. */
function isOutermost(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  key: string,
) {
  if (!addsUp(chart.stack)) return true
  const { spans, stackOf } = bar.model
  const own = spans[key]?.[stop.index]
  if (!own || rangeOf(chart.valueOf(key, stop))) return true
  const positive = own[1] >= own[0]
  const shown = chart.series.filter(
    (k) => !chart.hidden.includes(k) && stackOf(k) === stackOf(key),
  )
  const after = shown.slice(shown.indexOf(key) + 1)
  return !after.some((k) => {
    const span = spans[k]?.[stop.index]
    return (
      span &&
      !rangeOf(chart.valueOf(k, stop)) &&
      span[1] !== span[0] &&
      span[1] >= span[0] === positive
    )
  })
}

/** What a bar that arrives grows out of: the placeholder's bar in its place, or a bar of nothing at `start`. */
function barFrom(
  chart: CartesianChartValue,
  bar: BarFrameValue,
  stop: CartesianStop,
  band: Band,
  start: number,
) {
  const view = layerView(chart.frame)
  const at = Math.min(
    Math.max(0, stop.index - (view ? chart.frame.view.first : 0)),
    PLACEHOLDER_COUNT - 1,
  )
  return bar.fromPlaceholder
    ? placeholderClip(
        chart,
        at,
        placeholderValues(PLACEHOLDER_COUNT)[at]!,
        PLACEHOLDER_COUNT,
        view,
      )
    : barClip(chart, { band, from: start, to: start }, true)
}

/**
 * Whether the bar of `key` at `stop` is missing, marked by a short dash: its
 * row has the key with no value. A row without the key has none of the
 * series there, so nothing marks it.
 */
function isMissing(chart: CartesianChartValue, stop: CartesianStop, key: string) {
  const row = chart.rowOf(key, stop)
  const raw = row?.[key]
  return (
    row !== null &&
    Object.hasOwn(row, key) &&
    !stop.leaving &&
    chart.entered &&
    !chart.hidden.includes(key) &&
    numberOf(raw) === null &&
    rangeOf(raw) === null
  )
}

/** The stops among `stops` where `key` has a row, which its bars stand at. */
function rowStops(
  chart: Pick<CartesianChartValue, 'rowOf'>,
  stops: readonly CartesianStop[],
  key: string,
) {
  return stops.filter((stop) => chart.rowOf(key, stop) !== null)
}

/** Whether `key`'s bar at `stop` steps back: another stop is lit, or another series is emphasised. */
function barDimmed(
  chart: CartesianChartValue,
  bar: Pick<BarFrameValue, 'lights'>,
  spotlit: number | null,
  stop: CartesianStop,
  key: string,
) {
  return (
    (bar.lights === 'stop' && spotlit !== null && spotlit !== stop.index) ||
    (chart.emphasis !== null && chart.emphasis !== key)
  )
}

/** How long the bars of the stop at `index` wait in a cascade's entrance; none otherwise. */
function cascadeDelay(
  bar: Pick<BarFrameValue, 'entrance' | 'phase' | 'cascade' | 'cascadeSpan'>,
  index: number,
) {
  return bar.entrance === 'cascade' && bar.phase === 'entering'
    ? `calc(var(--motion-draw-duration) * ${bar.cascadeSpan} * ${bar.cascade[index] ?? 0})`
    : undefined
}

export {
  bandOf,
  BarLayer,
  barDimmed,
  barFrom,
  barRadius,
  clearOfBehind,
  isMissing,
  cascadeDelay,
  isOutermost,
  rowStops,
  stackedPlace,
  barAcross,
  barClip,
  BarFrameContext,
  type BarFrameValue,
  useBarFrame,
  barClipPath,
  barInsets,
  BarLabel,
  type BarLabelPosition,
  type BarPlace,
  BarPlaceholder,
  BarShape,
  farSide,
  labelFits,
  labelPlace,
  layerChart,
  layerView,
  liveBand,
  missingMark,
  outsideRoom,
  PLACEHOLDER_COUNT,
  placeholderClip,
  placeholderValues,
  type RibbonEnd,
  ribbonEnds,
  type RibbonLayout,
  type RibbonPair,
  NO_TUCK,
  RIBBON_TUCK,
  type RibbonTuck,
  ribbonClipPath,
  ribbonsOf,
  ribbonSpanAt,
  roundCorners,
  type StackMarks,
  stackSeriesAt,
  trackClip,
}
