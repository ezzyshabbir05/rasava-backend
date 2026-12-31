import { labelBox, labelsMeet, type Span } from '@/lib/chart-math'
import { isWhole, placeInView, type ViewSpan } from '@/lib/chart-range'
import {
  boundaryBetween,
  boundaryOf,
  timeIntervals,
  timeTicks,
  type TimeUnit,
  timeUnitOf,
  unitLength,
  type Weekday,
} from '@/lib/dates'
import { bisectLeft, bisectRight, nice, ticks } from 'd3-array'

/*
 * A chart's scales: where a value sits along an axis, as a fraction of its
 * length, and back. One union, so every part that places something reads
 * any axis the same way: a band of categories, which bars stand in; points
 * of categories, edge to edge, which lines run through; numbers; and
 * times, as instants. A log scale is one more member. Every function
 * here is pure: the frame makes the scales from the data and the props
 * while the chart renders, so the server draws the range the browser does.
 */

/** One end of a value axis: a value of its own, or `'auto'` to fit the data. */
type DomainEnd = number | 'auto'

/** A stretch of an axis, as fractions of its length, measured from where reading starts. */
interface Band {
  start: number
  size: number
}

/** How much room categories leave, each a share of one category's step, as in d3's band scale. */
interface BandGaps {
  /** Between two categories. */
  gap?: number
  /** Before the first and after the last. */
  outer?: number
}

/** Numbers along an axis, from the value at its start to the value at its end. */
interface LinearScale {
  kind: 'linear'
  /** The values at the axis's two ends. */
  domain: Span
  /**
   * The stretch of the plot's length the domain is drawn in, as fractions of
   * it from its start: `[0, 1]`, the whole of it, unless it shares the plot
   * with another axis in a band of its own (`inBand`).
   */
  band: Span
  /** The values a tick and a grid line mark, lowest first. */
  ticks: readonly number[]
  /**
   * The round ticks it marks where its axis has room for only about `count`,
   * lowest first: the coarser steps a short axis shows. `ticks` at the count
   * it was made with, or more.
   */
  ticksFor: (count: number) => readonly number[]
  /**
   * Where the grid draws a faint line with no label, so a short axis that
   * keeps only its coarser ticks still reads: a log axis's 1, 2 and 5 steps,
   * and none on a linear one, whose grid stays at its ticks.
   */
  lines: readonly number[]
  /** Where `value` sits, from 0 at the plot's start to 1 at its end, held inside the band. */
  place: (value: number) => number
  /** The value at `fraction` of the plot, past the band's ends too. */
  valueAt: (fraction: number) => number
}

/**
 * Categories along an axis, in the data's order, from the reading start: as
 * bands, which bars stand in, or as points edge to edge, the first at the
 * start and the last at the end, which a line runs through.
 */
interface CategoryScale {
  kind: 'band' | 'point'
  /** Each category's key, in order. */
  keys: readonly string[]
  /** The band of the category at `index`; a point's has no size. */
  bandAt: (index: number) => Band
  /** Where the category keyed `key` sits: its band's centre, or null for one not on the axis. */
  place: (key: string) => number | null
  /** The category nearest `fraction` of the axis: the next one from halfway between two, the first or last past the ends. */
  valueAt: (fraction: number) => string | null
}

/**
 * Times along an axis, as instants in ms: each where it falls, so a missing
 * date stays a gap, or each row in a slot of its own, so a time with no row
 * takes no room. Its ticks fall on the calendar of `timeZone`'s clock.
 */
interface TimeScale {
  kind: 'time'
  /** The instants at the axis's two ends. */
  domain: Span
  /** The clock its ticks and times are written on: UTC for calendar values, which name no zone. */
  timeZone: string
  /** The finest unit its times hold, which a time is written as fine as. */
  unit: Exclude<TimeUnit, 'week'>
  /** The instants of every tick it may mark, earliest first. */
  ticks: readonly number[]
  /**
   * The ticks of each calendar step that fits its span, coarsest first, such
   * as quarters, months and weeks: an axis shows the finest its length has
   * room for (`timeLadder`).
   */
  tickSets: readonly (readonly number[])[]
  /** The same for `view`, the stretch of the axis a range shows: steps that suit it, and only the ticks in it. */
  setsIn: (view: ViewSpan) => readonly (readonly number[])[]
  /**
   * Where `time` sits, from 0 at the axis's start to 1 at its end, and past
   * them for a time outside its domain, as the rows of a window before and
   * after it are.
   */
  place: (time: number) => number
  /** The instant at `fraction` of the axis, past its ends too. */
  valueAt: (fraction: number) => number
  /** The band a mark at `time` stands in, centred on it: as wide as bars on the closest two times allow, or none for points. */
  bandOf: (time: number) => Band
  /**
   * The coarsest calendar boundary the axis crosses at `time`, which its
   * label names: where it falls (`boundaryOf`), or, at a row of an axis of
   * rows, since the row before it, so Mon 2 Feb after Fri 30 Jan is a month.
   */
  boundaryAt: (time: number) => TimeUnit
  /**
   * The time the axis shows of a longer stretch it scrolls along, such as a
   * live chart's, in ms, its domain at one moment and its ticks running on
   * past both ends; null for an axis that shows all of its times.
   */
  window: number | null
  /**
   * The times that each stand in a slot of their own, on an axis of rows,
   * which place everything along it; null on an axis of time.
   */
  rows: readonly number[] | null
}

/**
 * Numbers along an axis by their powers of ten, base 10, so each power
 * takes the same length: a value that spans several, such as response
 * times. It places only values above zero; zero and below sit at its start.
 */
interface LogScale extends Omit<LinearScale, 'kind'> {
  kind: 'log'
}

/** Numbers along an axis, evenly or by powers of ten: what a value axis and a numeric x are. */
type NumberScale = LinearScale | LogScale

type ChartScale = NumberScale | CategoryScale | TimeScale

/** Whether `scale` places numbers, evenly or by powers of ten, rather than categories or times. */
function isNumberScale(scale: ChartScale): scale is NumberScale {
  return scale.kind === 'linear' || scale.kind === 'log'
}

interface LinearScaleOptions {
  domain?: readonly [DomainEnd, DomainEnd]
  /** About how many ticks to mark. */
  tickCount?: number
  /** Round the ends left to fit the data out to the next tick. */
  nice?: boolean
  /** Ticks between whole numbers, such as 0.5; off for counts. */
  allowDecimals?: boolean
  /** The ticks to mark, in place of round ones; the ends left to fit reach them. */
  tickValues?: readonly number[]
}

