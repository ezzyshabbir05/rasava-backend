'use client'

import { useSpinner } from '@/components/kino/spinner'
import { chartColor, seriesVariable } from '@/lib/chart-colour'
import type { ChartLive } from '@/lib/chart-live-clock'
import {
  type AxisStride,
  type ChartConfig,
  type ChartDatum,
  type ChartMark,
  type ChartOrientation,
  numberOf,
  rangeOf,
  type ReadingDirection,
  type Span,
  type XYValue,
} from '@/lib/chart-math'
import type { StopNote } from '@/lib/chart-notes'
import type { ChartView } from '@/lib/chart-range'
import type { ChartRangeState } from '@/lib/chart-range-layer'
import {
  ChangeText,
  type ChartFocusProps,
  type ChartFormat,
  type ChartItem,
  type ChartMessages,
  type ChartMoves,
  type ChartReader,
  type ChartRootProps,
  type ChartRootState,
  type ChartRootValue,
  percent,
  seriesColor,
  SeriesKey,
  Swatch,
  tooltipQuietClassName,
  useBefore,
  useChartFocus,
  useChartGroup,
  useChartMoves,
  useChartRoot,
  useChartRootValue,
  useLeaving,
  tooltipStackClassName,
  TooltipTitle,
} from '@/lib/chart-root'
import {
  type Band,
  type ChartScale,
  type DomainEnd,
  isNumberScale,
  type NumberScale,
  scaleSignature,
  type tickLadder,
  type TimeScale,
} from '@/lib/chart-scale'
import {
  chartStatus,
  type ChartStatus,
  type ChartTable,
  type ChartTarget,
  indexOfKey,
  targetKey,
} from '@/lib/chart-state'
import { useControllable } from '@/lib/controllable'
import { mergeRefs } from '@/lib/refs'
import {
  Children,
  type ComponentProps,
  createContext,
  type CSSProperties,
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * What every family of charts shares beside the root (`chart-root`): the
 * props every chart takes, how it loads, plays its entrance and keeps what
 * leaves, `activeIndex` and picking, the parts written inside it and what
 * they declare, the frame its axes read, the words of a chart whose stops
 * hold a value per series, and the tooltip of a share. A family's frame
 * provides the contexts here, so the shared parts (`chart.tsx`) read the
 * root and these, never a family's own.
 */

/* The frame: the scales the axes, the grid and reference lines read. */

/**
 * One axis of the frame: its scale, the one before its last change, so what
 * arrives starts where it would have been, and how it writes and titles its
 * values when its part is given neither.
 */
interface FrameAxis<Scale extends ChartScale> {
  scale: Scale
  previous: Scale
  /** How it writes its values; the chart's `format` by default. */
  format?: ChartFormat
  /** What it measures, which titles it unless its part is given a `label`. */
  label?: string
}

/** A place across in CSS: of the plot (`cqw`), or of a range's layer, as wide as the whole period needs (`%`). */
type AcrossUnit = 'cqw' | '%'

/** A box of no size a mark is placed by, whose `translate` is in the unit: a percentage is of its own width. */
const acrossClassName: Record<AcrossUnit, string> = { cqw: 'size-0', '%': 'h-0 w-full' }

/**
 * The frame the marks stand in: the x axis, categories or numbers, and the
 * value axes by their ids, `'value'` the chart's own. The axes, the grid and
 * reference lines read it, and the pointer and the keys find what is under
 * them by it: along the categories, or among points by both values.
 */
interface ChartFrame {
  x: FrameAxis<ChartScale>
  /** Each value axis, by its id: the chart's own, `value`, always. */
  y: Readonly<Record<string, FrameAxis<NumberScale>>> & { value: FrameAxis<NumberScale> }
  /** Where marks grow from on each value axis, as a fraction of it. */
  baselines: Readonly<Record<string, number>> & { value: number }
  /** The id of the value axis a series is read against. */
  axisOf: (key: string) => string
  /** Whether a series adds to its category's total, as the tooltip's total row sums it: one that stacks on the chart's own value axis. */
  totals: (key: string) => boolean
  /**
   * Whether its range waits for the plot's size, because a part keeps room
   * in px past the value axis's end, as labels past the bars do: until the
   * plot is measured, as in the server's HTML, the plot and its axes hold
   * their place unseen rather than show a range that then shifts.
   */
  measuring: boolean
  /**
   * An x of times that shows a window of them, still or live: the clock the
   * layers placed by x move with (`ChartLiveLayer`). Null for an x that
   * shows all of it.
   */
  live: ChartLive | null
  /** What of the x axis the plot shows, at rest: all of it on a chart with no range. */
  view: ChartView
  /** What a place across is written in, in the layers placed by x. */
  across: AcrossUnit
  /**
   * The range of its rows the chart shows, which the layers placed by x move
   * with (`ChartRangeLayer`). Null for a chart that was given none.
   */
  range: ChartRangeState | null
}

/** An axis of the frame by its id: `'x'`, or a value axis's, `'value'` the chart's own. */
type ChartAxis = string

/**
 * A name on an axis that names things: a category's, or on a grid of cells,
 * a column's or a row's, over the band of the axis it names, such as a
 * month over its weeks.
 */
interface ChartAxisName {
  key: string
  /** The name as the data has it, which the axis writes. */
  value: unknown
  /** Its place among the axis's names. */
  index: number
  band: Band
  leaving: boolean
}

/**
 * The frame's axis `axis` when it runs along numbers: a value axis, or the x
 * axis of a chart whose x is a number, such as a scatter. None for an x
 * axis of categories, or an id the chart has no axis for.
 */
function numberAxis(
  chart: { frame: ChartFrame },
  axis: ChartAxis,
): FrameAxis<NumberScale> | null {
  if (axis !== 'x') return chart.frame.y[axis] ?? null
  const { scale, previous, format, label } = chart.frame.x
  if (!isNumberScale(scale)) return null
  // A new x of numbers slides from where the same range put it.
  return { scale, previous: isNumberScale(previous) ? previous : scale, format, label }
}

/** The frame's x axis when it runs along times, such as a year of days on a line chart; none otherwise. */
function timeAxis(chart: { frame: ChartFrame }): FrameAxis<TimeScale> | null {
  const { scale, previous, format, label } = chart.frame.x
  if (scale.kind !== 'time') return null
  return { scale, previous: previous.kind === 'time' ? previous : scale, format, label }
}

/**
 * The scale a value axis had before its last change, by its signature, for
 * each axis of `scales`, so ticks and marks slide from where they were.
 */
function usePreviousScales<Scale extends ChartScale>(
  scales: Readonly<Record<string, Scale>>,
): Readonly<Record<string, Scale>> {
  const signature = Object.entries(scales)
    .map(([axis, scale]) => `${axis}=${scaleSignature(scale)}`)
    .join(';')
  return useBefore(scales, signature)
}

/** The least room between two value ticks, in px: up the axis, and along it. */
const TICK_SPACING = { upright: 32, across: 56 } as const

/* Places on the plot, in CSS and as fractions. */

/** A line along the plot's height, or across its width, that `axisSlide` moves. */
const slideLine = {
  x: 'absolute inset-y-0 left-0 w-0',
  y: 'absolute inset-x-0 top-0 h-0',
} as const

/** A layer over an axis's area that its sliding labels measure their slide in. */
const axisLayerClassName = 'pointer-events-none absolute inset-0 [container-type:size]'

/**
 * A tick, a grid line or a reference sliding along the value axis: in from
 * where the old range put it, and fading as it leaves. The resting place is
 * a variable too, so an inline style never overrules the starting one.
 */
const tickMove =
  '[translate:var(--tick-to)] transition-none group-data-mounted/chart:transition-[translate,opacity] duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-mounted/chart:starting:[translate:var(--tick-from)] group-data-mounted/chart:starting:opacity-0 data-leaving:opacity-0 motion-reduce:group-data-mounted/chart:transition-opacity'

/**
 * A line of no thickness slid to `place` along one axis of the size
 * container it sits in, a fraction of the value axis from its start, from
 * where `from` put it. Across the page, values run from the reading start;
 * up the page, from the bottom. Being no thicker than a line, it never makes
 * the page scroll wherever it slides. What sits on it is placed from its
 * physical top left. In a range's layer it is as wide as the layer, and
 * `unit` is `%`.
 */
function axisSlide(
  axis: 'x' | 'y',
  place: number,
  from: number,
  direction: ReadingDirection,
  unit?: AcrossUnit,
): CSSProperties {
  return {
    '--tick-to': slideTo(axis, place, direction, unit),
    '--tick-from': slideTo(axis, from, direction, unit),
  } as CSSProperties
}

/** The `translate` that puts a line at `place` along the value axis. */
function slideTo(
  axis: 'x' | 'y',
  place: number,
  direction: ReadingDirection,
  unit: AcrossUnit = 'cqw',
) {
  return axis === 'x'
    ? `${plotOffset(direction === 'rtl' ? 1 - place : place, unit)} 0`
    : `0 ${plotOffset(1 - place, 'cqh')}`
}

/**
 * Where `place`, a fraction of the plot from its physical left or top, sits
 * along it in CSS, with `unit` the plot's width (`cqw`) or height (`cqh`), or
 * `%` for an element as wide as a range's layer.
 * A chart with an `inset`, such as a scatter, keeps that many px clear
 * inside each edge, as `--chart-inset`, so a point at either end of an axis
 * is drawn whole; on any other chart it is the place itself.
 */
function plotOffset(place: number, unit: AcrossUnit | 'cqh') {
  const share = Math.round(place * 1e6) / 1e6
  return `calc(var(--chart-inset, 0px) + ${share} * (100${unit} - 2 * var(--chart-inset, 0px)))`
}

/**
 * The same place as a fraction of the plot's whole `length` in px, for what
 * JavaScript places, such as a tooltip.
 */
function plotFraction(place: number, length: number, inset: number) {
  if (length <= 0) return place
  return (inset + place * Math.max(0, length - inset * 2)) / length
}

/**
 * Where a point placed by both values sits on the plot, as fractions of it
 * from its physical left and its top, from its place along x from the
 * reading start and up the value axis.
 */
function plotPlace(point: XYValue, direction: ReadingDirection): XYValue {
  return { x: direction === 'rtl' ? 1 - point.x : point.x, y: 1 - point.y }
}

/** The physical side a part of a chart that scrolls sideways holds still on: the frame takes the opposite direction to the page, so a logical inset would land on the wrong side. */
function stickTo(side: 'start' | 'end', direction: ReadingDirection) {
  return (side === 'start') === (direction === 'ltr')
    ? 'group-data-scrolls/chart:left-0'
    : 'group-data-scrolls/chart:right-0'
}

/**
 * The ticks to draw, `drawn` or `scale`'s own, each with its text as `write`
 * gives it, and, until the move their range changed in has ended, every one
 * drawn before that the scale no longer has, which fades as it slides toward
 * where the new scale puts it, so the change of range shows. A tick leaving
 * keeps the text it was written with, so a change of format, such as counts
 * to shares, never rewrites it on its way out. A tick still fading in when
 * the range turns back fades out from where it is. In value order, so no
 * tick's element moves in the page, which would make it jump.
 */
function useTicks(
  scale: { ticks: readonly number[] } | null,
  drawn?: readonly number[],
  write?: (value: number) => string,
) {
  const ticks = drawn ?? scale?.ticks ?? NO_TICKS
  const written = ticks.map((value) => ({ value, text: write?.(value) ?? '' }))
  const leaving = useLeaving(useChartMoves(), written, tickKey, { fades: true })
  return [
    ...written.map((tick) => ({ ...tick, leaving: false })),
    ...leaving.map((tick) => ({ ...tick, leaving: true })),
  ].sort((a, b) => a.value - b.value)
}

/**
 * The ticks that show at each length of a short axis, `line` the way its
 * ticks stack, by container queries, so they are right from the first
 * paint. The range stays the one the chart's tick count rounds to. A tick
 * leaving keeps what `before`, the ladder it left, showed, so one never
 * shown never shows as it goes; one the ladder hides fades as it slides.
 */
function TickSteps({
  id,
  ladder,
  before,
  line,
}: {
  id: string
  ladder: ReturnType<typeof tickLadder>
  before: ReturnType<typeof tickLadder>
  line: 'x' | 'y'
}) {
  const size = line === 'y' ? 'height' : 'width'
  const gone = before.ticks.filter((tick) => !ladder.ticks.includes(tick))
  const rules = [
    ...ladder.steps.map((step) => [step, ladder.ticks] as const),
    ...before.steps.map((step) => [step, gone] as const),
  ].flatMap(([{ from, to, shown }, ticks]) => {
    const hidden = ticks
      .filter((tick) => !shown.includes(tick))
      .map((tick) => `[data-ticks='${id}'] [data-tick='${tick}']`)
    if (hidden.length === 0) return []
    const query = [
      from > 0 && `(${size} >= ${from}px)`,
      to !== null && `(${size} < ${to}px)`,
    ]
      .filter(Boolean)
      .join(' and ')
    return [`@container ${query} { ${hidden.join(',')} { opacity: 0 } }`]
  })
  if (rules.length === 0) return null
  // `hidden`: ui-sdk's agent reads a row's words, a style's rules included (chart-root.tsx).
  // oxlint-disable-next-line react/no-danger -- the rules are worked out from the chart's own ticks
  return <style hidden dangerouslySetInnerHTML={{ __html: rules.join(' ') }} />
}

function tickKey(tick: { value: number }) {
  return String(tick.value)
}

const NO_TICKS: readonly number[] = []

/* Times and locales. */

/** A locale for the dates lib: the chart's own when it is one tag. */
function localeTag(locale: Intl.LocalesArgument): string | undefined {
  if (typeof locale === 'string') return locale
  if (locale instanceof Intl.Locale) return locale.toString()
  if (Array.isArray(locale)) return localeTag(locale[0])
  return undefined
}

/* The parts written inside a chart, and what they declare as it renders. */

/** A series whose values from the category keyed `from` on are projected. */
interface ChartForecast {
  series: string
  from: string
}

/** Whether the value of `series` at `index`, a place among `current`, is a forecast. */
function isForecast(
  chart: { forecasts: readonly ChartForecast[]; current: readonly { key: string }[] },
  series: string,
  index: number,
) {
  return chart.forecasts.some((forecast) => {
    if (forecast.series !== series) return false
    const from = chart.current.findIndex((category) => category.key === forecast.from)
    return from !== -1 && index >= from
  })
}

/** A component that tells its chart about itself as it renders, with a static `declare` of its props. */
type DeclaringPart<Props, Declaration> = ((props: Props) => ReactNode) & {
  declare: (props: Props) => Declaration
}

/** What the parts in a chart declared, and each declaration's signature, which a part looks for to know it was read. */
interface ChartParts<Declaration> {
  declarations: readonly Declaration[]
  signatures: ReadonlySet<string>
}

/**
 * The parts in `children`, as a chart reads them: straight inside it, in a
 * fragment, or in an array. A part wrapped in a component of yours can't be
 * read.
 */
function partsIn(children: ReactNode): ReactElement[] {
  const parts: ReactElement[] = []
  Children.forEach(children, (node) => {
    if (!isValidElement<{ children?: ReactNode }>(node)) return
    if (node.type === Fragment) {
      parts.push(...partsIn(node.props.children))
      return
    }
    // A part a server component wrote reaches the chart not yet loaded, so it can't be read.
    if ((node.type as { $$typeof?: symbol }).$$typeof === LAZY) {
      throw new Error(
        "A chart's parts are read as it renders, so it is written in a client component: put `'use client'` at the top of the file that composes it.",
      )
    }
    parts.push(node)
  })
  return parts
}

/**
 * What the parts in `children` declare (`partsIn`). One the chart can't read
 * says so when it renders (`useDeclared`). `signatureOf` tells one
 * declaration from another; an empty signature says nothing to read.
 */
function chartParts<Declaration>(
  children: ReactNode,
  signatureOf: (declaration: Declaration) => string,
): ChartParts<Declaration> {
  const declarations = partsIn(children).flatMap(({ type, props }) => {
    const { declare } = type as { declare?: (props: unknown) => Declaration }
    return typeof declare === 'function' ? [declare(props)] : []
  })
  return { declarations, signatures: new Set(declarations.map(signatureOf)) }
}

/** What React marks a component that is still loading with. */
const LAZY = Symbol.for('react.lazy')

/** The signatures of what the chart's parts declared, which each family's frame provides. */
const ChartPartsContext = createContext<{ signatures: ReadonlySet<string> } | null>(null)

/**
 * Throws when a part that declares something wasn't read by its chart,
 * because it sits inside a component of yours: the chart would draw a range
 * that leaves it out, or a series it doesn't know.
 */
function useDeclared<Declaration>(
  name: string,
  declaration: Declaration,
  signatureOf: (declaration: Declaration) => string,
) {
  const parts = use(ChartPartsContext)
  if (!parts) throw new Error('Chart parts go inside a chart, such as a `BarChart`.')
  const signature = signatureOf(declaration)
  if (signature !== '' && !parts.signatures.has(signature)) throw unreadPart(name)
}

/** The error of a part its chart couldn't read. */
function unreadPart(name: string) {
  return new Error(
    `\`${name}\` goes straight inside its chart, or in a fragment there, so the chart reads it as it renders; inside a component of yours, the chart can't see it.`,
  )
}

/**
 * Throws when the config and the parts disagree: a series in the config no
 * part draws, a part's series the config doesn't name, or a part that draws
 * a series as other than the config says. `marks` are the series the parts
 * draw, and as what; `own` is what a series that names no mark is drawn as.
 */
function checkSeries(
  config: ChartConfig,
  marks: ReadonlyMap<string, ChartMark>,
  own: ChartMark,
) {
  for (const [key, mark] of marks) {
    const entry = config[key]
    if (!entry) {
      throw new Error(
        `A part draws the series \`${key}\`, which the chart's \`config\` doesn't name. Add it to the config.`,
      )
    }
    const says = entry.mark ?? own
    if (says !== mark) {
      throw new Error(
        `The config draws the series \`${key}\` as \`${says}\`, but its part draws it as \`${mark}\`. Set its \`mark\` in the config to \`${mark}\`.`,
      )
    }
  }
  for (const key of Object.keys(config)) {
    if (!marks.has(key)) {
      throw new Error(
        `The config names the series \`${key}\`, but no part inside the chart draws it. Add one, such as \`<Bar dataKey='${key}' />\`, or take it out of the config.`,
      )
    }
  }
}

/** Values that parts of the chart add while they show, such as the room a radar's names take. */
function useRegistry<T>() {
  const [values, setValues] = useState<readonly T[]>([])
  const add = useCallback((value: T) => {
    setValues((all) => [...all, value])
    return () =>
      setValues((all) => {
        const at = all.indexOf(value)
        return at === -1 ? all : [...all.slice(0, at), ...all.slice(at + 1)]
      })
  }, [])
  return { values, add }
}

/* The props every chart takes. */

/** The props every chart with categories takes on its root. */
interface CategoryChartProps extends Omit<
  ComponentProps<'figure'>,
  'children' | 'onSelect'
> {
  /** One row per category: the category under `index`, and a value under each series' key. */
  data: readonly ChartDatum[]
  /** The key of each row's category. */
  index: string
  config: ChartConfig
  /** What the chart shows, for screen readers: a short title, such as "Visitors by month". */
  label: string
  /** A longer account for screen readers, such as the trend the chart shows. */
  description?: string
  /** How values are written in the tooltip, the labels and the table, and the value axis by default. */
  format?: ChartFormat
  /**
   * The categories run in order, such as days or months, so the tooltip and
   * the screen reader give each value's change since the category before.
   */
  ordered?: boolean
  /** How a category is written; `String` by default. */
  categoryFormat?: (value: unknown) => string
  /** The locale numbers are written in. Give one, so the server and the browser agree. */
  locale?: Intl.LocalesArgument
  /** The values at the ends of the value axis; `'auto'` fits the data. */
  domain?: readonly [DomainEnd, DomainEnd]
  /** About how many ticks the value axis marks. */
  tickCount?: number
  /** The ticks to mark, in place of round ones. */
  tickValues?: readonly number[]
  /** Ticks between whole numbers, such as 0.5; off by default when every value is whole. */
  allowDecimals?: boolean
  /** Gives each series after the first a pattern over its colour, so series differ by more than colour. */
  patterns?: boolean
  /** The series hidden, for a legend you control. */
  hiddenSeries?: string[]
  defaultHiddenSeries?: string[]
  onHiddenSeriesChange?: (hidden: string[]) => void
  /** The series that stays lit while nothing else is, such as the row picked in a table beside the chart. */
  selectedSeries?: string | null
  /** The category under the pointer or the focus, by its place in `data`, for a chart you control. */
  activeIndex?: number | null
  defaultActiveIndex?: number | null
  onActiveIndexChange?: (index: number | null) => void
  /** The category picked, by its key; giving this, `defaultSelected` or `onSelectedChange` lets a press pick one. */
  selected?: string | null
  defaultSelected?: string | null
  onSelectedChange?: (key: string | null) => void
  /** Waiting for the data: a placeholder shows, and the marks grow out of it when the data arrives. */
  loading?: boolean
  /** The data couldn't load: `true` for the chart's own words, or what to say. */
  error?: ReactNode
  /** Shows a button that tries again, with `error`. */
  onRetry?: () => void
  /** What shows when `data` is empty. */
  empty?: ReactNode
  /** Every word the chart says or reads out, for a chart in another language. */
  messages?: Partial<ChartMessages>
  ref?: Ref<HTMLElement>
  children?: ReactNode
}

/** The props a chart's root takes that every chart reads, so the root passes the rest to its frame. */
const categoryChartKeys = [
  'data',
  'index',
  'config',
  'label',
  'description',
  'format',
  'ordered',
  'categoryFormat',
  'locale',
  'domain',
  'tickCount',
  'tickValues',
  'allowDecimals',
  'patterns',
  'hiddenSeries',
  'defaultHiddenSeries',
  'onHiddenSeriesChange',
  'selectedSeries',
  'activeIndex',
  'defaultActiveIndex',
  'onActiveIndexChange',
  'selected',
  'defaultSelected',
  'onSelectedChange',
  'loading',
  'error',
  'onRetry',
  'empty',
  'messages',
  'ref',
  'children',
  'className',
] as const satisfies readonly (keyof CategoryChartProps)[]

/** The props a root passes on to its `<figure>`: those that aren't every chart's, nor in `own`, the chart's own. */
function figureProps(
  props: object,
  own: readonly string[] = [],
): ComponentProps<'figure'> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(props)) {
    if (!(categoryChartKeys as readonly string[]).includes(key) && !own.includes(key))
      out[key] = value
  }
  return out as ComponentProps<'figure'>
}

