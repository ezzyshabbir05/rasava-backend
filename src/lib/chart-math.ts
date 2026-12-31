import type { Band } from '@/lib/chart-scale'
import type { ReactNode } from 'react'

/*
 * The arithmetic every chart with categories shares: which values a series
 * spans once it is stacked, where a mark sits on the plot, which key steps
 * where, and which category names fit. The scales themselves, the range an
 * axis shows and its ticks, are in the chart scale lib. Everything here is a pure function of the data and the
 * chart's options, so the parts that draw only place what it returns. What
 * one kind of chart alone works out, such as a bar's clip, lives in its file.
 */

/** A fill drawn over a series' colour, so series differ by more than colour. */
export type ChartPattern = 'solid' | 'stripes' | 'dots' | 'grid' | 'diagonal'

/** How a series is named and drawn, keyed by its key in the data: shadcn's `ChartConfig`, and a little more. */
export interface ChartSeries {
  label?: ReactNode
  /** Any CSS colour, such as `var(--chart-1)`. */
  color?: string
  /** A colour for each theme, in place of `color`. */
  theme?: { light: string; dark: string }
  /** A pattern over the colour; the chart's `patterns` gives each series one by default. */
  pattern?: ChartPattern
  /** When the chart stacks, the series with the same `stack` stack together, beside the other stacks. */
  stack?: string
  /** What the series is drawn as; the chart's own mark by default. */
  mark?: ChartMark
  /** The value axis the series is read against, by its id; `'value'`, the chart's own, by default. */
  axis?: string
}

/** What a series is drawn as on a cartesian chart. */
export type ChartMark = 'bar' | 'line' | 'area' | 'point'

/** Every key is a series the chart draws, in the order written, which is also the order they stack in. */
export type ChartConfig = Record<string, ChartSeries>

/** One row of the data: a category and a value for each series. */
export type ChartDatum = Record<string, unknown>

export type ChartOrientation = 'vertical' | 'horizontal'

export type ReadingDirection = 'ltr' | 'rtl'

/**
 * How the series of one category combine: side by side, stacked on each
 * other, or stacked to fill the axis as shares of their total. As shares,
 * a row with negative values fills the axis from below zero to above it.
 * Overlapped, the series of one stack stand in front of one another, each
 * from zero, the first written at the back, such as hours booked in front
 * of the hours there are; the stacks sit side by side.
 */
export type ChartStack = 'none' | 'stacked' | 'expand' | 'overlap'

/** Whether the series of a stack add up: stacked or as shares, never side by side or overlapped. */
export function addsUp(stack: ChartStack): boolean {
  return stack === 'stacked' || stack === 'expand'
}

/** A number that can be drawn, or null for a missing value. */
export function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** The sum of what is a number among `values`, or null where none is: a stop still to come has no total, not one of 0. */
export function sumOf(values: readonly unknown[]): number | null {
  const numbers = values.map(numberOf).filter((value) => value !== null)
  return numbers.length > 0 ? numbers.reduce((all, value) => all + value, 0) : null
}

/** Where a series' value starts and ends on the value axis, in data units. */
export type Span = readonly [from: number, to: number]

/** A value given as its two ends, `[from, to]`, such as a range or a step of a waterfall. */
export function rangeOf(value: unknown): Span | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const from = numberOf(value[0])
  const to = numberOf(value[1])
  return from === null || to === null ? null : [from, to]
}

/**
 * The values in `row` of a series made of `parts`, such as a price's open,
 * high, low and close, under the keys the row gives: a part it leaves out
 * isn't there, and one that isn't a number is null, a missing value.
 */
export function partValues(
  row: ChartDatum,
  parts: readonly string[],
): Readonly<Record<string, number | null>> {
  return Object.fromEntries(
    parts
      .filter((part) => Object.hasOwn(row, part))
      .map((part) => [part, numberOf(row[part])]),
  )
}

/**
 * A series' value in `row`: what is under its key, or for a series made of
 * `parts`, the span from the lowest of its parts to the highest. Undefined
 * where the row leaves every part out, and null where no part there is a
 * number.
 */