/**
 * The scale of a value axis that shows `extent`. Given its ends the other
 * way round, it runs from the higher value, as ranks do, 1 at the top. An end left to fit the data
 * is rounded out to the next tick, so the tallest bar never touches the
 * edge; an end given stays exactly as given. With no range to show (no data,
 * or every value zero), it shows 0 to 1. With `nice` off, the ends stay where
 * the data reaches, as shares stacked to fill the axis do.
 */
function linearScale(
  extent: Span,
  {
    domain = ['auto', 'auto'],
    tickCount = 5,
    nice: rounded = true,
    allowDecimals = true,
    tickValues,
  }: LinearScaleOptions = {},
): LinearScale {
  const reach = tickValues?.length ? extentWith(extent, tickValues) : extent
  let low = domain[0] === 'auto' ? reach[0] : domain[0]
  let high = domain[1] === 'auto' ? reach[1] : domain[1]
  if (low === high) {
    if (domain[1] === 'auto') high = low + 1
    else low = high - 1
  }
  if (rounded && !tickValues?.length) {
    const [niceLow, niceHigh] = nice(low, high, tickCount)
    if (domain[0] === 'auto') low = niceLow
    if (domain[1] === 'auto') high = niceHigh
    if (!allowDecimals) {
      if (domain[0] === 'auto') low = Math.floor(low)
      if (domain[1] === 'auto') high = Math.ceil(high)
    }
  }
  if (tickValues?.length) {
    const marked = [...tickValues]
      .filter((tick) => tick >= Math.min(low, high) && tick <= Math.max(low, high))
      .sort((a, b) => a - b)
    return linearOver([low, high], marked, (count) => thinTicks(marked, count))
  }
  const marked = wholeTicks(low, high, tickCount, allowDecimals)
  return linearOver([low, high], marked, (count) =>
    count >= tickCount ? marked : wholeTicks(low, high, count, allowDecimals),
  )
}

/**
 * The ticks given to an axis with room for about `count`: all of them where
 * they fit, else every second, third or more from the first, never fewer
 * than two, so a short axis shows fewer of them rather than crowd them.
 */
function thinTicks(marked: readonly number[], count: number): readonly number[] {
  if (marked.length <= Math.max(2, count)) return marked
  for (let every = 2; ; every += 1) {
    const kept = marked.filter((_, at) => at % every === 0)
    if (kept.length <= Math.max(2, count)) return kept
  }
}

/**
 * The scale of numbers from `domain[0]` to `domain[1]`, marking `marked`, and
 * `ticksFor` where its axis is short: the same ticks by default.
 */
function linearOver(
  domain: Span,
  marked: readonly number[],
  ticksFor: (count: number) => readonly number[] = () => marked,
): LinearScale {
  const [low, high] = domain
  return {
    kind: 'linear',
    lines: [],
    domain,
    band: FULL_BAND,
    ticks: marked,
    ticksFor,
    place: (value) =>
      high === low ? 0 : Math.min(1, Math.max(0, (value - low) / (high - low))),
    valueAt: (fraction) => low + fraction * (high - low),
  }
}

/** The steps a log axis's ticks and ends fall on, within each power of ten. */
const LOG_STEPS = [1, 2, 5] as const

/** `step` times ten to `power`, as written: 0.1 × 2 is 0.2, not 0.20000000000000004. */
function logStep(step: number, power: number): number {
  return Number((step * 10 ** power).toPrecision(12))
}

/** The 1, 2 and 5 of each power of ten from `low` to `high`, both above zero, lowest first. */
function logStepsIn(low: number, high: number): number[] {
  const out: number[] = []
  for (
    let power = Math.floor(Math.log10(low)) - 1;
    power <= Math.ceil(Math.log10(high));
    power += 1
  ) {
    for (const step of LOG_STEPS) {
      const value = logStep(step, power)
      if (value >= low * (1 - 1e-9) && value <= high * (1 + 1e-9)) out.push(value)
    }
  }
  return out
}

/** The highest 1, 2 or 5 of a power of ten at or below `value`, above zero. */
function logStepBelow(value: number): number {
  const power = Math.floor(Math.log10(value))
  const steps = [...LOG_STEPS, 10].map((step) => logStep(step, power))
  return steps.filter((step) => step <= value * (1 + 1e-9)).at(-1) ?? steps[0]!
}

/** The lowest 1, 2 or 5 of a power of ten at or above `value`, above zero. */
function logStepAbove(value: number): number {
  const power = Math.floor(Math.log10(value))
  const steps = [...LOG_STEPS, 10].map((step) => logStep(step, power))
  return steps.find((step) => step >= value * (1 - 1e-9)) ?? steps.at(-1)!
}

/**
 * The ticks of a log axis from `domain[0]` to `domain[1]`, both above zero,
 * with room for about `room`: the 1, 2 and 5 of each power of ten where they
 * fit, else only the powers of ten, every second, third or more of them
 * where even those don't. Where it spans no two powers, its two ends, with
 * the power between them where there is room.
 */
function logTicks(domain: Span, room: number): readonly number[] {
  const [low, high] = [Math.min(...domain), Math.max(...domain)]
  const most = Math.max(2, room)
  const steps = logStepsIn(low, high)
  if (steps.length <= most) return steps
  const powers = steps.filter(
    (value) => logStep(1, Math.round(Math.log10(value))) === value,
  )
  if (powers.length < 2) {
    const ends = [...new Set([low, ...powers, high])]
    return ends.length <= most ? ends : [low, high]
  }
  // Every so many powers, counted from 10⁰, so axes that span the same powers thin out alike.
  for (let every = 1; ; every += 1) {
    const kept = powers.filter((value) => Math.round(Math.log10(value)) % every === 0)
    if (kept.length <= most && kept.length >= 2) return kept
    if (kept.length < 2) return [powers[0]!, powers.at(-1)!]
  }
}

interface LogScaleOptions {
  domain?: readonly [DomainEnd, DomainEnd]
  /** About how many ticks to mark, at most; every 1, 2 and 5 that fits by default, as the axis's length allows. */
  tickCount?: number
  /** The ticks to mark, in place of the 1, 2 and 5 of each power; the ends left to fit reach them. */
  tickValues?: readonly number[]
}