/* Loading, the entrance, and what leaves. */

/** Where the entrance is: waiting to be seen, playing, or over. */
type EntrancePhase = 'waiting' | 'entering' | 'settled'

/** Whether a chart shows its placeholder, and whether its data failed to load. */
interface ChartLoad {
  placeholder: boolean
  failed: boolean
}

/**
 * Whether the chart shows its placeholder while it loads, and whether it
 * failed. A chart that mounts loading shows its placeholder from the first
 * paint. Later, the placeholder shows once loading has lasted, then long
 * enough to be seen; until then the marks there are stay.
 */
function useChartLoad({
  loading = false,
  error,
}: {
  loading?: boolean
  error?: ReactNode
}): ChartLoad {
  const [firstLoad, setFirstLoad] = useState(loading)
  if (firstLoad && !loading) setFirstLoad(false)
  const placeholder = useSpinner(loading) || firstLoad
  return { placeholder, failed: Boolean(error) && !loading }
}

/** How a chart's marks play their entrance. */
interface ChartLifeOptions {
  /** Whether the marks play an entrance the first time the chart comes into view. */
  entrance: boolean
  /**
   * How the marks start one after another in the entrance, such as bars in
   * a cascade: the CSS variable on the chart that holds the share of their
   * role's duration they start over, and its default. Null when they start
   * together.
   */
  cascade: { variable: string; fallback: number } | null
}