export function seriesValue(
  row: ChartDatum,
  key: string,
  parts: readonly string[] | undefined,
): unknown {
  if (!parts) return row[key]
  const values = Object.values(partValues(row, parts))
  if (values.length === 0) return undefined
  const numbers = values.filter((value) => value !== null)
  return numbers.length === 0 ? null : [Math.min(...numbers), Math.max(...numbers)]
}

/** Whether `row` has a series at all, under its key or any of its `parts`: a series a row leaves out has nothing there. */
export function hasSeries(
  row: ChartDatum,
  key: string,
  parts: readonly string[] | undefined,
): boolean {
  return (parts ?? [key]).some((part) => Object.hasOwn(row, part))
}

/** A series' value at a stop, by its place: what the spans of a cartesian chart read, never its rows. */
export type SeriesValueOf = (series: string, index: number) => unknown

/** The values of `rows` as the spans read them: each series' under its key in each row. */
export function rowValues(rows: readonly ChartDatum[]): SeriesValueOf {
  return (series, index) => rows[index]?.[series]
}

/**
 * Each series' span at each of `count` stops, null where its value is
 * missing. Side by side or overlapped, a bar runs from zero to its value. Stacked,
 * positive values stack up from zero and negative ones down from it, in the
 * order of `keys`, each stack on its own (`stackOf`); as shares, each stack
 * is divided by the total of its values' sizes, so it fills the axis. A
 * value given as `[from, to]` spans exactly that and never stacks.
 */
export function seriesSpans(
  count: number,
  valueOf: SeriesValueOf,
  keys: readonly string[],
  stack: ChartStack,
  stackOf: (key: string) => string = () => '',
): Record<string, (Span | null)[]> {
  const spans: Record<string, (Span | null)[]> = {}
  for (const key of keys) spans[key] = []
  for (let at = 0; at < count; at += 1) {
    const raw = keys.map((key) => valueOf(key, at))
    const values = raw.map(numberOf)
    const totals = new Map<string, number>()
    if (stack === 'expand') {
      keys.forEach((key, index) => {
        const group = stackOf(key)
        totals.set(group, (totals.get(group) ?? 0) + Math.abs(values[index] ?? 0))
      })
    }
    const up = new Map<string, number>()
    const down = new Map<string, number>()
    keys.forEach((key, index) => {
      const range = rangeOf(raw[index])
      if (range) {
        spans[key]!.push(range)
        return
      }
      const value = values[index]
      if (value === null || value === undefined) {
        spans[key]!.push(null)
        return
      }
      if (!addsUp(stack)) {
        spans[key]!.push([0, value])
        return
      }
      const group = stackOf(key)
      const total = stack === 'expand' ? (totals.get(group) ?? 0) : 1
      const share = total === 0 ? 0 : value / total
      const ends = share >= 0 ? up : down
      const from = ends.get(group) ?? 0
      spans[key]!.push([from, from + share])
      ends.set(group, from + share)
    })
  }
  return spans
}

/**
 * The spans of each series in `series` that isn't `shown`: where it would
 * sit among the shown series, stacked in its place, were it shown with
 * nothing in it. A hidden bar or area collapses there, so it leaves from
 * and comes back to its own place in the stack.
 */
export function hiddenSpans(
  count: number,
  valueOf: SeriesValueOf,
  series: readonly string[],
  shown: readonly string[],
  stack: ChartStack,
  stackOf: (key: string) => string = () => '',
): Record<string, (Span | null)[]> {
  return Object.fromEntries(
    series
      .filter((key) => !shown.includes(key))
      .map((key) => {
        const order = series.filter((k) => k === key || shown.includes(k))
        const zeroed: SeriesValueOf = (k, at) => (k === key ? 0 : valueOf(k, at))
        return [key, seriesSpans(count, zeroed, order, stack, stackOf)[key] ?? []]
      }),
  )
}

/** The stacks of a stacked chart, in the order their first series is written: one for each `stack` in the config. */
export function stacksOf(keys: readonly string[], stackOf: (key: string) => string) {
  return [...new Set(keys.map(stackOf))]
}

/**
 * The lowest and highest value any span reaches, `[0, 0]` with none. A bar
 * that runs from zero takes zero in through its span; a range, such as a
 * day's low to its high, reaches only its ends, so an axis that doesn't keep
 * zero fits it.
 */