/**
 * The scale of a log value axis that shows `extent`, the lowest and highest
 * of its values above zero, or null with none. An end left to fit the data
 * rounds out to the nearest 1, 2 or 5 of a power of ten past it, so 0.6 to
 * 580 shows 0.5 to 1,000; values all the same show from the step below to
 * the step above; with none, 1 to 10. Throws on an end given at zero or
 * below, which a log axis can't show.
 */
function logScale(
  extent: Span | null,
  { domain = ['auto', 'auto'], tickCount, tickValues }: LogScaleOptions = {},
): LogScale {
  for (const end of domain) {
    if (end !== 'auto' && !(end > 0)) {
      throw new Error(
        `A log axis shows only values above zero, so it can't end at ${end}: give an end above zero, or \`'auto'\`.`,
      )
    }
  }
  const marked = tickValues?.filter((tick) => tick > 0) ?? []
  const reach: Span | null = marked.length
    ? extentWith(extent ?? [marked[0]!, marked[0]!], marked)
    : extent
  // The lowest value stands above the floor, so a bar there, which grows from the floor, has a length.
  const low =
    domain[0] === 'auto' ? (reach ? logStepBelow(reach[0] * (1 - 1e-6)) : 1) : domain[0]
  let high = domain[1] === 'auto' ? (reach ? logStepAbove(reach[1]) : 10) : domain[1]
  // One value alone sits between steps either side, never on the plot's edge.
  const alone = reach !== null && reach[0] === reach[1] && high === reach[1]
  if ((domain[1] === 'auto' && alone) || low === high)
    high = logStepAbove(high * (1 + 1e-6))
  const [from, to] = [Math.log10(low), Math.log10(high)]
  const ticksFor = (count: number) =>
    marked.length
      ? thinTicks(
          marked
            .filter((tick) => tick >= Math.min(low, high) && tick <= Math.max(low, high))
            .sort((a, b) => a - b),
          count,
        )
      : logTicks([low, high], count)
  return {
    kind: 'log',
    domain: [low, high],
    band: FULL_BAND,
    ticks: ticksFor(tickCount ?? Infinity),
    ticksFor: (count) => ticksFor(Math.min(count, tickCount ?? Infinity)),
    lines: marked.length ? [] : logStepsIn(low, high),
    place: (value) =>
      value > 0 ? Math.min(1, Math.max(0, (Math.log10(value) - from) / (to - from))) : 0,
    valueAt: (fraction) => 10 ** (from + fraction * (to - from)),
  }
}

/** A value on a log axis: a number above zero, or a range whose ends both are; anything else is no value. */
function onLogScale(value: unknown): unknown {
  if (typeof value === 'number') return value > 0 ? value : undefined
  if (Array.isArray(value))
    return value.every((end) => typeof end !== 'number' || end > 0) ? value : undefined
  return value
}

/** The whole of the plot's length, where an axis draws unless it is given a band. */
const FULL_BAND: Span = [0, 1]

/** Whether `band` is the whole of the plot's length. */
function fullBand(band: Span): boolean {
  return band[0] === 0 && band[1] === 1
}

/**
 * `scale` drawn in `band` of the plot's length, fractions of it from its
 * start, in place of the whole of it: its domain, its ticks and what it
 * places all stay inside the band. Throws, naming `axis`, on a band whose
 * ends are outside 0 to 1 or the wrong way round.
 */
function inBand<Scale extends NumberScale>(
  scale: Scale,
  band: readonly [number, number],
  axis: string,
): Scale {
  const [start, end] = band
  if (!(start >= 0 && end <= 1 && start < end)) {
    throw new Error(
      `The value axis \`${axis}\` has the band [${start}, ${end}]: give two fractions of the plot from 0 to 1, the lower first.`,
    )
  }
  if (fullBand([start, end])) return scale
  const size = end - start
  return {
    ...scale,
    band: [start, end],
    place: (value) => start + scale.place(value) * size,
    valueAt: (fraction) => scale.valueAt((fraction - start) / size),
  }
}

/** `extent` stretched to take in `values` too, such as a reference line's. */
function extentWith(extent: Span, values: readonly number[]): Span {
  return [Math.min(extent[0], ...values), Math.max(extent[1], ...values)]
}

/**
 * `extent` stretched so `room` px are left past each end that has values on
 * it, along an axis `length` px long, for labels that sit beyond the bars.
 * The bars keep at least half the axis, so on a short one a label that has
 * no room is left out rather than the bars squeezed to slivers.
 */
function extentWithRoom(extent: Span, room: number, length: number): Span {
  const [low, high] = extent
  const ends = (high > 0 ? 1 : 0) + (low < 0 ? 1 : 0)
  if (room <= 0 || ends === 0 || length <= 0) return extent
  const grow = ((high - low) * room) / Math.max(length - room * ends, length / 2)
  return [low < 0 ? low - grow : low, high > 0 ? high + grow : high]
}

/**
 * The lowest and highest of `values`, numbers placed along an axis of their
 * own such as a scatter's, or 0 to 1 with none. Values that are all the same
 * get a range around them, a tenth of their size each way, so a single point
 * sits in the middle of the plot rather than in its corner.
 */
function numberExtent(values: readonly number[]): Span {
  if (values.length === 0) return [0, 1]
  const low = Math.min(...values)
  const high = Math.max(...values)
  if (low !== high) return [low, high]
  const room = Math.abs(low) / 10 || 1
  return [low - room, high + room]
}

/**
 * Where marks grow from on `scale`, as a fraction of the axis: `base`, zero
 * by default, held inside the axis's ends, so bars stand on the lower end of
 * a range above zero.
 */
function baselineOf(scale: NumberScale, base = 0): number {
  const [low, high] = scale.domain
  return scale.place(Math.min(Math.max(low, high), Math.max(Math.min(low, high), base)))
}

/**
 * About how many ticks an axis `length` px long has room for, at most
 * `count`: each at least `spacing` px from the next, and never fewer than
 * two. Before the axis is measured, `count`.
 */
function tickCountFor(count: number, length: number, spacing: number): number {
  if (length <= 0) return count
  return Math.max(2, Math.min(count, Math.floor(length / spacing)))
}

/** Which of an axis's ticks show while its length is at least `from` px and below `to`. */
interface TickStep {
  from: number
  /** Null past the longest step. */
  to: number | null
  shown: readonly number[]
}