/**
 * What the chart shows (`status`), and where its entrance is: whether the
 * data arrived as the placeholder went, so the marks grow out of the
 * placeholder's (`fromPlaceholder`), the entrance's `phase`, and whether it
 * has played or wasn't asked for (`entered`). `counts` are the rows in the
 * data, the series shown and the rows drawn.
 */
function useChartLife(
  props: { data: unknown; loading?: boolean },
  root: Pick<ChartRootState, 'moves' | 'seen' | 'root'>,
  load: ChartLoad,
  counts: { rows: number; shown: number; drawn: number },
  options: ChartLifeOptions,
) {
  const { data, loading = false } = props
  const { placeholder, failed } = load
  const { moves } = root
  const status: ChartStatus = chartStatus({ placeholder, loading, failed, ...counts })
  // The data that arrived as the placeholder went: until it changes, its marks grow out of the
  // placeholder's.
  const [loaded, setLoaded] = useState({ placeholder, data: null as unknown })
  if (loaded.placeholder !== placeholder) {
    setLoaded({ placeholder, data: placeholder ? null : data })
  }
  const fromPlaceholder = !placeholder && loaded.data === data
  const [phase, setPhase] = useState<EntrancePhase>(
    options.entrance ? 'waiting' : 'settled',
  )
  if (phase === 'waiting' && (root.seen || fromPlaceholder) && status !== 'loading') {
    setPhase(fromPlaceholder ? 'settled' : 'entering')
  }
  // The entrance is over once its move has run, its cascade too.
  const entering = phase === 'entering'
  const figure = root.root
  const cascade = options.cascade?.variable
  const cascadeFallback = options.cascade?.fallback ?? 0
  useLayoutEffect(() => {
    if (!entering) return
    let live = true
    const element = figure.current
    const span = cascade && element ? cascadeSpan(element, cascade, cascadeFallback) : 0
    void moves.request(span, true).then(() => {
      if (live) setPhase('settled')
    })
    return () => {
      live = false
    }
  }, [entering, moves, figure, cascade, cascadeFallback])
  return { status, fromPlaceholder, phase, entered: phase !== 'waiting' }
}