export function spanExtent(spans: Record<string, readonly (Span | null)[]>): Span {
  let low = Infinity
  let high = -Infinity
  for (const series of Object.values(spans)) {
    for (const span of series) {
      if (!span) continue
      low = Math.min(low, span[0], span[1])
      high = Math.max(high, span[0], span[1])
    }
  }
  return low > high ? [0, 0] : [low, high]
}

/**
 * How far from zero the spans of `keys` in row `index` reach: the highest
 * value above zero, or with `below`, the lowest below it. Zero when none do.
 */
export function reachOf(
  spans: Record<string, readonly (Span | null)[]>,
  keys: readonly string[],
  index: number,
  below = false,
): number {
  let far = 0
  for (const key of keys) {
    const span = spans[key]?.[index]
    if (!span) continue
    far = below ? Math.min(far, span[0], span[1]) : Math.max(far, span[0], span[1])
  }
  return far
}

/** Whether every value in `data` under `keys` is a whole number, so its ticks should be too. */
export function allWhole(data: readonly ChartDatum[], keys: readonly string[]): boolean {
  return data.every((row) =>
    keys.every((key) => {
      const range = rangeOf(row[key])
      if (range) return Number.isInteger(range[0]) && Number.isInteger(range[1])
      const value = numberOf(row[key])
      return value === null || Number.isInteger(value)
    }),
  )
}

/** The physical start of `band` from the left, or from the top for an axis that runs down. */
export function physicalStart(
  band: Band,
  axis: 'inline' | 'block',
  direction: ReadingDirection,
): number {
  return axis === 'inline' && direction === 'rtl'
    ? 1 - band.start - band.size
    : band.start
}

/**
 * The point on a category at `along` of the value axis, centred across its
 * `band`, as fractions of the plot from its physical left and top: where a
 * value label sits.
 */
export function plotPoint(
  band: Band,
  along: number,
  orientation: ChartOrientation,
  direction: ReadingDirection,
): XYValue {
  const centre =
    physicalStart(band, orientation === 'vertical' ? 'inline' : 'block', direction) +
    band.size / 2
  if (orientation === 'vertical') return { x: centre, y: 1 - along }
  return { x: direction === 'rtl' ? 1 - along : along, y: centre }
}

/**
 * The step from `index` that a key asks for along the categories, or null
 * for a key that isn't one of the chart's. The keys follow the WAI-ARIA
 * slider, whose value is `sliderValue`: Up and the arrow pointing along
 * reading order raise it, Down and the other arrow lower it, Page Up and
 * Page Down move a tenth of the way, and Home and End go to its ends.
 */
export function stepIndex(
  key: string,
  index: number,
  count: number,
  orientation: ChartOrientation,
  direction: ReadingDirection,
): number | null {
  if (count === 0) return null
  const page = Math.max(1, Math.round(count / 10))
  const forward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
  const back = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft'
  const value = sliderValue(index, count, orientation)
  const next =
    key === 'ArrowUp' || key === forward
      ? value + 1
      : key === 'ArrowDown' || key === back
        ? value - 1
        : key === 'PageUp'
          ? value + page
          : key === 'PageDown'
            ? value - page
            : key === 'Home'
              ? 1
              : key === 'End'
                ? count
                : null
  if (next === null) return null
  return indexOfValue(Math.min(count, Math.max(1, next)), count, orientation)
}

/**
 * The slider value of the category at `index`, from 1 to `count`: along
 * reading order for upright bars, and from the bottom for lying ones, which
 * run down the page, so Up raises it as the slider pattern asks.
 */
export function sliderValue(index: number, count: number, orientation: ChartOrientation) {
  return orientation === 'vertical' ? index + 1 : count - index
}

function indexOfValue(value: number, count: number, orientation: ChartOrientation) {
  return orientation === 'vertical' ? value - 1 : count - value
}

/**
 * Where a point is along the category axis of a plot whose box is `box`, as
 * a fraction from the reading start: across the page for upright bars, down
 * it for lying ones.
 */
