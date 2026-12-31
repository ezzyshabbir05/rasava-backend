import type { Band } from '@/lib/chart-scale'
import { readTime } from '@/lib/dates'

/*
 * A chart's visible range: the rows a plot shows of all it holds. The marks
 * stay where they stand along the whole period, in a layer as long as the
 * period needs, and the range only says which stretch of that layer the
 * plot shows, as fractions of it from the reading start. Every function here
 * is pure; `chart-range-layer` keeps the layers in step.
 */

/** The first and last row in view, by their x as the data writes it; null is the whole period. */
type ChartRange = { from: string; to: string } | null

/** A stretch of the x axis, as fractions of the whole period from the reading start. */
interface ViewSpan {
  start: number
  end: number
}

/** The first and last row of a stretch, by their place among the stops. */
interface RowSpan {
  first: number
  last: number
}

/** What of the whole x the plot shows: a chart with no range shows all of it. */
interface ChartView extends ViewSpan, RowSpan {}

/** A stop as a range names it. */
interface RangeStop {
  /** Its x as the data writes it. */
  name: string
  /** Its instant in ms on an x of times; null along categories. */
  time: number | null
}

/** Where a range that begins or ends at each row cuts the plot. */
interface RowEdges {
  starts: readonly number[]
  ends: readonly number[]
}

const WHOLE: ViewSpan = { start: 0, end: 1 }

/** Two places closer than this are one: the rounding of the fractions themselves. */
const SAME_PLACE = 1e-9

/** No view is shorter than this share of the period, which a drag or an overshoot could reach. */
const SHORTEST = 1e-5

/** The view of a chart with no range: all of its `count` rows. */
function wholeView(count: number): ChartView {
  return { ...WHOLE, first: 0, last: Math.max(0, count - 1) }
}

/** Whether a view shows the whole period. */
function isWhole({ start, end }: ViewSpan): boolean {
  return start <= 0 && end >= 1
}

/**
 * The rows `range` takes in, in `stops`' order, at least `least` of them;
 * null for the whole period. An end the data doesn't have falls to the
 * nearest row inside the range along times, and to the period's own end
 * along categories, which have no order to place it by. Ends given the wrong
 * way round are turned.
 */
function rangeRows(
  range: ChartRange,
  stops: readonly RangeStop[],
  least: number,
): RowSpan | null {
  const last = stops.length - 1
  if (range === null || last < least) return null
  const from = rowAt(range.from, stops, 'from') ?? 0
  const to = rowAt(range.to, stops, 'to') ?? last
  return widened({ first: Math.min(from, to), last: Math.max(from, to) }, last, least)
}

function rowAt(
  name: string,
  stops: readonly RangeStop[],
  end: 'from' | 'to',
): number | null {
  const at = stops.findIndex((stop) => stop.name === name)
  if (at >= 0) return at
  const time = readTime(name)?.time
  if (time === undefined || stops[0]?.time == null) return null
  const found =
    end === 'from'
      ? stops.findIndex((stop) => stop.time !== null && stop.time >= time)
      : stops.map((stop) => stop.time !== null && stop.time <= time).lastIndexOf(true)
  if (found >= 0) return found
  return end === 'from' ? stops.length - 1 : 0
}

/** `rows` with at least `least` rows, the later ones first, all within `last`. */
function widened(rows: RowSpan, last: number, least: number): RowSpan {
  const end = Math.min(last, Math.max(rows.last, rows.first + least - 1))
  return { first: Math.max(0, Math.min(rows.first, end - least + 1)), last: end }
}

/** What tells a period from another: how many rows it holds, and its first and last. */
function periodOf(stops: readonly RangeStop[]): string {
  return [stops.length, stops[0]?.name, stops.at(-1)?.name].join('|')
}

/** The range that takes in `rows` of `stops`: null once it is all of them. */
function rangeOfRows(rows: RowSpan | null, stops: readonly RangeStop[]): ChartRange {
  const from = rows && stops[rows.first]
  const to = rows && stops[rows.last]
  if (!from || !to || (rows.first === 0 && rows.last === stops.length - 1)) return null
  return { from: from.name, to: to.name }
}

/**
 * Where a range that begins or ends at each row cuts the plot, from the
 * rows' `bands`: points at the point itself, so a line runs from edge to
 * edge, and bars half a step out, as wide as the closest two rows stand, so
 * none is cut. The first and the last row reach the period's own ends.
 */
function rowEdges(bands: readonly Band[]): RowEdges {
  const centres = bands.map((band) => band.start + band.size / 2)
  const banded = bands.some((band) => band.size > 0)
  const steps = centres.slice(1).map((centre, at) => centre - centres[at]!)
  const half = banded && steps.length > 0 ? Math.min(...steps) / 2 : 0
  const last = centres.length - 1
  return {
    starts: centres.map((centre, at) => (at === 0 ? 0 : centre - half)),
    ends: centres.map((centre, at) => (at === last ? 1 : centre + half)),
  }
}

/**
 * The view of `rows`: from the first one's edge to the last one's. While a
 * drag holds it, as far past them as the drag can go before another row
 * comes in, halfway to the next edge, so what shows there counts too.
 */