/** The share of its role's duration a cascade's marks start over, from its variable on the chart. */
function cascadeSpan(element: Element, variable: string, fallback: number) {
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(variable))
  return Number.isFinite(value) ? Math.max(0, value) : fallback
}

/**
 * Every item to draw: `current`, those in the data, and `leaving`, those
 * just taken out, marked so, in one fixed order by key whatever the data's:
 * an element moved in the page starts again with no transition, so a sort
 * would jump instead of sliding.
 */
function withLeaving<Item extends object>(
  current: readonly Item[],
  leaving: readonly Item[],
  keyOf: (item: Item) => string,
): (Item & { leaving: boolean })[] {
  return [
    ...current.map((item) => ({ ...item, leaving: false })),
    ...leaving.map((item) => ({ ...item, leaving: true })),
  ].sort((a, b) => {
    const ka = keyOf(a)
    const kb = keyOf(b)
    return ka < kb ? -1 : ka > kb ? 1 : 0
  })
}

/**
 * The items to draw: those in the data, and those just taken out, kept
 * where they were until the move they left in has ended, fading out
 * (`withLeaving`).
 */
function useLeavingItems<Item extends object>(
  moves: ChartMoves,
  current: readonly Item[],
  keyOf: (item: Item) => string,
) {
  return withLeaving(current, useLeaving(moves, current, keyOf), keyOf)
}

/* Picking. */

/** A chart's picking, by key: what is picked, which keys a press picks, and the toggle. */
interface ChartPick {
  /** The key picked, or null. */
  picked: string | null
  /** Whether a press on `key` picks it. */
  picks: (key: string) => boolean
  /** Picks `key`, or lets it go if it was picked; nothing for a key that can't be picked. */
  toggle: (key: string) => void
}

/**
 * What picking is for a chart. It picks once `selected`, `defaultSelected` or
 * `onSelectedChange` is given. `keys` are the keys that can be picked: one
 * outside them, such as a bridge's total, is never picked, and a press on it
 * does nothing.
 */
function useChartPick(
  props: {
    selected?: string | null
    defaultSelected?: string | null
    onSelectedChange?: (key: string | null) => void
  },
  keys: readonly string[],
): ChartPick {
  const { selected, defaultSelected = null, onSelectedChange } = props
  const selectable =
    selected !== undefined ||
    props.defaultSelected !== undefined ||
    onSelectedChange !== undefined
  const [own, setOwn] = useControllable(selected, defaultSelected, onSelectedChange)
  const picks = (key: string) => selectable && keys.includes(key)
  // A key the data no longer has, or one that can't be picked, is picked by nothing.
  const picked = own !== null && keys.includes(own) ? own : null
  return {
    picked,
    picks,
    toggle: (key) => {
      if (picks(key)) setOwn(picked === key ? null : key)
    },
  }
}

/**
 * The root's picking, from a chart's: which targets a press picks, what is
 * picked, and the toggle. `kind` is what the chart picks, its stops (`x`,
 * which a datum's press picks too) or its nodes, and `holds` its reader's.
 */
function rootPick(
  pick: ChartPick,
  kind: 'x' | 'node',
  holds: (target: ChartTarget) => boolean,
): Pick<ChartRootValue, 'selectable' | 'picked' | 'togglePicked'> {
  const selectable = (target: ChartTarget) =>
    (target.kind === 'node') === (kind === 'node') &&
    holds(target) &&
    pick.picks(targetKey(target))
  return {
    selectable,
    picked:
      pick.picked === null
        ? null
        : kind === 'node'
          ? { kind: 'node', id: pick.picked }
          : { kind: 'x', key: pick.picked },
    togglePicked: (target) => {
      if (selectable(target)) pick.toggle(targetKey(target))
    },
  }
}

/* `activeIndex`: the item under the pointer or the focus, by its place. */

/** The props of a chart you control what is under the pointer or the focus of. */
interface ActiveIndexProps {
  activeIndex?: number | null
  defaultActiveIndex?: number | null
  onActiveIndexChange?: (index: number | null) => void
}

/** The index of `target` among `keys`, or null. */
function toldIndex(keys: readonly string[], target: ChartTarget | null): number | null {
  return target === null ? null : indexOfKey(keys, targetKey(target))
}