export function alongCategories(
  point: { x: number; y: number },
  box: { left: number; top: number; width: number; height: number },
  orientation: ChartOrientation,
  direction: ReadingDirection,
): number {
  if (orientation === 'horizontal') {
    return box.height === 0 ? 0 : (point.y - box.top) / box.height
  }
  const fromLeft = box.width === 0 ? 0 : (point.x - box.left) / box.width
  return direction === 'rtl' ? 1 - fromLeft : fromLeft
}

/**
 * The column a category's trigger fills, so the columns meet: from halfway
 * to the category before to halfway to the next, and out to the ends for the
 * first and last, as fractions from the physical left, or the top.
 */
export function columnOf(
  index: number,
  centres: readonly number[],
  orientation: ChartOrientation,
  direction: ReadingDirection,
): Band {
  const centre = centres[index] ?? 0
  const before = centres[index - 1]
  const after = centres[index + 1]
  const start = before === undefined ? 0 : (before + centre) / 2
  const end = after === undefined ? 1 : (centre + after) / 2
  const size = end - start
  return orientation === 'vertical' && direction === 'rtl'
    ? { start: 1 - end, size }
    : { start, size }
}

/**
 * The change from `previous` to `value` as a share of `previous`'s size,
 * such as 0.25 for a quarter up, or null when a share says nothing: no
 * previous value, or one of zero, or one across zero from it, as a loss that
 * turns into a profit is no percentage of it.
 */
export function changeSince(value: unknown, previous: unknown): number | null {
  const now = numberOf(value)
  const before = numberOf(previous)
  if (now === null || before === null || before === 0) return null
  if (Math.sign(now) === -Math.sign(before)) return null
  return (now - before) / Math.abs(before)
}

/** A value worked out from the data, for a reference line. */
export type ChartSummary = 'average' | 'median' | 'min' | 'max'