/**
 * The ticks an axis draws, and which show at each of its lengths: `scale`'s
 * `ticksFor` each count, never fewer than two, from the length on which the
 * ticks d3 rounds it to stand `spacing` px apart. A short axis shows coarser
 * round steps, such as 0, 5 and 10 in place of every 2, with the same range.
 * The lengths are the plot's, of which an axis in a band steps on its share.
 * Container queries read the steps, so they are right from the first paint,
 * before the axis is measured. One step alone when the length changes none.
 */
function tickLadder(
  scale: NumberScale,
  spacing: number,
): { ticks: readonly number[]; steps: readonly TickStep[] } {
  const steps: TickStep[] = []
  for (let count = 2; ; count += 1) {
    const shown = scale.ticksFor(count)
    const last = steps.at(-1)
    const from = last ? Math.max(last.from, lengthFor(scale, shown, spacing)) : 0
    if (!last || !sameTicks(last.shown, shown)) {
      if (last) last.to = from
      steps.push({ from, to: null, shown })
    }
    if (shown === scale.ticks || sameTicks(shown, scale.ticks)) break
  }
  const ticks = [...new Set(steps.flatMap((step) => step.shown))].sort((a, b) => a - b)
  return { ticks, steps }
}

/**
 * The shortest plot on which `shown` stands `spacing` px apart at its
 * closest, along `scale`'s band of it. d3 may round a count to more ticks
 * than it asks for, so the count alone says too little.
 */
function lengthFor(
  scale: NumberScale,
  shown: readonly number[],
  spacing: number,
): number {
  const places = shown.map((tick) => scale.place(tick))
  const gap = Math.min(
    ...places.slice(1).map((place, at) => Math.abs(place - places[at]!)),
  )
  if (!Number.isFinite(gap) || gap === 0) return 0
  return Math.ceil(spacing / gap - 1e-6)
}

/** The grid's faint lines (`lines`), and the lengths on which they stand `spacing` px apart, the only ones they show on. */
function lineLadder(scale: NumberScale, spacing: number): ReturnType<typeof tickLadder> {
  const shown = scale.lines
  if (shown.length === 0) return { ticks: shown, steps: [] }
  const from = lengthFor(scale, shown, spacing)
  return {
    ticks: shown,
    steps: [
      { from: 0, to: from, shown: [] },
      { from, to: null, shown },
    ],
  }
}

function sameTicks(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((tick, at) => tick === b[at])
}

/** d3's round ticks, or with `allowDecimals` off, only the whole ones, at least a step of 1 apart. */
function wholeTicks(low: number, high: number, count: number, allowDecimals: boolean) {
  const round = ticks(low, high, count)
  if (allowDecimals) return round
  const whole = round.filter((tick) => Number.isInteger(tick))
  // Round ticks over a wide range are whole already, however few; only a step under 1 counts up by ones.
  if (whole.length >= 2 || whole.length === round.length) return whole
  const out: number[] = []
  for (let tick = Math.ceil(low); tick <= Math.floor(high); tick += 1) out.push(tick)
  return out
}

/**
 * How values placed by where they fall, sorted and each once, spread along
 * an axis: its ends, and the share of it a band takes. As points, the
 * first value is at the start and the last at the end; as bands with
 * `gaps`, each band is the closest two values' gap less the gap between
 * categories, with half a band and the outer gap of room at each end, so
 * values an even step apart lay out exactly as bands of categories do. One
 * value alone has `alone` on each side, as if its neighbours were that far.
 */
function spreadAlong(
  values: readonly number[],
  gaps: BandGaps | null,
  alone: number,
  steady = false,
): { domain: Span; size: number } {
  const first = values[0]
  const last = values.at(-1)
  if (first === undefined || last === undefined) return { domain: [0, 1], size: 0 }
  const apart = values.slice(1).map((value, at) => value - values[at]!)
  // The closest two keep bars apart; on a window that scrolls, the usual gap does, so one late
  // row doesn't thin every bar while it crosses the plot.
  const step = apart.length === 0 ? alone : steady ? middleOf(apart) : Math.min(...apart)
  if (gaps === null) {
    return {
      domain: values.length > 1 ? [first, last] : [first - alone, first + alone],
      size: 0,
    }
  }
  const { gap = 0.3, outer = 0.15 } = gaps
  const room = step * (outer + (1 - gap) / 2)
  const domain: Span = [first - room, last + room]
  return { domain, size: (step * (1 - gap)) / (domain[1] - domain[0]) }
}

/**
 * How `times` spread along an axis whose bars stand on `bands.times`: as
 * wide as the bars' own times allow, with the domain reaching every time.
 * With no bars, or none with a row, the times lie edge to edge.
 */
function spreadOf(
  times: readonly number[],
  bands: TimeScaleOptions['bands'],
  alone: number,
  steady: boolean,
): { domain: Span; size: number } {
  if (!bands || bands.times.length === 0) return spreadAlong(times, null, alone, steady)
  const bars = spreadAlong(bands.times, bands.gaps, alone, steady)
  const first = times[0] ?? bars.domain[0]
  const last = times.at(-1) ?? bars.domain[1]
  const domain: Span = [Math.min(first, bars.domain[0]), Math.max(last, bars.domain[1])]
  const length = domain[1] - domain[0]
  return {
    domain,
    size: length === 0 ? 0 : (bars.size * (bars.domain[1] - bars.domain[0])) / length,
  }
}

/** The middle of `values`, or the mean of the two in the middle. */
function middleOf(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2
}

/** A value axis to line up with another: what its marks reach, and its ends where they are given. */
interface AlignInput {
  /** What the axis's marks and reference lines reach, zero among them when it keeps zero. */
  extent: Span
  domain?: readonly [DomainEnd, DomainEnd]
  /** Ticks between whole numbers, such as 0.5; off for counts. */
  allowDecimals?: boolean
}

/** What each step the first axis widens by costs, against how well the marks fill both axes. */
const WIDEN_COST = 0.1

/** The round steps a second axis may take, within each power of ten. */
const ALIGN_STEPS = [1, 2, 2.5, 5] as const

/** The round thinnings a short aligned axis may take, as every so many of its steps. */
const ALIGN_THINNING = [2, 5, 10, 20, 50, 100] as const

/**
 * Two value axes whose ticks fall on the same gridlines: `primary`, as fitted
 * on its own, and a second axis that shows `second`. The second takes the
 * first's number of steps, in a round step of its own, and where both hold
 * zero, their zeros line up; where one must reach further below or above
 * zero, both widen there by whole steps. Of the ways that fit, the one whose
 * marks fill both axes best wins, less a tenth for each step the first axis
 * widens by, then the one with fewer steps. An end
 * given stays as given. Null where they can't line up: the first axis isn't
 * a run of even round ticks with one at each end, or the ends given rule
 * out every way.
 */