/** Tells `index` once: not again while it is the one `told` last told or saw. */
function tellIndex(
  told: { current: number | null },
  index: number | null,
  tell: ((index: number | null) => void) | undefined,
) {
  if (index === told.current) return
  told.current = index
  tell?.(index)
}

/** The item at `index` of `items`, or null for none. */
function itemAt(items: readonly ChartTarget[], index: number | null | undefined) {
  return index === null || index === undefined ? null : (items[index] ?? null)
}

/**
 * The root's focus for a chart whose API counts `items` (`reader.items`):
 * `activeIndex` as the item it counts, and each change told once as an
 * index. `toldRef` holds the index last told or seen, which `IndexActive`
 * reads too.
 */
function useIndexFocus(items: readonly ChartTarget[], props: ActiveIndexProps) {
  // The index last told to `onActiveIndexChange`, or seen, so each change is told once.
  const toldRef = useRef<number | null>(null)
  const keys = items.map(targetKey)
  const focusProps: ChartFocusProps = {
    focus: props.activeIndex === undefined ? undefined : itemAt(items, props.activeIndex),
    defaultFocus: itemAt(items, props.defaultActiveIndex),
    onFocusChange: (target) =>
      tellIndex(toldRef, toldIndex(keys, target), props.onActiveIndexChange),
  }
  return { focusProps, toldRef }
}

/**
 * What is under the pointer, kept apart from the rest of the chart, so a
 * hover re-renders only the parts that show it, never the data table or
 * each category's column.
 */
interface ChartActiveValue {
  /** The item under the pointer or the focus, by its place among the items. */
  active: number | null
  setActive: (index: number | null) => void
  /** The item that stays bright: the one under the pointer, or else the one picked. */
  spotlit: number | null
}

const ChartActiveContext = createContext<ChartActiveValue | null>(null)

function useChartActive() {
  const value = use(ChartActiveContext)
  if (!value) throw new Error('Chart parts go inside a chart, such as a `BarChart`.')
  return value
}

/**
 * The focus as the parts of a chart that counts `items` read it: the item it
 * is on, by its place. Told when new data moves the item it is on, for a
 * chart that keeps its own. Each frame renders it inside the root's focus.
 */
function IndexActive({
  items,
  active: props,
  toldRef,
  children,
}: {
  items: readonly ChartTarget[]
  active: ActiveIndexProps
  toldRef: RefObject<number | null>
  children: ReactNode
}) {
  const { focus, setFocus, spotlit } = useChartFocus()
  const grouped = useChartGroup() !== null
  const keys = items.map(targetKey)
  const active = toldIndex(keys, focus)
  const lit = toldIndex(keys, spotlit)
  const { activeIndex, onActiveIndexChange } = props
  useLayoutEffect(() => {
    if (active === toldRef.current) return
    // Moves the focus made are told as they happen, so this is new data moving its key.
    toldRef.current = active
    if (activeIndex === undefined && !grouped && active !== null)
      onActiveIndexChange?.(active)
  })
  // One function for the chart's life, so parts that take it, such as the
  // Bar list's rows, redraw only when what they show changes, without the
  // React Compiler.
  const latest = useRef(items)
  useLayoutEffect(() => {
    latest.current = items
  })
  const setActive = useCallback(
    (index: number | null) => setFocus(itemAt(latest.current, index)),
    [setFocus],
  )
  const value = useMemo(
    () => ({ active, setActive, spotlit: lit }),
    [active, setActive, lit],
  )
  return <ChartActiveContext value={value}>{children}</ChartActiveContext>
}

/* Words: what a chart whose every stop holds a value per series says. */

/**
 * A series' value near a stop, as words: one value, or for a series made of
 * parts, the text of each part its row has, by the part's key.
 */
type SeriesNear =
  | { text: string; at: string | null }
  | { parts: Readonly<Record<string, string>>; at: string | null }

/** A total a stop's tooltip adds under its series' values: its name, and its text at a stop, null where it has none. */
interface StopTotal {
  name: string
  text: (item: ChartItem) => string | null
}

/** What a chart's tooltip says of its totals. */
interface TooltipTotals {
  /** Whether it adds the sum of the shown series; undefined follows the chart. */
  total: boolean | undefined
  /** The totals it is given beside the sum, in order. */
  totals: readonly StopTotal[]
}

/** What a chart whose every stop holds a value per series reads its words from. */
interface SeriesWordsInput {
  /** The stops still in the data, in order. */
  stops: readonly ChartItem[]
  /** The stops the data table holds: those in view on a chart that shows a range. */
  tabled: readonly ChartItem[]
  seriesText: (item: ChartItem, series: string) => string
  /**
   * A series' value at `item` for the tooltip and what is read out: its row
   * there, with `at` null, or a row of its own near it, with `at` that row's
   * own time as the axis writes a stop; null leaves the series out there.
   * The data table writes only a row exactly at the stop.
   */
  seriesNear: (item: ChartItem, series: string) => SeriesNear | null
  /** The parts of a series made of several values at a stop, in order, each with its name; none for any other series. */
  partNames: (series: string) => readonly { key: string; name: string }[]
  /** How much a series' value changed since `before`, as a share of it, or null. */
  seriesChange: (item: ChartItem, before: ChartItem, series: string) => number | null
  /** How a stop is named. */
  stopText: (item: ChartItem) => string
  /** The stops run in order, such as days, so a change since the one before means something. */
  ordered: boolean
  /** The sum of the shown series, or null where fewer than two of them add up. */
  sum: StopTotal | null
  /** Whether the tooltip shows the sum when `<ChartTooltip>` doesn't say. */
  sumByDefault: boolean
  /** What the chart's tooltip says of its totals (`tooltipTotals`). */
  tooltip: TooltipTotals
  /** Whether the value of `series` on `item` is projected. */
  forecast: (series: string, item: ChartItem) => boolean
  /** The key of the stop picked, or null. */
  picked: string | null
  /** The series the keys brought forward, read out alone so Up and Down are heard, or null. */
  alone: string | null
  /**
   * A chart's own words in place of the series' values, with their table
   * column, or null. A stop with no row of the chart's own, where only a
   * series' own rows are, reads its series' values and leaves the column
   * empty.
   */
  own: { name: string; text: (item: ChartItem) => string } | null
}

/** A value axis's ticks' format from the chart's own: shortened to 1.5K, never rounded to 2K, so a whole-number format's ticks still differ, with every digit `ticks` need after the point, so 0.02 and 0.05 do too. */
function shortFormat(
  format: ChartFormat | undefined,
  ticks: readonly number[] = [],
): ChartFormat {
  if (typeof format === 'function') return format
  // Compact notation shortens only from a thousand, so below it a tick keeps every digit it has.
  const needed = Math.max(
    0,
    ...ticks.filter((tick) => Math.abs(tick) < 1_000).map(fractionDigits),
  )
  return {
    ...format,
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.max(1, format?.maximumFractionDigits ?? 1, needed),
    notation: 'compact',
  }
}

/** How many digits `value` has after the point, read past floating-point noise. */
function fractionDigits(value: number) {
  const exact = Number(value.toPrecision(12))
  let digits = 0
  while (digits < 15 && Math.round(exact * 10 ** digits) / 10 ** digits !== exact)
    digits += 1
  return digits
}

/** The mark for a missing value, a short dashed line where the value would start, which a width sets. */
const missingMarkClassName =
  'border-muted-foreground/60 border-t-2 border-dashed forced-colors:border-[GrayText]'

/** Anything under a series' key as `write` writes a number: a number, a `[from, to]` range, or `noValue` for none. */
function writeDatum(value: unknown, write: (value: number) => string, noValue: string) {
  const range = rangeOf(value)
  if (range) return `${write(range[0])} – ${write(range[1])}`
  const number = numberOf(value)
  return number === null ? noValue : write(number)
}