/** The `kind` of `values`, missing ones left out, or null with none to go on. */
export function summaryOf(values: readonly unknown[], kind: ChartSummary): number | null {
  const numbers = values.flatMap((value) => {
    const number = numberOf(value)
    return number === null ? [] : [number]
  })
  if (numbers.length === 0) return null
  if (kind === 'min') return Math.min(...numbers)
  if (kind === 'max') return Math.max(...numbers)
  if (kind === 'average') return numbers.reduce((all, n) => all + n, 0) / numbers.length
  const sorted = [...numbers].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/**
 * How many categories one label stands for, so labels `minLength` px long
 * never crowd an axis `length` px long: 1 shows every label, 2 every other.
 */
export function labelStep(count: number, length: number, minLength: number): number {
  if (count === 0 || length <= 0) return 1
  return Math.max(1, Math.ceil((count * minLength) / length))
}

/**
 * About how long a category's label is, in px, at the axis's 12px text: each
 * character at about its width in a sans-serif such as Geist or Inter, and
 * room either side. Close enough to thin out a long run of labels without
 * measuring each one, and to lay an axis out as it will look before the font
 * is known.
 */
export function labelLength(text: string): number {
  return 12 + textLength(text)
}

/** About how wide `text` is, in px, at the chart's 12px text, with no room around it. */
export function textLength(text: string): number {
  let length = 0
  for (const character of text) length += characterWidth(character)
  return length
}

/** About how wide a character is at 12px, by its kind. */
function characterWidth(character: string): number {
  if (/\d/.test(character)) return 7.7
  if (character === ' ') return 3
  if (/[A-Z]/.test(character)) return 8.1
  if (/[a-z]/.test(character)) return 6.2
  // Han, kana and hangul, a full em each.
  if (/[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(character)) return 12
  if (/\p{L}/u.test(character)) return 6.6
  return 4
}

/**
 * Where a name `width` px wide sits on an axis `length` px long, as its
 * start and end in px: centred on `centre` (a fraction of the axis), but
 * kept inside it, so a whole name at either end stays in view.
 */
export function labelBox(centre: number, width: number, length: number): Span {
  const start = Math.min(
    Math.max(0, centre * length - width / 2),
    Math.max(0, length - width),
  )
  return [start, start + width]
}

/** Whether a place, as a fraction of an axis, is on it: a float's last digits past either end still are. */
export function isOnAxis(centre: number): boolean {
  return centre > -1e-6 && centre < 1 + 1e-6
}

/** Whether two names' boxes come closer than `gap` px. */
export function labelsMeet(a: Span, b: Span, gap = 4): boolean {
  return a[0] < b[1] + gap && b[0] < a[1] + gap
}

/**
 * Which of an axis's names, in order, show while a plot that scrolls holds
 * still anywhere along them: each whose centre is on the axis, kept inside
 * it, but for one moved in from an end that would come closer than `gap` px
 * to another, which steps aside.
 */
export function restingLabels(
  labels: readonly { centre: number; width: number }[],
  length: number,
  gap: number,
): boolean[] {
  const placed = labels.map(({ centre, width }) => {
    const box = labelBox(centre, width, length)
    const isMoved = Math.abs(box[0] + width / 2 - centre * length) > 1e-6
    return { box, isOn: isOnAxis(centre), isMoved }
  })
  const kept = placed.filter(({ isOn, isMoved }) => isOn && !isMoved)
  return placed.map((label) => {
    if (!label.isOn || !label.isMoved) return label.isOn
    if (kept.some(({ box }) => labelsMeet(label.box, box, gap))) return false
    kept.push(label)
    return true
  })
}

/**
 * How far apart a category axis's names sit, as a share of the axis: an even
 * share each, or less where they don't fill it, as the columns of a grid of
 * hexagons don't, half a cell short of its end.
 */
export function namePitch(names: readonly { centre: number }[]): number {
  if (names.length === 0) return 0
  const even = 1 / names.length
  if (names.length === 1) return even
  // Evenly spread names sit an even share apart, give or take the float's last digits.
  const apart = Math.abs(names[1]!.centre - names[0]!.centre)
  return apart < even - 1e-9 ? apart : even
}

/** Every so many names along an axis, the first of them at `from`. */
export interface AxisStride {
  every: number
  from: number
}

/**
 * The names a category axis `length` px long shows, as `skipped` indexes, and
 * the room each has, in px: every few in a long run, at one stride from the
 * first name throughout, each `minLength` px or more apart, and none that
 * would meet the lit name. The stride grows until no name on it meets the
 * one before, as a name kept inside the axis at either end can, so a pinned
 * end never leaves an uneven gap, with each name cut to the first stride's
 * room. Each name has its centre, a share of the
 * axis, and its width in px; the lit one shows whole.
 *
 * On an axis that shows a range, `names` are those in view and `first` is
 * the first one's place among them all: the stride counts from there, so it
 * holds as the range slides, and a name kept inside either end that would
 * meet the next steps aside rather than widening it.
 *
 * Where values stand over some of the stops (`standing`), an axis with no
 * room for every name shows theirs, as long as those don't meet.
 */
export function axisNames(
  names: readonly { centre: number; width: number }[],
  length: number,
  {
    minLength,
    gap,
    lit = null,
    first = null,
    standing = null,
  }: {
    minLength: number
    gap: number
    lit?: number | null
    first?: number | null
    standing?: AxisStride | null
  },
): AxisStride & { room: number; skipped: Set<number> } {
  const pitch = namePitch(names) * length
  // Less a hair, so a name that fits exactly isn't pushed to the next step by the float's last digits.
  let every = pitch <= 0 ? 1 : Math.max(1, Math.ceil(minLength / pitch - 1e-9))
  // Each name has the room of the first stride, even when a pinned end widens it: a cut name as
  // wide as a wider stride's room would meet the next one again, however far the stride grows.
  const room = names.length === 0 ? 0 : Math.max(0, pitch * every - gap)
  const boxAt = (index: number, room: number) => {
    const name = names[index]!
    return labelBox(name.centre, Math.min(name.width, room), length)
  }
  // The stride doesn't follow the lit name, so the names stay put while the pointer moves.
  const stepMeets = (step: number, from = 0) => {
    for (let index = from + step; index < names.length; index += step)
      if (labelsMeet(boxAt(index, room), boxAt(index - step, room))) return true
    return false
  }
  while (first === null && every < names.length && stepMeets(every)) every += 1
  let from = 0
  if (
    first === null &&
    every > 1 &&
    standing &&
    !stepMeets(standing.every, standing.from)
  )
    ({ every, from } = standing)
  const isNamed = (index: number) => (index + (first ?? 0) - from) % every === 0
  const skipped = new Set<number>()
  const onStride = names.flatMap((_, index) => (isNamed(index) ? [index] : []))
  const meets = (a: number | undefined, b: number | undefined) =>
    a !== undefined && b !== undefined && a !== b
      ? labelsMeet(boxAt(a, room), boxAt(b, room))
      : false
  if (first !== null && meets(onStride[0], onStride[1])) skipped.add(onStride.shift()!)
  if (first !== null && meets(onStride.at(-2), onStride.at(-1)))
    skipped.add(onStride.pop()!)
  const litName = lit === null ? undefined : names[lit]
  const litBox = litName ? labelBox(litName.centre, litName.width, length) : null
  names.forEach((_, index) => {
    if (index === lit) return
    if (!isNamed(index) || (litBox !== null && labelsMeet(boxAt(index, room), litBox)))
      skipped.add(index)
  })
  return { every, from, room, skipped }
}

/**
 * The order a cascade reaches the bar at `index` among `count`, from 0 for
 * the first to 1 for the last: from the reading start, from the end, or out
 * from the centre. `rank` orders them by value instead, 0 for the largest.
 */
export function cascadeAt(
  index: number,
  count: number,
  from: 'start' | 'end' | 'centre' = 'start',
  rank?: number,
): number {
  if (count <= 1) return 0
  if (rank !== undefined) return rank / (count - 1)
  if (from === 'end') return (count - 1 - index) / (count - 1)
  if (from === 'centre') {
    const middle = (count - 1) / 2
    return middle === 0 ? 0 : Math.abs(index - middle) / middle
  }
  return index / (count - 1)
}

/** A point of a chart whose x is a value too, such as a scatter's: its two values. */
export interface XYValue {
  x: number
  y: number
}

/**
 * The point nearest `at` among `points`, each placed as fractions of a plot
 * `size` px across from its physical left and its top, and measured in px,
 * so a wide plot doesn't favour points above and below. A missing point is
 * skipped; null with none.
 */
export function nearestPoint(
  points: readonly (XYValue | null)[],
  at: XYValue,
  size: { width: number; height: number },
): number | null {
  let nearest: number | null = null
  let distance = Infinity
  points.forEach((point, index) => {
    if (!point) return
    const dx = (point.x - at.x) * size.width
    const dy = (point.y - at.y) * size.height
    const squared = dx * dx + dy * dy
    if (squared < distance) {
      nearest = index
      distance = squared
    }
  })
  return nearest
}

/**
 * Where a key goes from the point at `from`, among points placed by two
 * values, or null for a key that isn't the chart's. The arrows along the x
 * axis step to the next point by x, the one pointing along reading order to
 * a higher one, and Up and Down to the next by y; Page Up and Page Down move
 * a tenth of the way by x, and Home and End go to the lowest and highest x.
 * Points that tie take their y, then their place in the data, so every
 * point is reached.
 */
export function stepPoint(
  points: readonly XYValue[],
  from: number,
  key: string,
  direction: ReadingDirection,
): number | null {
  if (points.length === 0) return null
  const forward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
  const back = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft'
  const order = pointOrder(points, keyAxis(key))
  const at = Math.max(0, order.indexOf(from))
  const page = Math.max(1, Math.round(points.length / 10))
  const next =
    key === forward || key === 'ArrowUp'
      ? at + 1
      : key === back || key === 'ArrowDown'
        ? at - 1
        : key === 'PageUp'
          ? at + page
          : key === 'PageDown'
            ? at - page
            : key === 'Home'
              ? 0
              : key === 'End'
                ? order.length - 1
                : null
  if (next === null) return null
  return order[Math.min(order.length - 1, Math.max(0, next))] ?? null
}

/** The axis a key steps along among points placed by two values: Up and Down step by y, every other key by x. */
export function keyAxis(key: string): 'x' | 'y' {
  return key === 'ArrowUp' || key === 'ArrowDown' ? 'y' : 'x'
}

/** The points' indexes from the lowest `along` value up, ties taking the other value, then their place in the data. */
function pointOrder(points: readonly XYValue[], along: 'x' | 'y'): number[] {
  const other = along === 'x' ? 'y' : 'x'
  return points
    .map((point, index) => ({ point, index }))
    .sort(
      (a, b) =>
        a.point[along] - b.point[along] ||
        a.point[other] - b.point[other] ||
        a.index - b.index,
    )
    .map(({ index }) => index)
}

/**
 * The place of the point at `index` among `points` along `along`, from 1,
 * in the order the arrows on that axis step through: a slider's value over
 * them, so the key that steps to a higher point raises it.
 */
export function pointRank(
  points: readonly XYValue[],
  index: number,
  along: 'x' | 'y' = 'x',
): number {
  return Math.max(0, pointOrder(points, along).indexOf(index)) + 1
}

/**
 * A cell of a chart drawn as a grid of cells, such as a heatmap's: its
 * column, from 0 at the reading start, and its row, from 0 at the top.
 */
export interface GridCell {
  column: number
  row: number
}

/**
 * Where a key goes from the cell at `from` among `cells`, as the WAI-ARIA
 * grid's keys move: the arrow pointing along reading order to the next
 * column and the other to the one before, Up and Down a row, Home and End
 * to the first and last cell of its row, and Page Up and Page Down to the
 * top and the bottom of its column. Where no cell is there, past an edge,
 * the cell reached stays. Null for a key that isn't the chart's.
 */
export function stepCell(
  cells: readonly GridCell[],
  from: number,
  key: string,
  direction: ReadingDirection,
): number | null {
  const at = cells[from]
  if (!at) return null
  const forward = direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
  const back = direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft'
  const inRow = (index: number) => cells[index]?.row === at.row
  const inColumn = (index: number) => cells[index]?.column === at.column
  const indexes = cells.map((_, index) => index)
  const ends = (
    keep: (index: number) => boolean,
    along: 'column' | 'row',
    last: boolean,
  ) =>
    indexes
      .filter(keep)
      .reduce((best, index) =>
        cells[index]![along] > cells[best]![along] === last ? index : best,
      )
  const target =
    key === forward
      ? { column: at.column + 1, row: at.row }
      : key === back
        ? { column: at.column - 1, row: at.row }
        : key === 'ArrowUp'
          ? { column: at.column, row: at.row - 1 }
          : key === 'ArrowDown'
            ? { column: at.column, row: at.row + 1 }
            : null
  if (target) {
    const found = cells.findIndex(
      (cell) => cell.column === target.column && cell.row === target.row,
    )
    return found === -1 ? from : found
  }
  if (key === 'Home') return ends(inRow, 'column', false)
  if (key === 'End') return ends(inRow, 'column', true)
  if (key === 'PageUp') return ends(inColumn, 'row', false)
  if (key === 'PageDown') return ends(inColumn, 'row', true)
  return null
}

/**
 * The column and row under `at`, a point given as fractions of a grid of
 * `columns` by `rows` from its physical left and its top: columns run from
 * the reading start. A point past an edge takes the cell at that edge.
 */
export function gridCellAt(
  at: { x: number; y: number },
  columns: number,
  rows: number,
  direction: ReadingDirection,
): GridCell {
  const along = direction === 'rtl' ? 1 - at.x : at.x
  const clamp = (value: number, count: number) =>
    Math.min(count - 1, Math.max(0, Math.floor(value * count)))
  return { column: clamp(along, columns), row: clamp(at.y, rows) }
}

/**
 * Where a step up (-1) or down (1) `order`, drawn top first, lands from
 * `from`: Up and Down through a chart's series. From none, or from one not
 * in it, Up goes to the top and Down to the bottom, as they point; a step
 * past either end goes back to none, so every series shows again.
 */
export function stepThrough(
  order: readonly string[],
  from: string | null,
  step: -1 | 1,
): string | null {
  const at = from === null ? -1 : order.indexOf(from)
  if (at === -1) return (step === -1 ? order[0] : order.at(-1)) ?? null
  return order[at + step] ?? null
}