function alignScales(
  primary: {
    scale: NumberScale
    extent: Span
    domain?: readonly [DomainEnd, DomainEnd]
  },
  second: AlignInput,
): { primary: LinearScale; second: LinearScale } | null {
  if (primary.scale.kind !== 'linear') return null
  const { ticks: marked } = primary.scale
  const [first, last] = [marked[0], marked.at(-1)]
  if (first === undefined || last === undefined || marked.length < 2) return null
  const step = marked[1]! - first
  const steps = marked.length - 1
  const [low, high] = primary.scale.domain
  const even = marked.every((tick, at) => near(tick, first + at * step))
  if (!even || step <= 0 || !near(low, first) || !near(high, last)) return null

  const [givenLow, givenHigh] = second.domain ?? ['auto', 'auto']
  let [from, to] = second.extent
  if (givenLow !== 'auto') from = givenLow
  if (givenHigh !== 'auto') to = givenHigh
  if (from === to) to = from + 1
  const whole = second.allowDecimals === false
  const fill = (extent: Span, span: number) =>
    span <= 0 ? 0 : Math.min(1, (extent[1] - extent[0]) / span)

  // Both hold zero at a tick: below it and above it, each axis takes whole steps.
  const zeroAt = -low / step
  if (low <= 0 && high >= 0 && near(zeroAt, Math.round(zeroAt)) && from <= 0 && to >= 0) {
    const below = Math.round(zeroAt)
    const above = steps - below
    const primaryLowGiven = (primary.domain?.[0] ?? 'auto') !== 'auto'
    const primaryHighGiven = (primary.domain?.[1] ?? 'auto') !== 'auto'
    const most = Math.max(steps * 2, 10)
    let best: { down: number; up: number; size: number; score: number } | null = null
    for (let down = below; down <= (primaryLowGiven ? below : most); down += 1) {
      for (let up = above; up <= (primaryHighGiven ? above : most - down); up += 1) {
        if (down + up < 1) continue
        // A given end away from zero sets the step; one at zero only holds that side at none.
        const sizes =
          givenHigh !== 'auto' && givenHigh !== 0
            ? up > 0
              ? [givenHigh / up]
              : []
            : givenLow !== 'auto' && givenLow !== 0
              ? down > 0
                ? [-givenLow / down]
                : []
              : roundSteps((to - from) / (down + up), whole)
        for (const size of sizes) {
          if (!(size > 0)) continue
          if (givenLow !== 'auto' && !near(-down * size, givenLow)) continue
          if (givenHigh !== 'auto' && !near(up * size, givenHigh)) continue
          if (down * size < -from - size * 1e-9 || up * size < to - size * 1e-9) continue
          // Each step the first axis widens by costs a tenth: it keeps its own steps where the
          // second fits them at all well.
          const score =
            Math.min(
              fill(primary.extent, (down + up) * step),
              fill([from, to], (down + up) * size),
            ) -
            (down + up - steps) * WIDEN_COST
          if (
            !best ||
            score > best.score + 1e-9 ||
            (near(score, best.score) && down + up < best.down + best.up)
          ) {
            best = { down, up, size, score }
          }
        }
      }
    }
    if (!best) return null
    return {
      primary: evenScale(-best.down, best.up, step, true),
      second: evenScale(-best.down, best.up, best.size, true),
    }
  }

  // Otherwise the second axis's lowest tick sits on the first's, and it climbs as many steps.
  let best: { start: number; size: number; score: number } | null = null
  const sizes =
    givenLow !== 'auto' && givenHigh !== 'auto'
      ? [(givenHigh - givenLow) / steps]
      : roundSteps((to - from) / steps, whole)
  for (const size of sizes) {
    if (!(size > 0)) continue
    const start =
      givenLow !== 'auto'
        ? givenLow / size
        : givenHigh !== 'auto'
          ? givenHigh / size - steps
          : Math.floor(from / size + 1e-9)
    // A given low end stays where it was given, so it must fall on a step.
    if (!near(start, Math.round(start))) continue
    if (givenHigh !== 'auto' && !near((start + steps) * size, givenHigh)) continue
    if (start * size > from + size * 1e-9 || (start + steps) * size < to - size * 1e-9)
      continue
    const score = fill([from, to], steps * size)
    if (!best || score > best.score + 1e-9) best = { start, size, score }
  }
  if (!best) return null
  return {
    primary: evenScale(first / step, first / step + steps, step, false),
    second: evenScale(
      Math.round(best.start),
      Math.round(best.start) + steps,
      best.size,
      false,
    ),
  }
}

/** Whether two values are the same but for floating-point error. */
function near(a: number, b: number) {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}

/** The round steps near `raw`, smallest first: 1, 2, 2.5 and 5 in the powers of ten around it, whole ones only when `whole`. */
function roundSteps(raw: number, whole: boolean): number[] {
  const power = Math.floor(Math.log10(Math.max(raw, Number.MIN_VALUE)))
  const out: number[] = []
  for (let exponent = power - 1; exponent <= power + 1; exponent += 1) {
    for (const base of ALIGN_STEPS) {
      const size = exponent < 0 ? base / 10 ** -exponent : base * 10 ** exponent
      if (whole && !Number.isInteger(size)) continue
      out.push(size)
    }
  }
  return out
}

/**
 * The scale from tick `from` to tick `to`, counted in steps of `size` from
 * zero. On a short axis it shows every so many ticks, both ends and, with
 * `zero`, zero among them where a thinning keeps them all; where only the
 * ends and zero would show, every second, fifth or tenth tick from zero
 * shows instead when that is more. The choice rests only on the steps below
 * and above zero, or with no zero, on the count of steps from the lowest,
 * so two axes lined up this way thin out alike.
 */