/** What a reader says of its stops: to a screen reader, in the tooltip, and as the data table. */
interface ChartWords {
  describe: (item: ChartItem) => string
  tooltip: (item: ChartItem) => ReactNode
  table: ChartTable
}

/** The parts of a series its row has at a stop, in order, each with its name and text. */
function partsShown(
  names: readonly { key: string; name: string }[],
  parts: Readonly<Record<string, string>>,
) {
  return names.flatMap((part) =>
    Object.hasOwn(parts, part.key) ? [{ ...part, text: parts[part.key]! }] : [],
  )
}

/** A stop's name as every chart reads it out: with ", selected" when it is picked. */
function pickedName(name: string, picked: boolean, messages: ChartMessages): string {
  return picked ? `${name}, ${messages.selected}` : name
}

/** A series' name as the chart writes it in words: its label when that is text, else its key. */
function seriesName(config: ChartConfig, key: string) {
  const label = config[key]?.label
  return typeof label === 'string' ? label : key
}

/**
 * The words of a chart whose every stop holds a value per series: each
 * stop's name, then each shown series' value near it, with the time of a
 * row of its own beside the stop, its change since the stop before when
 * they run in order and whether it is projected, then the totals its
 * tooltip shows; or the series brought forward alone; or the chart's own
 * words.
 */
function seriesWords(
  root: Pick<ChartRootState, 'series' | 'hidden' | 'config' | 'messages' | 'locale'>,
  input: SeriesWordsInput,
): ChartWords {
  const { series, hidden, config, messages, locale } = root
  const { stops, own } = input
  const shown = series.filter((key) => !hidden.includes(key))
  const alone = input.alone !== null && shown.includes(input.alone) ? input.alone : null
  const totals = shownTotals(input)
  const projected = (key: string, item: ChartItem) =>
    input.forecast(key, item) ? `, ${messages.forecast}` : ''
  return {
    describe: (item) => {
      const name = pickedName(input.stopText(item), input.picked === item.key, messages)
      if (own && item.datum !== null) return `${name}: ${own.text(item)}`
      const at = stops.findIndex((stop) => stop.key === item.key)
      const before = input.ordered && at > 0 ? stops[at - 1] : undefined
      const keys = alone === null ? shown : [alone]
      let withParts = false
      const values = keys.flatMap((key) => {
        const near = input.seriesNear(item, key)
        if (!near) return []
        const change = before ? input.seriesChange(item, before, key) : null
        const said =
          change === null
            ? ''
            : `, ${messages.change(change, percent(locale).format(Math.abs(change)))}`
        const when = near.at === null ? '' : ` (${near.at})`
        if ('text' in near)
          return [
            `${seriesName(config, key)}${when} ${near.text}${projected(key, item)}${said}`,
          ]
        // A series made of parts reads as its name, a colon, then its parts, as a list would.
        withParts = true
        const parts = partsShown(input.partNames(key), near.parts)
          .map((part) => `${part.name} ${part.text}`)
          .join(', ')
        return [
          `${seriesName(config, key)}${when}: ${parts}${projected(key, item)}${said}`,
        ]
      })
      if (alone === null) {
        for (const total of totals) {
          const text = total.text(item)
          if (text !== null) values.push(`${total.name} ${text}`)
        }
      }
      // Series apart from one another with semicolons once a series' parts use the commas.
      return values.length === 0
        ? name
        : `${name}: ${values.join(withParts ? '; ' : ', ')}`
    },
    tooltip: (item) => <ChartTooltipContent index={item.index} />,
    table: {
      header: messages.category,
      // A series made of parts takes a column for each, named with the series beside others.
      columns: own
        ? [own.name]
        : [
            ...shown.flatMap((key) => {
              const parts = input.partNames(key)
              if (parts.length === 0) return [seriesName(config, key)]
              return parts.map((part) =>
                shown.length === 1
                  ? part.name
                  : `${seriesName(config, key)} ${part.name}`,
              )
            }),
            ...totals.map((total) => total.name),
          ],
      rows: input.tabled.map((stop) => ({
        key: stop.key,
        name: input.stopText(stop),
        // Only a row exactly at the stop: the table never shows a value from beside it.
        cells: own
          ? [stop.datum === null ? '' : own.text(stop)]
          : [
              ...shown.flatMap((key) => {
                const near = input.seriesNear(stop, key)
                const exact = near?.at === null ? near : null
                const parts = input.partNames(key)
                if (parts.length === 0) {
                  return [
                    exact ? `${input.seriesText(stop, key)}${projected(key, stop)}` : '',
                  ]
                }
                return parts.map((part) =>
                  exact && 'parts' in exact && Object.hasOwn(exact.parts, part.key)
                    ? `${exact.parts[part.key]}${projected(key, stop)}`
                    : '',
                )
              }),
              ...totals.map((total) => total.text(stop) ?? ''),
            ],
      })),
      footer: [],
    },
  }
}

/**
 * The totals a chart's tooltip shows, which the data table and what is read
 * out give too: the sum of its shown series when it is on (the tooltip's
 * `total`, else the chart's default), then those the tooltip is given.
 */
function shownTotals({
  sum,
  sumByDefault,
  tooltip,
}: Pick<SeriesWordsInput, 'sum' | 'sumByDefault' | 'tooltip'>): readonly StopTotal[] {
  return sum && (tooltip.total ?? sumByDefault)
    ? [sum, ...tooltip.totals]
    : tooltip.totals
}

const NO_TOTALS: TooltipTotals = { total: undefined, totals: [] }

/** What the tooltip among `children` says of its totals, with a static `declareTotals` of its props, read as the chart renders. */
function tooltipTotals(children: ReactNode): TooltipTotals {
  for (const { type, props } of partsIn(children)) {
    const { declareTotals } = type as {
      declareTotals?: (props: unknown) => TooltipTotals
    }
    if (typeof declareTotals === 'function') return declareTotals(props)
  }
  return NO_TOTALS
}

/**
 * Throws when a tooltip that says something of its totals wasn't read by
 * its chart, because it sits inside a component of yours: it would show a
 * total the data table and what is read out leave out.
 */
function useTotalsRead(name: string, said: TooltipTotals) {
  const words = use(SeriesWordsContext)
  const signature = ({ total, totals }: TooltipTotals) =>
    JSON.stringify([total ?? null, ...totals.map((each) => each.name)])
  if (words && signature(said) !== signature(words.tooltip)) throw unreadPart(name)
}

/** The words of the chart a part sits in, for `ChartTooltipContent`; each frame that uses `seriesWords` provides them. */
const SeriesWordsContext = createContext<SeriesWordsInput | null>(null)

/** The notes a chart's parts say at a stop, by its key, such as the events on its date; none on a chart with no dates. */
const StopNotesContext = createContext<(stop: string) => readonly StopNote[]>(() => [])

/**
 * The values of the stop at `index`: its name, then a row for each shown
 * series, with its change since the stop before when the stops run in
 * order, then the totals the tooltip shows (`shownTotals`); last the
 * `note`, a quiet line in line with the series' names, such as the day a
 * value is set against.
 */