function viewOf(rows: RowSpan | null, { starts, ends }: RowEdges, held = false) {
  if (!rows || starts.length === 0) return wholeView(starts.length)
  const { first, last } = rows
  const start = starts[first]!
  const end = ends[last]!
  const view: ChartView = { start, end, first, last }
  if (!held) return view
  return {
    ...view,
    start: first > 0 ? (starts[first - 1]! + start) / 2 : start,
    end: last < ends.length - 1 ? (end + ends[last + 1]!) / 2 : end,
  }
}

/** The whole rows nearest a stretch the pointer has dragged to, at least `least` of them. */
function nearestRows(span: ViewSpan, { starts, ends }: RowEdges, least: number): RowSpan {
  const rows = { first: nearest(starts, span.start), last: nearest(ends, span.end) }
  return widened(rows, starts.length - 1, least)
}

function nearest(places: readonly number[], place: number): number {
  let best = 0
  for (let at = 1; at < places.length; at += 1) {
    if (Math.abs(places[at]! - place) < Math.abs(places[best]! - place)) best = at
  }
  return best
}

/** The rows that show in `view`, a bar in part or a point at its very edge included. */
function rowsShowing(
  view: ViewSpan,
  count: number,
  bandOf: (index: number) => Band,
): readonly number[] {
  if (isWhole(view)) return Array.from({ length: count }, (_, at) => at)
  const rows: number[] = []
  for (let at = 0; at < count; at += 1) {
    const { start, size } = bandOf(at)
    // A bar that only touches the edge shows nothing; a point on it does.
    const slack = size > 0 ? -SAME_PLACE : SAME_PLACE
    if (start + size >= view.start - slack && start <= view.end + slack) rows.push(at)
  }
  return rows
}

/** Whether `place`, a fraction of the whole period, shows in `view`, its very edge included. */
function showsPlace(place: number, { start, end }: ViewSpan): boolean {
  return place >= start - SAME_PLACE && place <= end + SAME_PLACE
}

/** `place`, a fraction of the whole period, as a fraction of the plot that shows `view`. */
function placeInView(place: number, { start, end }: ViewSpan): number {
  return (place - start) / (end - start)
}

/** `place`, a fraction of the plot that shows `view`, as a fraction of the whole period. */
function placeInWhole(place: number, { start, end }: ViewSpan): number {
  return start + place * (end - start)
}

/** A band of the whole period as the plot that shows `view` has it. */
function bandInView(band: Band, view: ViewSpan): Band {
  if (isWhole(view)) return band
  return {
    start: placeInView(band.start, view),
    size: band.size / (view.end - view.start),
  }
}

/** A band of the plot that shows `view` as the whole period has it. */
function bandInWhole(band: Band, view: ViewSpan): Band {
  return {
    start: placeInWhole(band.start, view),
    size: band.size * (view.end - view.start),
  }
}

/** `span` kept inside the period and never too short to draw. */
function keptSpan({ start, end }: ViewSpan): ViewSpan {
  const from = Math.min(1 - SHORTEST, Math.max(0, start))
  return { start: from, end: Math.max(from + SHORTEST, Math.min(1, end)) }
}

/** The stretch `progress` of the way from one to the other, past the end too where a spring overshoots. */
function spanBetween(from: ViewSpan, to: ViewSpan, progress: number): ViewSpan {
  if (progress === 1) return to
  const between = (a: number, b: number) => a + (b - a) * progress
  return keptSpan({
    start: between(from.start, to.start),
    end: between(from.end, to.end),
  })
}

/** Whether two stretches are the same. */
function sameSpan(a: ViewSpan, b: ViewSpan): boolean {
  return Math.abs(a.start - b.start) < SAME_PLACE && Math.abs(a.end - b.end) < SAME_PLACE
}

/**
 * How a layer that holds the whole period, at the plot's reading start, is
 * sized and moved so that the plot shows `span` of it. At `rest` it stands on
 * a whole pixel, or a mark's edges and a hairline would fall between two and
 * go soft; on the move it doesn't, or its marks would shake against the pointer.
 */
function layerStyle(
  { start, end }: ViewSpan,
  direction: 'ltr' | 'rtl',
  rest: boolean,
): { width: string; transform: string } {
  const along = `${direction === 'rtl' || start === 0 ? '' : '-'}${start * 100}%`
  return {
    width: `${100 / (end - start)}%`,
    transform: `translateX(${rest ? `round(${along}, 1px)` : along})`,
  }
}

/**
 * Where a label at `place` along the period is held while `span` shows, from
 * the plot's physical left: at its place, or at the edge it has gone past.
 */
function pinOf(place: number, span: ViewSpan, direction: 'ltr' | 'rtl') {
  const inView = Math.min(Math.max(placeInView(place, span), 0), 1)
  return direction === 'rtl' ? 1 - inView : inView
}

export {
  bandInView,
  bandInWhole,
  type ChartRange,
  type ChartView,
  isWhole,
  keptSpan,
  layerStyle,
  nearestRows,
  periodOf,
  pinOf,
  placeInView,
  placeInWhole,
  rangeOfRows,
  rangeRows,
  type RangeStop,
  rowEdges,
  type RowEdges,
  type RowSpan,
  rowsShowing,
  sameSpan,
  showsPlace,
  spanBetween,
  type ViewSpan,
  viewOf,
  wholeView,
  widened,
}