function evenScale(from: number, to: number, size: number, zero: boolean): LinearScale {
  const at = (count: number) => {
    const value = count * size
    // A step such as 0.1 adds up to 0.30000000000000004; twelve figures hold every real tick.
    return Number(value.toPrecision(12)) + 0
  }
  const [low, high] = [Math.round(from), Math.round(to)]
  const counts: number[] = []
  for (let count = low; count <= high; count += 1) counts.push(count)
  const marked = counts.map(at)
  // Every so many steps lands on both ends, and on zero where it holds, when it divides each side.
  const span = zero ? greatestDivisor(-low, high) : high - low
  const anchor = zero ? 0 : low
  const every = (step: number) => counts.filter((count) => (count - anchor) % step === 0)
  return linearOver([at(low), at(high)], marked, (most) => {
    const room = Math.max(2, most)
    let shown = [...new Set([low, ...(zero ? [0] : []), high])]
    for (let step = 1; step <= span; step += 1) {
      if (span % step !== 0 || every(step).length > room) continue
      shown = every(step)
      break
    }
    // Where keeping the ends leaves only them, a round thinning that shows more wins, its far end left off.
    for (const step of ALIGN_THINNING) {
      const thinned = every(step)
      if (thinned.length > room) continue
      if (thinned.length > shown.length) shown = thinned
      break
    }
    return shown.map(at)
  })
}

/** The largest whole number that divides both `a` and `b`, which may be 0. */
function greatestDivisor(a: number, b: number): number {
  return b === 0 ? Math.abs(a) : greatestDivisor(b, a % b)
}

interface TimeScaleOptions {
  /** The clock ticks fall on: UTC for calendar values. */
  timeZone: string
  /** The day weeks start on, which a tick a week marks. */
  firstDay?: Weekday
  /**
   * Bars stand on `times`, the times their series have rows at, `gaps`
   * apart, so a line's rows between them never make them thinner; points,
   * edge to edge, when null. The domain still reaches every time.
   */
  bands: { gaps: BandGaps; times: readonly number[] } | null
  /**
   * Shows `length` ms from `from`, of a stretch its ticks cover from the
   * times, or the window, to `through`, whichever reaches further: an axis
   * that scrolls, such as a live chart's. Its steps suit the window.
   */
  window?: { from: number; length: number; through: number } | null
  /**
   * How the times stand: where each falls, or one equal slot per time, so a
   * time with no row takes no room. Slots don't scroll, so not on a window.
   */
  spacing?: 'time' | 'rows'
}

/**
 * The scale of `times`, instants in ms in order, each once: from the first
 * to the last, or with room for bars at each end, with ticks on
 * `timeZone`'s calendar. With no times, the axis shows the first second of
 * 1970 and marks none.
 */
function timeScale(
  times: readonly number[],
  { timeZone, firstDay = 1, bands, window = null, spacing = 'time' }: TimeScaleOptions,
): TimeScale {
  if (spacing === 'rows' && window)
    throw new Error('Slots don’t scroll: a window needs time spacing.')
  if (spacing === 'rows' && times.length > 0)
    return rowScale(times, { timeZone, firstDay, bands })
  const unit = timeUnitOf(times, timeZone)
  const spread = spreadOf(times, bands, unitLength(unit), window !== null)
  const domain: Span = window ? [window.from, window.from + window.length] : spread.domain
  const [low, high] = domain
  const span = high - low
  // A window's ticks run on along the stretch it scrolls over, at the steps the window suits.
  const reach: Span = window
    ? [
        Math.min(domain[0], times[0] ?? domain[0]),
        Math.max(domain[1], times.at(-1) ?? domain[1], window.through),
      ]
    : domain
  const setsOver = (length: number, over: Span) =>
    timeIntervals(length)
      // No tick finer than the times themselves: days get no 12:00.
      .filter((interval) => unitLength(interval.unit) * interval.step >= unitLength(unit))
      .map((interval) => timeTicks(over, interval, timeZone, firstDay))
      .filter((set) => set.length > 0)
  const tickSets = times.length === 0 && !window ? [] : setsOver(span, reach)
  const place = (time: number) =>
    span === 0
      ? 0.5
      : window
        ? (time - low) / span
        : Math.min(1, Math.max(0, (time - low) / span))
  // Bars on a window are as wide as their times' gaps along it allow.
  const size = window
    ? (spread.size * (spread.domain[1] - spread.domain[0])) / span
    : spread.size
  return {
    kind: 'time',
    domain,
    timeZone,
    unit,
    ticks: [...new Set(tickSets.flat())].sort((a, b) => a - b),
    tickSets,
    setsIn: (view) => {
      if (isWhole(view) || times.length === 0) return tickSets
      const shown = instantsOf(view, (fraction) => low + fraction * span)
      return setsOver(shown[1] - shown[0], shown)
    },
    place,
    valueAt: (fraction) => low + fraction * span,
    bandOf: (time) => ({ start: place(time) - size / 2, size }),
    boundaryAt: (time) => boundaryOf(time, timeZone),
    window: window?.length ?? null,
    rows: null,
  }
}

/** The instants at the two ends of `view`, to the ms, so a float's last digits never leave out a tick at either. */
function instantsOf({ start, end }: ViewSpan, valueAt: (fraction: number) => number) {
  return [Math.round(valueAt(start)), Math.round(valueAt(end))] as const
}

/**
 * The scale of `times`, each in a slot of its own, evenly spaced, so a time
 * with no row (a weekend, a night) takes no room: a time between two rows
 * sits between their slots, in proportion to its time between theirs, and
 * one before the first or after the last as far as the step at that end.
 * Each tick moves to the first row at or after it, once.
 */