function ChartTooltipContent({
  index,
  hideLabel = false,
  note,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  index: number
  hideLabel?: boolean
  note?: ReactNode
}) {
  const words = use(SeriesWordsContext)
  const { id } = useChartRootValue()
  if (!words) {
    throw new Error(
      '`ChartTooltipContent` goes inside a chart with series, such as a `BarChart`.',
    )
  }
  const at = words.stops.findIndex((stop) => stop.index === index)
  const item = words.stops[at]
  if (!item) return null
  const before = words.ordered && at > 0 ? words.stops[at - 1] : undefined
  const totals = shownTotals(words)
  return (
    // The tooltip sits outside the chart, so it carries the chart's id for its colours.
    <div data-chart={id} className={cn(tooltipStackClassName, className)} {...props}>
      {!hideLabel && <TooltipTitle>{words.stopText(item)}</TooltipTitle>}
      <TooltipStopContext value={{ words, item, before, totals }}>
        {children === undefined ? <ChartTooltipSeries /> : children}
      </TooltipStopContext>
      {note ? (
        // In line with the series' names, past their swatches, or with the stop's name when there are no rows.
        <div className='text-background/75 forced-colors:text-[CanvasText] [[data-tooltip-row]~&]:ps-4'>
          {note}
        </div>
      ) : null}
    </div>
  )
}

/** The stop a tooltip shows, which its series' rows read. */
interface TooltipStop {
  words: SeriesWordsInput
  item: ChartItem
  before: ChartItem | undefined
  totals: readonly StopTotal[]
}

const TooltipStopContext = createContext<TooltipStop | null>(null)

// A series' row and a row of a value that isn't one look alike, so they can't drift.
const tooltipRowClassName = 'group/row flex items-center gap-2'
const tooltipRowLabelClassName = cn(tooltipQuietClassName, 'min-w-0 flex-1 truncate')
const tooltipRowValueClassName = 'font-medium tabular-nums'

/**
 * The stop's series rows and its totals: what `ChartTooltipContent` shows
 * when it is given no rows, and what it shows beside rows of its own.
 */
function ChartTooltipSeries() {
  const stop = use(TooltipStopContext)
  const { series, hidden, config, locale, patternOf, messages, emphasis, markerOf } =
    useChartRootValue()
  if (!stop) throw new Error('`ChartTooltipSeries` goes inside a `ChartTooltipContent`.')
  const { words, item, before, totals } = stop
  const shown = series.filter((key) => !hidden.includes(key))
  return (
    <>
      {shown.map((key) => {
        const near = words.seriesNear(item, key)
        if (!near) return null
        const marker = markerOf(key)
        const row = (
          // The series brought forward reads in full colour; the rest stay as they are, legible.
          <div
            key={key}
            data-lit={emphasis === key ? '' : undefined}
            data-tooltip-row=''
            className={tooltipRowClassName}
          >
            {/* A series drawn in a shape of its own, such as a line or points, keys it by that shape, as the legend does. */}
            {marker ? (
              <SeriesKey
                series={key}
                slot={series.indexOf(key)}
                pattern={patternOf(key)}
                marker={marker}
              />
            ) : (
              <Swatch
                color={seriesColor(key)}
                pattern={patternOf(key)}
                slot={series.indexOf(key)}
              />
            )}
            <span className={tooltipRowLabelClassName}>
              {config[key]?.label ?? key}
              {near.at !== null && ` (${near.at})`}
              {words.forecast(key, item) && ` (${messages.forecast})`}
            </span>
            {before && (
              <ChangeText
                change={words.seriesChange(item, before, key)}
                locale={locale}
                className={tooltipQuietClassName}
              />
            )}
            {/* A value with a unit reads in its own order whatever the page's direction. */}
            {'text' in near && (
              <span dir='auto' className={tooltipRowValueClassName}>
                {near.text}
              </span>
            )}
          </div>
        )
        if ('text' in near) return row
        // A series made of parts names itself, then gives each part it has a row, under its name.
        return (
          <Fragment key={key}>
            {row}
            {partsShown(words.partNames(key), near.parts).map((part) => (
              <ChartTooltipRow
                key={part.key}
                label={part.name}
                value={part.text}
                data-lit={emphasis === key ? '' : undefined}
              />
            ))}
          </Fragment>
        )
      })}
      {totals.map((total) => {
        const text = total.text(item)
        if (text === null) return null
        if (total !== words.sum)
          return <ChartTooltipRow key={total.name} label={total.name} value={text} />
        return (
          <div
            key='sum'
            className='border-background/20 mt-0.5 flex items-center gap-2 border-t pt-1 forced-colors:border-[CanvasText]'
          >
            <span className='text-background/75 flex-1 forced-colors:text-[CanvasText]'>
              {total.name}
            </span>
            <span dir='auto' className='font-medium tabular-nums'>
              {text}
            </span>
          </div>
        )
      })}
    </>
  )
}

/** A row of a value that isn't a series, in the series' rows' look. */
function ChartTooltipRow({
  label,
  value,
  color,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children' | 'color'> & {
  label: ReactNode
  /** Written by the caller, through `numberFormatter`. */
  value: ReactNode
  /** The swatch's CSS colour. With none, the row keeps the swatch's room, so its label lines up. */
  color?: string
}) {
  return (
    <div data-tooltip-row='' className={cn(tooltipRowClassName, className)} {...props}>
      {color === undefined ? (
        <span aria-hidden className='size-2 shrink-0' />
      ) : (
        <Swatch color={color} />
      )}
      <span className={tooltipRowLabelClassName}>{label}</span>
      <span dir='auto' className={tooltipRowValueClassName}>
        {value}
      </span>
    </div>
  )
}

/* The axes: what the axes, the grid and reference parts read. */

/** The names along one axis, and which one a target is under. */
interface AxisNames {
  /** Drawn, the leaving ones too. */
  all: readonly ChartAxisName[]
  /** Still in the data. */
  current: readonly ChartAxisName[]
  /** The name `target` is under, by its place in `current`, or null. */
  nameOf: (target: ChartTarget) => number | null
  /** How the axis writes a name, unless the part is given a `categoryFormat`. */
  format: (value: unknown) => string
  /** Whether a name at either end is kept inside the axis. A grid's rows are each a name's height or more, so they centre freely. */
  keepInside: boolean
  /** The names whose stops have a value standing over them, on an axis `length` px long, which it shows when it has no room for them all; null with none. */
  standing: (length: number) => AxisStride | null
}

/** What a chart's axes, grid and reference parts read, which each family with axes provides. */
interface ChartAxesValue {
  /** The chart's scales, or null on a chart whose axes only name things, such as the Heatmap. */
  frame: ChartFrame | null
  orientation: ChartOrientation
  inset: number
  /** The names along each axis: categories, a grid's columns or rows, or a time axis's stops (for its lit pill). Null on an axis of values or numbers. */
  names: { x: AxisNames | null; y: AxisNames | null }
  /** Every value read against `axis`, for a reference at a summary such as the mean. Empty with no frame. */
  summaryValues: (axis: string) => readonly unknown[]
  /** The chart's own value axis is shares of 100% (stack `expand`), so it is written in percent. */
  percent: boolean
}

const ChartAxesContext = createContext<ChartAxesValue | null>(null)

function useChartAxes() {
  const value = use(ChartAxesContext)
  if (!value) throw new Error('Chart parts go inside a chart, such as a `BarChart`.')
  return value
}

/* Shares of a whole, such as the Donut's and the Waffle's. */

/** A share's value: a number above zero, or zero for one that is missing or below it. */
function shareValue(datum: ChartDatum, dataKey: string) {
  return Math.max(0, numberOf(datum[dataKey]) ?? 0)
}

/** A share's colour: its own, or the next of the chart's colours for one the config leaves out. */
function shareColor(chart: Pick<ChartRootState, 'series'>, item: ChartItem) {
  const slot = chart.series.indexOf(item.key)
  return `var(${seriesVariable(item.key)}, ${chartColor(slot === -1 ? item.index : slot)})`
}