function rowScale(
  times: readonly number[],
  { timeZone, firstDay = 1, bands }: Omit<TimeScaleOptions, 'window' | 'spacing'>,
): TimeScale {
  const unit = timeUnitOf(times, timeZone)
  const last = times.length - 1
  // The time from the row at `at` to the next, or at either end the end's own: one row alone
  // stands a unit from its neighbours, as on an axis of time.
  const step = (at: number) => {
    if (last === 0) return unitLength(unit)
    const from = Math.min(Math.max(at, 0), last - 1)
    return times[from + 1]! - times[from]!
  }
  const slotOf = (time: number) => {
    if (time <= times[0]!) return (time - times[0]!) / step(0)
    if (time >= times[last]!) return last + (time - times[last]!) / step(last - 1)
    const at = bisectRight(times, time) - 1
    return at + (time - times[at]!) / step(at)
  }
  const timeOf = (slot: number) => {
    const at = Math.min(Math.max(Math.floor(slot), 0), Math.max(last - 1, 0))
    return times[at]! + (slot - at) * step(at)
  }
  const slots = times.map((_, at) => at)
  const spread = spreadOf(
    slots,
    bands && { gaps: bands.gaps, times: bands.times.map(slotOf) },
    1,
    false,
  )
  const [low, high] = spread.domain
  const span = high - low
  const domain: Span = [timeOf(low), timeOf(high)]
  const setsOver = (over: Span) =>
    timeIntervals(over[1] - over[0])
      .filter((interval) => unitLength(interval.unit) * interval.step >= unitLength(unit))
      .map((interval) => [
        ...new Set(
          timeTicks(over, interval, timeZone, firstDay).flatMap((tick) => {
            const row = times[bisectLeft(times, tick)]
            return row === undefined ? [] : [row]
          }),
        ),
      ])
      .filter((set) => set.length > 0)
  const tickSets = setsOver(domain)
  const place = (time: number) =>
    span === 0 ? 0.5 : Math.min(1, Math.max(0, (slotOf(time) - low) / span))
  return {
    kind: 'time',
    domain,
    timeZone,
    unit,
    ticks: [...new Set(tickSets.flat())].sort((a, b) => a - b),
    tickSets,
    setsIn: (view) => {
      if (isWhole(view)) return tickSets
      const shown = instantsOf(view, (fraction) => timeOf(low + fraction * span))
      // A tick late in the stretch may move to a row past its end.
      return setsOver(shown)
        .map((set) => set.filter((row) => row <= shown[1]))
        .filter((set) => set.length > 0)
    },
    place,
    valueAt: (fraction) => timeOf(low + fraction * span),
    bandOf: (time) => ({ start: place(time) - spread.size / 2, size: spread.size }),
    boundaryAt: (time) => {
      const at = bisectLeft(times, time)
      return at > 0 && times[at] === time
        ? boundaryBetween(times[at - 1]!, time, timeZone)
        : boundaryOf(time, timeZone)
    },
    window: null,
    rows: times,
  }
}

/**
 * The least length, in px, an axis needs for labels `widths` px wide at
 * `places`, fractions of it in order, to stand `gap` px apart or more, each
 * kept inside the axis as a name at either end is. Infinity when no length
 * up to 20,000 px does.
 */
function labelsLength(
  places: readonly number[],
  widths: readonly number[],
  gap: number,
): number {
  const fits = (length: number) =>
    places.every((place, at) => {
      const width = widths[at] ?? 0
      if (width > length) return false
      if (at === 0) return true
      const before = labelBox(places[at - 1]!, widths[at - 1] ?? 0, length)
      return !labelsMeet(before, labelBox(place, width, length), gap)
    })
  let high = 20_000
  if (!fits(high)) return Number.POSITIVE_INFINITY
  let low = 0
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (fits(middle)) high = middle
    else low = middle
  }
  return high
}

/**
 * The plot length, in px, below which each of `ticks` must hide its label
 * so that it stays clear of the label of each of `marks`, all values on
 * `scale`, along a plot that keeps `inset` px clear inside each end. Each
 * label is `labels.tick(value)` or `labels.mark(value)` px long along the
 * axis, and two stand `labels.gap` px apart or more: centred on their
 * values up the axis, and held inside the plot along it, as `axisLabel`
 * places them. A tick a mark sits on hides at every length (Infinity); with
 * no marks, none hides.
 */
function markClearance(
  scale: NumberScale,
  ticks: readonly number[],
  marks: readonly number[],
  labels: {
    tick: (value: number) => number
    mark: (value: number) => number
    gap: number
    held: boolean
  },
  inset: number,
): ReadonlyMap<number, number> {
  const out = new Map<number, number>()
  for (const tick of ticks) {
    let below = 0
    for (const mark of marks) {
      const pair = [
        { place: scale.place(tick), width: labels.tick(tick) },
        { place: scale.place(mark), width: labels.mark(mark) },
      ]
      below = Math.max(
        below,
        labels.held
          ? heldLength(pair, labels.gap, inset)
          : centredLength(pair, labels.gap, inset),
      )
    }
    if (below > 0) out.set(tick, below)
  }
  return out
}

type PlacedLabel = { place: number; width: number }

/** A label's box, centred on `centre` of `length` but held from passing its far end (`heldAt`). */
function heldBox(centre: number, width: number, length: number): Span {
  const start = Math.min(centre * length - width / 2, length - width)
  return [start, start + width]
}

/** The least plot length, in px, at which two labels centred on their places stand `gap` px apart. */
function centredLength([a, b]: readonly PlacedLabel[], gap: number, inset: number) {
  const apart = Math.abs(a!.place - b!.place)
  if (apart === 0) return Number.POSITIVE_INFINITY
  return ((a!.width + b!.width) / 2 + gap) / apart + inset * 2
}

/**
 * The least plot length, in px, at which two labels centred on their
 * places, each held inside the plot's ends, stand `gap` px apart, from
 * there up to 20,000 px; Infinity when none does.
 */
function heldLength(pair: readonly PlacedLabel[], gap: number, inset: number) {
  const [a, b] = [...pair].sort((one, other) => one.place - other.place)
  const box = (label: PlacedLabel, length: number) =>
    heldBox(
      length > 0 ? (inset + label.place * Math.max(0, length - inset * 2)) / length : 0,
      label.width,
      length,
    )
  const apart = (length: number) =>
    a!.place !== b!.place && !labelsMeet(box(a!, length), box(b!, length), gap)
  let high = 20_000
  if (!apart(high)) return Number.POSITIVE_INFINITY
  let low = 0
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2)
    if (apart(middle)) high = middle
    else low = middle
  }
  return high
}

/**
 * The least length, in px, an axis needs for labels `widths` px wide,
 * centred on `places`, fractions of it in order that may run past its ends,
 * to stand `gap` px apart or more: those of a window scrolling past.
 */
function passingLength(
  places: readonly number[],
  widths: readonly number[],
  gap: number,
): number {
  let least = 0
  for (let at = 1; at < places.length; at += 1) {
    const apart = places[at]! - places[at - 1]!
    const room = ((widths[at - 1] ?? 0) + (widths[at] ?? 0)) / 2 + gap
    least = Math.max(
      least,
      // A float a hair past a whole px rounds onto it rather than past the next.
      apart > 0 ? Math.ceil(room / apart - 1e-9) : Number.POSITIVE_INFINITY,
    )
  }
  return least
}

/**
 * Every `k`th of `ticks` from the first, for each `k` from all of them down
 * to every other, coarsest first: what an axis too short for even its
 * coarsest calendar step shows, so its labels never overlap.
 */
function thinned(ticks: readonly number[]): (readonly number[])[] {
  const sets: (readonly number[])[] = []
  for (let k = ticks.length; k >= 2; k--) {
    const set = ticks.filter((_, at) => at % k === 0)
    if (set.length !== sets.at(-1)?.length) sets.push(set)
  }
  return sets
}

/**
 * The ticks an axis of times draws, and which show at each of its lengths:
 * of `scale`'s calendar steps, the finest whose labels, `width(tick)` px
 * wide, stand `gap` px apart at that length, without its ticks at the axis's
 * ends while only the ticks between fit. Below the coarsest step's own
 * length, every other of its ticks, or fewer, down to the first alone. Read
 * by container queries, as `tickLadder`'s are. On an axis that shows a range,
 * of the ticks in `view`, where any near an end is kept inside it.
 */
function timeLadder(
  scale: TimeScale,
  width: (tick: number) => number,
  gap: number,
  view: ViewSpan = { start: 0, end: 1 },
): { ticks: readonly number[]; steps: readonly TickStep[] } {
  const steps: TickStep[] = []
  let least = 0
  // A tick at either end of the axis is kept inside it, so it needs a step's room more than
  // the ticks between; each step is tried without those first, then whole.
  const inner = (set: readonly number[]) =>
    set.filter((tick) => scale.place(tick) > 0 && scale.place(tick) < 1)
  // Along a window that scrolls, each step's ticks pass through its ends, so none is kept
  // inside or thinned by its place, which would change as it scrolls.
  const scrolls = scale.window !== null
  const sets = scale.setsIn(view)
  const place = (tick: number) => placeInView(scale.place(tick), view)
  const candidates = scrolls
    ? sets
    : [
        ...thinned(sets[0] ?? []),
        ...(isWhole(view)
          ? sets.flatMap((set) =>
              set.length > 2 && inner(set).length < set.length
                ? [inner(set), set]
                : [set],
            )
          : sets.flatMap((set, at) =>
              [set.slice(1, -1), set.slice(1), set.slice(0, -1), set].filter(
                (some) => some === set || some.length > (sets[at - 1]?.length ?? 0),
              ),
            )),
      ]
  for (const set of candidates) {
    const need = scrolls
      ? passingLength(set.map(place), set.map(width), gap)
      : labelsLength(set.map(place), set.map(width), gap)
    const last = steps.at(-1)
    if (!last) {
      steps.push({ from: 0, to: null, shown: set })
      least = need
      continue
    }
    if (need === Number.POSITIVE_INFINITY) continue
    // A finer step that needs no more room than the one before takes its place.
    if (need <= least) {
      last.shown = set
      continue
    }
    // One that needs more room but shows no more ticks only moves them.
    if (set.length <= last.shown.length) continue
    last.to = need
    steps.push({ from: need, to: null, shown: set })
    least = need
  }
  const ticks = [...new Set(steps.flatMap((step) => step.shown))].sort((a, b) => a - b)
  return { ticks, steps }
}

/** The band of the category at `index` among `count`, in reading order, as d3's band scale lays it out. */
function bandAt(
  index: number,
  count: number,
  { gap = 0.3, outer = 0.15 }: BandGaps = {},
): Band {
  const step = 1 / Math.max(1, count - gap + outer * 2)
  return { start: step * (outer + index), size: step * (1 - gap) }
}

/** Where the category at `index` among `count` sits as a point: edge to edge, or the middle for one alone. */
function pointAt(index: number, count: number): Band {
  return { start: count <= 1 ? 0.5 : index / (count - 1), size: 0 }
}

/** The categories keyed `keys` as bands, `gaps` apart. */
function bandScale(keys: readonly string[], gaps: BandGaps = {}): CategoryScale {
  return categoryScale('band', keys, (index) => bandAt(index, keys.length, gaps))
}

/** The categories keyed `keys` as points, edge to edge. */
function pointScale(keys: readonly string[]): CategoryScale {
  return categoryScale('point', keys, (index) => pointAt(index, keys.length))
}

function categoryScale(
  kind: CategoryScale['kind'],
  keys: readonly string[],
  of: (index: number) => Band,
): CategoryScale {
  const centres = keys.map((_, index) => bandCentre(of(index)))
  const places = new Map(keys.map((key, index) => [key, centres[index]!]))
  return {
    kind,
    keys,
    bandAt: of,
    place: (key) => places.get(key) ?? null,
    valueAt: (fraction) => {
      const index = indexAt(fraction, centres)
      return index === null ? null : (keys[index] ?? null)
    },
  }
}

/** The centre of `band`, as a fraction from the reading start. */
function bandCentre(band: Band): number {
  return band.start + band.size / 2
}

/**
 * Which of `centres`, fractions of an axis from its reading start in
 * order, `at` is nearest: the next one from halfway between two; past the
 * ends, the first or last.
 */
function indexAt(at: number, centres: readonly number[]): number | null {
  if (centres.length === 0) return null
  // A binary search: the last centre whose halfway point from the one before is at or before `at`.
  let low = 0
  let high = centres.length - 1
  while (low < high) {
    const middle = (low + high + 1) >> 1
    if (at >= (centres[middle - 1]! + centres[middle]!) / 2) low = middle
    else high = middle - 1
  }
  return low
}

/** What tells two scales apart, so what follows a scale moves only when it changes. */
function scaleSignature(scale: ChartScale): string {
  if (isNumberScale(scale))
    return `${scale.kind}|${scale.domain.join()}|${scale.band.join()}|${scale.ticks.join()}`
  if (scale.kind === 'time')
    return `time|${scale.timeZone}|${scale.domain.join()}|${scale.ticks.join()}|${scale.rows?.join() ?? ''}`
  return `${scale.kind}|${scale.keys.join('\u0000')}`
}

export {
  alignScales,
  type Band,
  type BandGaps,
  bandAt,
  bandCentre,
  bandScale,
  baselineOf,
  type CategoryScale,
  type ChartScale,
  type DomainEnd,
  extentWith,
  extentWithRoom,
  lineLadder,
  FULL_BAND,
  fullBand,
  inBand,
  indexAt,
  isNumberScale,
  linearOver,
  linearScale,
  type LinearScale,
  type LinearScaleOptions,
  logScale,
  type LogScale,
  type LogScaleOptions,
  logTicks,
  markClearance,
  numberExtent,
  type NumberScale,
  onLogScale,
  pointAt,
  pointScale,
  scaleSignature,
  labelsLength,
  spreadAlong,
  tickCountFor,
  thinTicks,
  tickLadder,
  type TickStep,
  timeLadder,
  timeScale,
  type TimeScale,
  type TimeScaleOptions,
}