/** A row of a share's tooltip: one of its values, and its share. */
interface ShareTooltipRow {
  /** The value's name, when there are several, such as a ring's. */
  label: string | null
  /** The value the share is of, or null for a row that is a share alone, such as a share of the whole. */
  value: string | null
  /** Its part of the whole, or null for a value that isn't one, such as a second value beside it. */
  share: string | null
}

/**
 * The tooltip for a share: its swatch and its name, its share and its
 * value, or under its name, each of its values'. `swatch` stands in for the
 * share's own, for a share drawn otherwise, such as a waffle's remaining
 * cells.
 */
function ShareTooltipContent({
  chart,
  category,
  name,
  rows,
  swatch: own,
}: {
  chart: Pick<ChartRootState, 'id' | 'series' | 'patternOf'>
  category: ChartItem
  name: string
  rows: readonly ShareTooltipRow[]
  swatch?: ReactNode
}) {
  const slot = chart.series.indexOf(category.key)
  const swatch = own ?? (
    <Swatch
      color={seriesColor(category.key)}
      pattern={slot === -1 ? 'solid' : chart.patternOf(category.key)}
      slot={slot === -1 ? category.index : slot}
    />
  )
  const figures = (row: ShareTooltipRow) => (
    <>
      {/* A value with a unit reads in its own order whatever the page's direction. */}
      {row.share !== null && (
        <span
          dir='auto'
          className='text-background/75 tabular-nums forced-colors:text-[CanvasText]'
        >
          {row.share}
        </span>
      )}
      {row.value !== null && (
        <span dir='auto' className='font-medium tabular-nums'>
          {row.value}
        </span>
      )}
    </>
  )
  const single = rows.length === 1 ? rows[0] : undefined
  return (
    // The tooltip sits outside the chart, so it carries the chart's id for its colours.
    <div data-chart={chart.id} className='flex min-w-36 flex-col gap-1'>
      <div className='flex items-center gap-2'>
        {swatch}
        <span
          className={cn(
            'min-w-0 flex-1 break-words',
            single ? 'text-background/75 forced-colors:text-[CanvasText]' : 'font-medium',
          )}
        >
          {name}
        </span>
        {single && figures(single)}
      </div>
      {!single &&
        rows.map((row) => (
          <div key={row.label} className='flex items-center gap-2 ps-4'>
            <span className='text-background/75 min-w-0 flex-1 break-words forced-colors:text-[CanvasText]'>
              {row.label}
            </span>
            {figures(row)}
          </div>
        ))}
    </div>
  )
}

/** The rows whose series isn't hidden, for a chart whose rows each belong to one. */
function rowsShown(
  rows: readonly ChartDatum[],
  seriesOf: (row: ChartDatum) => string,
  hidden: readonly string[],
) {
  return rows.filter((row) => !hidden.includes(seriesOf(row)))
}

/** The reader of a chart with nothing to browse or hold, such as a meter that reads itself. */
const stillReader: ChartReader = {
  holds: () => false,
  lights: () => null,
  item: () => null,
  items: [],
  browse: null,
}

/**
 * A chart with nothing to browse, such as a meter that a screen reader and an
 * agent read as it is: its load, its life and a root that holds nothing.
 * `messages` carries the item's own words beside the chart's: those `words`
 * names come back over its defaults, and the rest go to the chart, over
 * `chartMessages`. `rows` counts what the data draws once it has loaded.
 */
function useStillChart<Words extends object>(
  props: Omit<ChartRootProps, 'config' | 'messages'> & {
    loading?: boolean
    messages?: Partial<Words & ChartMessages>
  },
  {
    data,
    rows,
    words: defaults,
    chartMessages,
  }: {
    data: unknown
    rows: number
    words: Words
    chartMessages?: Partial<ChartMessages>
  },
) {
  const words = { ...defaults }
  const messages: Partial<ChartMessages> = { ...chartMessages }
  for (const [key, message] of Object.entries(props.messages ?? {})) {
    if (message === undefined) continue
    Object.assign(key in defaults ? words : messages, { [key]: message })
  }
  const state = useChartRoot(
    { ...props, config: {}, messages },
    { entrance: false, heightFromData: true },
  )
  const load = useChartLoad(props)
  const drawn = load.placeholder || load.failed ? 0 : rows
  const { status, fromPlaceholder } = useChartLife(
    { data, loading: props.loading },
    state,
    load,
    { rows: drawn, shown: 1, drawn },
    { entrance: false, cascade: null },
  )
  const pick = useChartPick({}, [])
  const root: ChartRootValue = {
    ...state,
    status,
    reader: stillReader,
    markerOf: () => null,
    ...rootPick(pick, 'node', stillReader.holds),
  }
  const { focusProps } = useIndexFocus(stillReader.items, {})
  return { root, focusProps, load, status, fromPlaceholder, words }
}

/** A still chart's plot, in the frame's plot area, which the root focuses when a retry brings it back. */
function StillPlot({ className, children }: { className?: string; children: ReactNode }) {
  const { plot } = useChartRootValue()
  const ref = useMemo(() => mergeRefs<HTMLElement>(plot), [plot])
  return (
    <div
      ref={ref}
      tabIndex={-1}
      data-chart-plot=''
      className={cn('min-w-0 [grid-area:plot] focus-visible:outline-hidden', className)}
    >
      {children}
    </div>
  )
}

/** A tick's text centred on it, but the ends' kept inside the track. */
function tickAlignClassName(value: number, domain: Span, direction: ReadingDirection) {
  const atLeft = direction === 'rtl' ? value === domain[1] : value === domain[0]
  const atRight = direction === 'rtl' ? value === domain[0] : value === domain[1]
  if (atLeft) return ''
  if (atRight) return '-translate-x-full'
  return '-translate-x-1/2'
}

export {
  acrossClassName,
  type AcrossUnit,
  type ActiveIndexProps,
  type AxisNames,
  axisLayerClassName,
  axisSlide,
  cascadeSpan,
  type CategoryChartProps,
  categoryChartKeys,
  type ChartActiveValue,
  type ChartAxesValue,
  ChartAxesContext,
  type ChartAxis,
  type ChartAxisName,
  type ChartForecast,
  type ChartFrame,
  type ChartLifeOptions,
  type ChartLoad,
  type ChartParts,
  type ChartPick,
  ChartPartsContext,
  chartParts,
  ChartTooltipContent,
  ChartTooltipRow,
  ChartTooltipSeries,
  StopNotesContext,
  tooltipRowClassName,
  tooltipRowLabelClassName,
  tooltipRowValueClassName,
  type ChartWords,
  checkSeries,
  writeDatum,
  type DeclaringPart,
  type EntrancePhase,
  figureProps,
  type FrameAxis,
  IndexActive,
  isForecast,
  localeTag,
  missingMarkClassName,
  numberAxis,
  partsIn,
  pickedName,
  plotFraction,
  plotOffset,
  plotPlace,
  rootPick,
  rowsShown,
  seriesName,
  seriesWords,
  type SeriesNear,
  type SeriesWordsInput,
  SeriesWordsContext,
  shareColor,
  StillPlot,
  stillReader,
  ShareTooltipContent,
  type ShareTooltipRow,
  shareValue,
  shortFormat,
  slideLine,
  slideTo,
  stickTo,
  TICK_SPACING,
  tickAlignClassName,
  TickSteps,
  tickMove,
  timeAxis,
  tellIndex,
  toldIndex,
  shownTotals,
  type StopTotal,
  type TooltipTotals,
  tooltipTotals,
  useTotalsRead,
  useChartActive,
  useChartAxes,
  useChartLife,
  useChartLoad,
  useChartPick,
  useDeclared,
  useIndexFocus,
  useLeavingItems,
  usePreviousScales,
  useRegistry,
  useStillChart,
  useTicks,
  withLeaving,
}
