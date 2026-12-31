'use client'

import { announce } from '@/lib/announce'
import {
  type ActiveIndexProps,
  type CategoryChartProps,
  ChartAxesContext,
  type ChartAxesValue,
  type ChartForecast,
  type ChartFrame,
  type ChartParts,
  chartParts,
  ChartPartsContext,
  type ChartPick,
  type ChartWords,
  checkSeries,
  type EntrancePhase,
  IndexActive,
  isForecast,
  localeTag,
  rootPick,
  rowsShown,
  seriesName,
  type SeriesNear,
  SeriesWordsContext,
  type SeriesWordsInput,
  StopNotesContext,
  useChartActive,
  useChartLife,
  useChartLoad,
  useChartPick,
  useIndexFocus,
  useLeavingItems,
  usePreviousScales,
  writeDatum,
  type TooltipTotals,
  tooltipTotals,
} from '@/lib/chart-base'
import {
  type CartesianBrowse,
  type CartesianPoint,
  cartesianReader,
  type CartesianStop,
  liveReader,
  stopAnchor,
} from '@/lib/chart-cartesian-reader'
import {
  type CartesianModel,
  type CartesianX,
  cartesianModel,
  type ChartReference,
  type MarkKind,
  nearestRow,
  timeKey,
  VALUE_AXIS,
  type ValueAxisOptions,
} from '@/lib/chart-frame'
import { usualGap } from '@/lib/chart-live'
import { type ChartLive, useLiveClock } from '@/lib/chart-live-clock'
import {
  addsUp,
  changeSince,
  type ChartDatum,
  type ChartMark,
  type ChartOrientation,
  type ChartStack,
  hasSeries,
  numberOf,
  sumOf,
  partValues,
  seriesValue,
} from '@/lib/chart-math'
import {
  type ChartNote,
  type NoteAxis,
  notesAt,
  type PlacedNote,
  placeNotes,
  type StopNote,
} from '@/lib/chart-notes'
import {
  bandInView,
  isWhole,
  rangeRows,
  type RangeStop,
  rowEdges,
  viewOf,
  wholeView,
} from '@/lib/chart-range'
import {
  type ChartRangeProps,
  useChartRange,
  useRangeValue,
} from '@/lib/chart-range-layer'
import {
  ChartEmptyNote,
  ChartFrame as RootFrame,
  type ChartFormat,
  type ChartItem,
  type ChartAnchor,
  type ChartRootState,
  type ChartRootValue,
  formatterOf,
  plotNoteClassName,
  useChartRoot,
  useChartRootValue,
} from '@/lib/chart-root'
import { type BandGaps, isNumberScale, onLogScale } from '@/lib/chart-scale'
import type { ChartStatus, ChartTable } from '@/lib/chart-state'
import { useLocale, useTimeZone } from '@/lib/clock'
import {
  dateGranularity,
  onOneDay,
  readTime,
  timeLabel,
  timeRangeLabel,
  type TimeUnit,
  timeUnitOf,
  unitLength,
  weekStart,
} from '@/lib/dates'
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

/*
 * The cartesian family: the charts whose marks stand between an x axis and
 * one or more value axes, such as bars, lines, areas and points. It keeps
 * the stops along x and the ones leaving, the frame the cartesian model
 * fits to the rows (`chart-frame`), what the parts inside a chart declare,
 * and how values are written, and hands the root the cartesian reader
 * (`chart-cartesian-reader`). Its parts read it with `useCartesian()`. On
 * an x of times, a series' part may bring rows of its own (`data`): the
 * stops are every dataset's times joined, and a series reads only its own.
 */

/* What the parts written inside a chart declare. */

/**
 * What a part written inside a chart tells it before anything draws, so the
 * chart fits its range, reads its forecasts and keeps its room as it renders,
 * on the server as in the browser: the series it draws and as what, the
 * values its axis must reach, and the px it draws past the far end of the
 * value axis. A part says it with a static `declare` of its props.
 */
interface ChartPartDeclaration {
  /**
   * The series it draws, and as what: most parts draw one, and a mark that
   * shows where its series is heading draws that too. A series made of
   * several values at each stop, such as a price's open, high, low and
   * close, names their keys in `parts`, in the order its mark reads them;
   * each part's label is in the chart's `config` under its key.
   */
  series?: readonly { key: string; mark: ChartMark; parts?: readonly string[] }[]
  /** Its series' own rows, on an x of times, read in place of the chart's: each with the chart's `index` and its series' keys. */
  rows?: readonly ChartDatum[]
  forecast?: ChartForecast
  /** Values the axes must reach: `'x'`, or a value axis's id. */
  references?: readonly ChartReference[]
  /** The px it draws past the far end of the value axis, worked out from what the chart shows. */
  room?: (chart: ChartRoomState) => number
  /** What it says of the chart's dates, such as a launch, which the tooltip, the data table and what is read out give at the stop each belongs to. */
  notes?: readonly ChartNote[]
}

/** What a part's room is worked out from: the chart before its scales are made, and the rows it draws. */
type ChartRoomState = Pick<
  ChartRootState,
  'series' | 'config' | 'hidden' | 'locale' | 'format' | 'textWidth'
> & {
  stack: ChartStack
  orientation: ChartOrientation
  rows: readonly ChartDatum[]
  /** The kinds of mark the chart draws, as its options give them. */
  kinds: CartesianChartOptions['kinds']
}

/**
 * What tells a declaration apart, but for its room, which is a function,
 * and its rows, which change as data arrives; empty for one that says
 * nothing.
 */
function cartesianSignature(declaration: ChartPartDeclaration) {
  const { series, forecast, references, room, notes } = declaration
  if (!series?.length && !forecast && !references?.length && !room && !notes?.length)
    return ''
  return JSON.stringify([
    series ?? null,
    forecast ?? null,
    references ?? null,
    room ? 'room' : null,
    notes?.map(({ key, at, end, text }) => [key, at, end, text]) ?? null,
  ])
}

/** What the parts of a chart declared, read by what each says. */
interface CartesianParts extends ChartParts<ChartPartDeclaration> {
  /** The series the parts draw, and as what. */
  marks: ReadonlyMap<string, ChartMark>
  /** The rows of each series that brings its own, by its key. */
  own: ReadonlyMap<string, readonly ChartDatum[]>
  /** The keys of the parts of each series made of several values at a stop, by its key. */
  seriesParts: Readonly<Record<string, readonly string[]>>
  forecasts: readonly ChartForecast[]
  references: readonly ChartReference[]
  /** The room each part keeps, with the series whose rows it is worked out from, or null for the chart's. */
  rooms: readonly { room: (chart: ChartRoomState) => number; series: string | null }[]
  notes: readonly ChartNote[]
  /** What the chart's tooltip says of its totals. */
  tooltip: TooltipTotals
}

/** What `declarations` say, gathered by kind. */
function cartesianParts(
  declarations: readonly ChartPartDeclaration[],
): Omit<CartesianParts, keyof ChartParts<ChartPartDeclaration> | 'tooltip'> {
  const marks = new Map<string, ChartMark>()
  const own = new Map<string, readonly ChartDatum[]>()
  const seriesParts: Record<string, readonly string[]> = {}
  for (const { series = [], rows } of declarations) {
    for (const { key, mark, parts } of series) {
      marks.set(key, mark)
      if (rows) own.set(key, rows)
      if (parts) seriesParts[key] = parts
    }
  }
  return {
    marks,
    own,
    seriesParts,
    forecasts: declarations.flatMap((part) => (part.forecast ? [part.forecast] : [])),
    references: declarations.flatMap((part) => part.references ?? []),
    rooms: declarations.flatMap((part) =>
      part.room
        ? [
            {
              room: part.room,
              series: part.rows ? (part.series?.[0]?.key ?? null) : null,
            },
          ]
        : [],
    ),
    notes: declarations.flatMap((part) => part.notes ?? []),
  }
}

/** What `children` declare, read as the chart renders. */
function useCartesianParts(children: ReactNode): CartesianParts {
  const declared = chartParts(children, cartesianSignature)
  return {
    ...declared,
    ...cartesianParts(declared.declarations),
    tooltip: tooltipTotals(children),
  }
}

/* The props. */

/** The props a chart on the cartesian frame takes, such as a line chart, beside those every chart takes. */
interface CartesianChartProps extends CategoryChartProps {
  /**
   * What `index` holds: categories, laid out evenly in the data's order, or
   * times, each where it falls, so a missing date stays a gap unless
   * `spacing` is `'rows'`. A time is a
   * `yyyy-mm-dd` date, a `yyyy-mm` month or a `yyyy-mm-ddTHH:mm[:ss]` date
   * and time, each the same everywhere, or an instant: an ISO string with
   * `Z` or an offset, a `Date`, or milliseconds. Rows come in time order.
   */
  indexType?: 'category' | 'time'
  /**
   * The IANA time zone instants are written in, such as `Europe/London`;
   * the visitor's own by default, after the page loads, and UTC on the
   * server. Give one, so the server and the browser agree. Dates and times
   * with no zone are written as they are.
   */
  timeZone?: string
  /**
   * How rows stand along an x of times: where their times fall, so a time
   * with no row leaves a gap (`'time'`), or one equal slot per row, so
   * weekends, holidays and nights with no row take no room (`'rows'`), as
   * finance charts space trading days. Not with a `window`.
   */
  spacing?: 'time' | 'rows'
}

/** The props of a chart on the cartesian frame whose x of times can show a window of them, still or live. */
interface LiveChartProps {
  /**
   * How much time the plot shows, in ms, of an x of times: the latest, from
   * the newest row back, or with `live`, from now back. It sets how fast a
   * live chart scrolls.
   */
  window?: number
  /** The plot's end is now, and it scrolls with the clock: a stream, such as requests per second. Needs a `window`. */
  live?: boolean
  /** Holds a live chart still, as hovering or focusing its plot does; rows keep arriving past its end. */
  paused?: boolean
}

/** The props of a chart on the cartesian frame whose own value axis can run by powers of ten. */
interface ValueScaleProps {
  /**
   * How the value axis places values: evenly, the default, or by powers of
   * ten, base 10, for values that span several, such as response times. On
   * `'log'`, a value of zero or below is no value, and bars and areas grow
   * from the axis's lowest end.
   */
  scale?: 'linear' | 'log'
}

/**
 * A log value axis never stacks, since the gaps between its marks don't add
 * up: beside `scale='log'`, a chart's `stack` takes neither `'stacked'` nor
 * `'expand'`.
 */
type LogNeverStacks = { scale?: 'linear' } | { scale: 'log'; stack?: 'none' | 'overlap' }

/** The props of a chart on the cartesian frame that aren't its `<figure>`'s. */
const cartesianChartKeys = [
  'indexType',
  'timeZone',
  'spacing',
  'window',
  'live',
  'paused',
] as const satisfies readonly (keyof (CartesianChartProps & LiveChartProps))[]

/** A value axis other than the chart's own: how it fits what its series reach, and how it writes and titles its values. */
interface NamedValueAxis extends Pick<
  ValueAxisOptions,
  'domain' | 'tickCount' | 'zero' | 'align' | 'allowDecimals' | 'band' | 'scale'
> {
  /** How its values are written, on the axis, in the tooltip, the table and what is read out; the chart's `format` by default. */
  format?: ChartFormat
  /** What it measures, which titles it unless its `ChartYAxis` is given a `label`. */
  label?: string
}

interface CartesianChartOptions {
  /** The kinds of mark the chart draws, its own first: a series that names no mark is drawn as that. */
  kinds: readonly [MarkKind, ...MarkKind[]]
  orientation: ChartOrientation
  stack: ChartStack
  /** Whether the chart's marks play an entrance the first time it comes into view. */
  entrance: boolean
  /**
   * How the marks start one after another in the entrance, such as bars in
   * a cascade: the CSS variable on the chart that holds the share of their
   * role's duration they start over, and its default. None when they start
   * together.
   */
  cascade?: { variable: string; fallback: number }
  /**
   * The series each row is of, for a chart whose rows each belong to one,
   * such as a scatter's points: hiding a series takes its rows out, so they
   * leave as a removed stop does.
   */
  seriesOfRow?: (row: ChartDatum) => string
  /**
   * What tells each row's stop apart from the rest, its `index` value by
   * default: a scatter's rows in series of their own may share a name, as
   * the same month for each team does.
   */
  keyOf?: (row: ChartDatum) => string
  /** The px kept clear inside the plot's edges, on both axes, for marks drawn around a point, such as a scatter's bubbles; none by default. */
  inset?: number
  /** Along numbers, the x axis, in place of the categories. */
  x?: Omit<Extract<CartesianX, { kind: 'number' }>, 'kind'> & {
    format?: ChartFormat
    label?: string
  }
  /** The chart's own value axis, beside the root's `domain`, `tickCount`, `tickValues` and `allowDecimals`. */
  y?: Pick<ValueAxisOptions, 'nice' | 'zero' | 'base' | 'band' | 'scale'> & {
    label?: string
  }
  /** Every other value axis a series names, by its id: how it fits, writes and titles its values. */
  axes?: Readonly<Record<string, NamedValueAxis>>
  /** Gaps between the bands of categories, when its bars stand in them. */
  gaps?: BandGaps
  /** Whether a press on `stop` picks it, on a chart that picks: `everyStop`, or none of a bridge's totals. */
  picks: (stop: CartesianStop) => boolean
}

/** Every stop can be picked, on a chart that picks. */
function everyStop() {
  return true
}

/* What the cartesian parts read. */

/** What `useCartesian()` gives the cartesian parts. */
interface CartesianValue {
  /** Every stop to draw, the leaving ones too, in a fixed order that sorting the data doesn't change. */
  stops: readonly CartesianStop[]
  /** The stops still in the data, in order. */
  current: readonly CartesianStop[]
  /**
   * The stops the pointer, the keys, the tooltip and the table reach: the
   * current ones where a shown series has a row, so a hidden series' own
   * times hold their place along x without a stop that shows nothing.
   */
  browsed: readonly CartesianStop[]
  orientation: ChartOrientation
  stack: ChartStack
  frame: ChartFrame
  /** The px kept clear inside each edge of the plot, as `--chart-inset`, for marks drawn round a point. */
  inset: number
  /** The row a series is drawn from at a stop: its own, or the chart's for a series with none; null where it has none. */
  rowOf: (series: string, stop: ChartItem) => ChartDatum | null
  /**
   * A series' value at a stop: a number, a `[from, to]` range, or no value,
   * as where it has no row. A series made of parts spans from the lowest
   * part there to the highest (`seriesValue`).
   */
  valueOf: (series: string, stop: ChartItem) => unknown
  /**
   * Each part's value at a stop of a series made of parts, the only way a
   * mark reads them: a part its row leaves out isn't there, and one that
   * isn't a number is null. Undefined for any other series, and where the
   * series has no row or its row leaves every part out.
   */
  partsOf: (
    series: string,
    stop: ChartItem,
  ) => Readonly<Record<string, number | null>> | undefined
  /** The parts of a series made of them, in order, each named by its label in the config. */
  partNames: SeriesWordsInput['partNames']
  /** How a series' value at a stop is written in the tooltip, the data table and what is read out. */
  seriesText: (stop: ChartItem, series: string) => string
  /**
   * The stop of the row a series is read from at `stop`, in the tooltip, in
   * what is read out and by the lit marks: `stop` where it has a row, else
   * on an x of times the stop of its nearest own row (`nearestRow`); null
   * with none near.
   */
  nearOf: (series: string, stop: ChartItem) => CartesianStop | null
  /** A series' value at a stop or near it, for the tooltip and what is read out (`SeriesWordsInput`). */
  seriesNear: SeriesWordsInput['seriesNear']
  /**
   * How much a series' value changed since its row before, as a share of
   * it, which the tooltip and what is read out give, when there is a stop
   * `before`; none for a series written as a percent, whose change as a
   * share of a share would read as points.
   */
  seriesChange: (stop: ChartItem, before: ChartItem, series: string) => number | null
  /** How a stop is named. */
  stopText: (stop: ChartItem) => string
  /** The picked stop's key. */
  selected: string | null
  /** The entrance has played, or wasn't asked for. */
  entered: boolean
  status: ChartStatus
  /** The stops run in order, such as days, so a change since the one before means something. */
  ordered: boolean
  /** What the parts written inside the chart say about themselves, read as it renders. */
  parts: CartesianParts
  /** The series whose values from a stop on are projected. */
  forecasts: readonly ChartForecast[]
  /** The words of several rows in turn, from `first` to `last`, such as "2–8 Nov 2026"; one row's own when they are the same. `short` leaves out the time of day. */
  rowsText: (first: CartesianStop, last: CartesianStop, short?: boolean) => string
  /** Each series as a small copy of the whole period draws it (`CartesianModel`). */
  overall: CartesianModel['overall']
  /** What its parts say of its dates. */
  notes: CartesianNotes
}

/** The notes of a cartesian chart's parts, on its x of times. */
interface CartesianNotes {
  placed: readonly PlacedNote[]
  /** The axis they are placed on, its `times` the browsed stops'; null on an x that isn't times. */
  axis: NoteAxis | null
  /** The notes at a stop, by its key. */
  at: (stop: string) => readonly StopNote[]
}

const NO_NOTES: CartesianNotes = { placed: [], axis: null, at: () => [] }

/** What the cartesian parts read: the family's value and the root's state. */
type CartesianChartValue = CartesianValue & ChartRootState

const CartesianContext = createContext<CartesianChartValue | null>(null)

function useCartesian() {
  const chart = use(CartesianContext)
  if (!chart) throw new Error('Chart parts go inside a chart, such as a `BarChart`.')
  return chart
}

/** What `useCartesianChart` returns, which a chart hands its frame. */
interface CartesianChart {
  chart: CartesianChartValue
  placeholder: boolean
  /** The data arrived as the placeholder went, so the marks grow out of the placeholder's. */
  fromPlaceholder: boolean
  phase: EntrancePhase
  model: CartesianModel
  /** What the axes, the grid and reference parts read. */
  axes: ChartAxesValue
  /** Its picking, by stop key. */
  pick: ChartPick
  /** The stop under the pointer or the focus, for a chart you control. */
  active: ActiveIndexProps
}

/** What the tooltip of a stop opens from: its marks, or the baseline while they enter or with none. */
function marksAnchor(
  { chart, model }: Pick<CartesianChart, 'chart' | 'model'>,
  stop: CartesianStop,
  orientation: ChartOrientation = 'vertical',
): ChartAnchor {
  const extent = chart.entered ? model.extent(stop.index) : null
  const baseline = model.baselines.value
  return stopAnchor(
    stop.band,
    extent ?? [baseline, baseline],
    orientation,
    chart.direction,
  )
}

/** The rows of a chart that loads or failed: one array, so what compares rows sees no change. */
const NO_ROWS: readonly ChartDatum[] = []

/** The own rows at a stop of a chart whose series bring none. */
const NO_OWN: Readonly<Record<string, ChartDatum>> = {}

/** The key of the chart's own rows among its datasets, beside each series' own. */
const CHART_ROWS = ''

/** A dataset's rows, their times in ms, in order, and their usual gap (`usualGap`). */
interface TimedRows {
  rows: readonly ChartDatum[]
  times: readonly number[]
  gap: number | null
}

/** The chart's rows (`CHART_ROWS`) and each series' own, with their times as the frame read them (`timesOf`). */
function datasetsOf(
  rows: readonly ChartDatum[],
  own: Readonly<Record<string, readonly ChartDatum[]>>,
  timesOf: (series: string | null) => readonly number[],
): ReadonlyMap<string, TimedRows> {
  const timed = (rows: readonly ChartDatum[], series: string | null): TimedRows => {
    const times = timesOf(series)
    return { rows, times, gap: usualGap(times) }
  }
  return new Map([
    [CHART_ROWS, timed(rows, null)],
    ...Object.entries(own).map(([key, rows]) => [key, timed(rows, key)] as const),
  ])
}

const NO_DATASETS: ReadonlyMap<string, TimedRows> = new Map()

/**
 * The unit each stop's time is written in: the finest of the datasets with
 * a row there, each as fine as its own times, so a day's bars stay days
 * beside a trend at noon. A dataset of one row takes the axis's `unit`.
 */
function stopUnits(
  stops: readonly {
    time: number
    datum: ChartDatum | null
    own: Readonly<Record<string, ChartDatum>>
  }[],
  datasets: ReadonlyMap<string, TimedRows>,
  unit: Exclude<TimeUnit, 'week'>,
  timeZone: string,
): (time: number) => Exclude<TimeUnit, 'week'> {
  const units = new Map(
    [...datasets].map(([key, { times }]) => [
      key,
      times.length > 1 ? timeUnitOf(times, timeZone) : unit,
    ]),
  )
  const byTime = new Map(
    stops.map((stop) => {
      const keys = [...(stop.datum ? [CHART_ROWS] : []), ...Object.keys(stop.own)]
      const finest = keys
        .map((key) => units.get(key) ?? unit)
        .reduce<Exclude<TimeUnit, 'week'> | null>(
          (best, each) =>
            best === null || unitLength(each) < unitLength(best) ? each : best,
          null,
        )
      return [stop.time, finest ?? unit]
    }),
  )
  return (time) => byTime.get(time) ?? unit
}

/**
 * A cartesian chart: its rows, the frame the cartesian model fits to them,
 * its parts and their declarations, its stops, what is picked and how its
 * values are written. A chart's root adds where its tooltip sits, how it is
 * browsed and what it says, and draws its marks inside
 * `CartesianChartFrame`.
 */
function useCartesianChart(
  props: CartesianChartProps & LiveChartProps & ChartRangeProps,
  options: CartesianChartOptions,
): CartesianChart {
  const {
    data,
    index,
    config,
    domain,
    tickCount,
    tickValues,
    allowDecimals,
    format,
    ordered = false,
    activeIndex,
    defaultActiveIndex = null,
    onActiveIndexChange,
  } = props
  const times = props.indexType === 'time'
  const rangeValue = useRangeValue(props)
  if (props.window !== undefined && !times) {
    throw new Error('A `window` is a stretch of time: give `indexType="time"` too.')
  }
  if (props.spacing !== undefined && !times) {
    throw new Error('A `spacing` spaces times: give `indexType="time"` too.')
  }
  if (props.spacing === 'rows' && props.window !== undefined) {
    throw new Error(
      'A `window` scrolls through time, and `spacing="rows"` gives rows slots with no time between them: give one or the other.',
    )
  }
  if (props.live && props.window === undefined) {
    throw new Error(
      'A live chart scrolls through a `window` of time: give one, in ms, such as `window={60_000}`.',
    )
  }
  if (rangeValue.ranged && (props.window !== undefined || props.live)) {
    throw new Error(
      'A `window` scrolls with the clock, and a `range` shows the rows it names: give one or the other.',
    )
  }
  if (rangeValue.ranged && options.orientation === 'horizontal') {
    throw new Error('Lying bars take no `range`: give it to upright bars.')
  }
  if (times && options.x) {
    throw new Error('A chart whose x is a number of its own takes no `indexType`.')
  }
  if (times && options.orientation === 'horizontal') {
    throw new Error(
      'Lying bars take categories down the side, not times: give `indexType="time"` to upright bars.',
    )
  }
  const timeZone = useTimeZone(props.timeZone)
  // The week starts on the same day on the server and on the first paint in the browser.
  const firstDay = weekStart(useLocale(localeTag(props.locale)))
  const parts = useCartesianParts(props.children)
  // A part's key in the config names it, and is no series of the root's.
  const partKeys = new Set(Object.values(parts.seriesParts).flat())
  for (const key of partKeys) {
    if (parts.marks.has(key)) {
      throw new Error(
        `The key \`${key}\` is a part of a series and a series of its own: give each its own key.`,
      )
    }
  }
  const seriesConfig =
    partKeys.size === 0
      ? config
      : Object.fromEntries(Object.entries(config).filter(([key]) => !partKeys.has(key)))
  const state = useChartRoot(
    partKeys.size === 0 ? props : { ...props, config: seriesConfig },
    {
      entrance: options.entrance,
      heightFromData: false,
    },
  )
  const { moves, plotSize, hidden, series } = state
  const load = useChartLoad(props)
  const loaded = load.placeholder || load.failed ? NO_ROWS : data
  const shownRows = options.seriesOfRow
    ? rowsShown(loaded, options.seriesOfRow, hidden)
    : loaded
  const shown = series.filter((key) => !hidden.includes(key))
  const keyOf = times
    ? (row: ChartDatum) => timeKey(row[index])
    : (options.keyOf ?? ((row: ChartDatum) => String(row[index])))
  const waiting = load.placeholder || load.failed
  const ownLoaded = new Map(
    [...parts.own].map(([key, rows]) => [key, waiting ? NO_ROWS : rows]),
  )
  // A window keeps the rows each dataset lets go while they still show, so its line runs on to
  // the plot's start; nothing while it loads or failed.
  const clock = useLiveClock({
    window: props.window ?? null,
    live: props.live ?? false,
    paused: props.paused ?? false,
    datasets: [
      { key: CHART_ROWS, rows: shownRows },
      ...[...ownLoaded].map(([key, rows]) => ({ key, rows })),
    ],
    timeOf: (row) => readTime(row[index])?.time ?? Number.NaN,
    root: state.root,
    plot: state.plot,
    direction: state.direction,
  })
  const drawn = waiting ? shownRows : (clock.datasets.get(CHART_ROWS) ?? NO_ROWS)
  const own: Record<string, readonly ChartDatum[]> = Object.fromEntries(
    [...ownLoaded].map(([key, rows]) => [
      key,
      waiting ? rows : (clock.datasets.get(key) ?? NO_ROWS),
    ]),
  )
  checkSeries(seriesConfig, parts.marks, options.kinds[0].mark)
  const numbersAlong = options.x !== undefined
  // A value given for an x of categories or times marks the value axis.
  const references = parts.references.map((ref) =>
    ref.axis === 'x' && !numbersAlong ? { ...ref, axis: VALUE_AXIS } : ref,
  )
  const roomState: ChartRoomState = {
    ...state,
    rows: drawn,
    stack: options.stack,
    orientation: options.orientation,
    kinds: options.kinds,
  }
  // A part with rows of its own works its room out from them.
  const room = Math.max(
    0,
    ...parts.rooms.map((part) =>
      part.room(
        part.series === null
          ? roomState
          : { ...roomState, rows: own[part.series] ?? NO_ROWS },
      ),
    ),
  )
  const valueLength =
    options.orientation === 'vertical' ? plotSize.height : plotSize.width
  // A line needs two rows to show, and bars one.
  const least = options.kinds.some((kind) => kind.mark !== 'bar') ? 2 : 1
  const model = cartesianModel({
    rows: drawn,
    own,
    parts: parts.seriesParts,
    config: seriesConfig,
    hidden,
    kinds: options.kinds,
    stack: options.stack,
    x: options.x
      ? { kind: 'number', ...options.x }
      : times
        ? {
            kind: 'time',
            key: index,
            timeZone,
            firstDay,
            gaps: options.gaps,
            window: clock.scaleWindow,
            spacing: props.spacing,
          }
        : { kind: 'category', keys: drawn.map(keyOf), gaps: options.gaps },
    y: { domain, tickCount, tickValues, allowDecimals, ...options.y },
    axes: options.axes,
    references,
    room: { px: room, length: valueLength },
    view: (bands, timeStops) =>
      rangeValue.ranged
        ? viewOf(
            rangeRows(
              rangeValue.value,
              timeStops
                ? timeStops.map((stop) => rangeStop(stop.key, stop.value, stop.time))
                : drawn.map((row) => rangeStop(keyOf(row), row[index], null)),
              least,
            ),
            rowEdges(bands),
            rangeValue.heldFrom !== null,
          )
        : wholeView(bands.length),
  })
  const x = model.x
  const current: CartesianStop[] = model.timeStops
    ? model.timeStops.map((stop, at) => ({
        key: stop.key,
        value: stop.value,
        datum: stop.datum,
        own: stop.own,
        index: at,
        band: model.bandOf(at),
        leaving: false,
      }))
    : drawn.map((datum, at) => ({
        key: keyOf(datum),
        value: datum[index],
        datum,
        own: NO_OWN,
        index: at,
        band: model.bandOf(at),
        leaving: false,
      }))
  const stops = useLeavingItems(moves, current, stopKey)
  const range = useChartRange(rangeValue, {
    view: model.view,
    edges: rowEdges(current.map((stop) => stop.band)),
    stops: current.map((stop, at) =>
      rangeStop(stop.key, stop.value, model.timeStops?.[at]?.time ?? null),
    ),
    least,
    moves,
    root: state.root,
    direction: state.direction,
    onRangeCommit: props.onRangeCommit,
  })
  const previousY = usePreviousScales(model.y)
  const previousX = usePreviousScales({ x }).x ?? x
  const frame: ChartFrame = {
    x: {
      scale: x,
      previous: previousX,
      format: options.x?.format,
      label: options.x?.label,
    },
    y: {
      ...Object.fromEntries(
        Object.entries(model.y).map(([axis, scale]) => [
          axis,
          {
            scale,
            previous: previousY[axis] ?? scale,
            format: options.axes?.[axis]?.format,
            label: options.axes?.[axis]?.label,
          },
        ]),
      ),
      value: {
        scale: model.y.value,
        previous: previousY.value ?? model.y.value,
        label: options.y?.label,
      },
    },
    baselines: model.baselines,
    axisOf: model.axisOf,
    totals: model.totals,
    measuring: room > 0 && valueLength <= 0 && drawn.length > 0,
    live: clock.live,
    view: model.view,
    across: range ? '%' : 'cqw',
    range,
  }
  // Each dataset's times, in order, which the words read a series' rows near a stop from.
  const datasets = model.timesOf ? datasetsOf(drawn, own, model.timesOf) : NO_DATASETS
  const timeline = model.timeStops
  // A row's time is written as fine as the times of the datasets with a row there are, and
  // on one day, as its time of day alone.
  const oneDay =
    x.kind === 'time' &&
    onOneDay(
      current.flatMap((stop) => readTime(stop.value)?.time ?? []),
      x.timeZone,
    )
  const unitAt =
    x.kind === 'time' && timeline
      ? stopUnits(timeline, datasets, x.unit, x.timeZone)
      : null
  const nameText =
    props.categoryFormat ??
    (x.kind === 'time'
      ? (value: unknown) => {
          const read = readTime(value)
          return read
            ? timeLabel(
                read.time,
                unitAt?.(read.time) ?? x.unit,
                props.locale,
                x.timeZone,
                oneDay,
              )
            : String(value)
        }
      : String)
  const rowsText = (first: CartesianStop, last: CartesianStop, short = false) => {
    if (first.key === last.key) return nameText(first.value)
    const from = readTime(first.value)
    const to = readTime(last.value)
    return x.kind === 'time' && !props.categoryFormat && from && to
      ? timeRangeLabel(
          from.time,
          to.time,
          short && !oneDay ? dateGranularity(x.unit) : x.unit,
          props.locale,
          x.timeZone,
          oneDay,
        )
      : state.messages.rangeRows(nameText(first.value), nameText(last.value))
  }
  const { status, fromPlaceholder, phase, entered } = useChartLife(
    props,
    state,
    load,
    // The rows a window keeps count as the data's; empty only with no row in any dataset.
    {
      rows:
        (drawn === shownRows ? loaded.length : drawn.length) +
        Object.values(own).reduce((all, rows) => all + rows.length, 0),
      shown: shown.length,
      drawn: model.count,
    },
    { entrance: options.entrance, cascade: options.cascade ?? null },
  )
  const pick = useChartPick(
    props,
    current.filter(options.picks).map((stop) => stop.key),
  )
  const { messages, valueText } = state
  // A series reads in its value axis's own format, where it has one.
  const writers = new Map<string, (value: number) => string>()
  const writerOf = (key: string) => {
    const axis = frame.axisOf(key)
    const own = frame.y[axis]?.format
    if (own === undefined) return valueText
    const made = writers.get(axis) ?? formatterOf(state.locale, own)
    writers.set(axis, made)
    return made
  }
  // A series with rows of its own reads them at each stop, the leaving ones too; every other
  // series reads the chart's.
  const byKey = new Map(stops.map((stop) => [stop.key, stop]))
  const rowOf = (key: string, stop: ChartItem): ChartDatum | null =>
    Object.hasOwn(own, key) ? (byKey.get(stop.key)?.own[key] ?? null) : stop.datum
  const partsIn = (key: string) =>
    Object.hasOwn(parts.seriesParts, key) ? parts.seriesParts[key] : undefined
  // A value of zero or below on a log axis is no value, in the tooltip, the table and the words too.
  // A series of parts with one at zero or below is no value as a whole, as the frame draws it.
  const logAxis = (key: string) => model.y[model.axisOf(key)]?.kind === 'log'
  const read = (key: string, value: unknown) => (logAxis(key) ? onLogScale(value) : value)
  const held = (key: string, row: ChartDatum | null) =>
    row !== null && read(key, seriesValue(row, key, partsIn(key))) !== undefined
  const valueOf = (key: string, stop: ChartItem) => {
    const row = rowOf(key, stop)
    return row ? read(key, seriesValue(row, key, partsIn(key))) : undefined
  }
  const partsOf = (key: string, stop: ChartItem) => {
    const keys = partsIn(key)
    const row = rowOf(key, stop)
    return keys && row && hasSeries(row, key, keys) && (!logAxis(key) || held(key, row))
      ? partValues(row, keys)
      : undefined
  }
  const partNames = (key: string) =>
    (partsIn(key) ?? []).map((part) => ({ key: part, name: seriesName(config, part) }))
  const seriesText = (stop: ChartItem, key: string) =>
    writeDatum(valueOf(key, stop), writerOf(key), messages.noValue)
  // A series' words from its row: its value, or each part the row has, a missing one as no value.
  const nearWords = (
    row: ChartDatum | null,
    key: string,
    at: string | null,
  ): SeriesNear => {
    const write = (value: unknown) => writeDatum(value, writerOf(key), messages.noValue)
    const keys = partsIn(key)
    if (!keys) return { text: write(read(key, row?.[key])), at }
    const values = row ? keys.filter((part) => Object.hasOwn(row, part)) : []
    // A row with none of the parts has no value of the series, as a plain series' missing one.
    if (values.length === 0 || (logAxis(key) && !held(key, row))) {
      return { text: messages.noValue, at }
    }
    return {
      parts: Object.fromEntries(
        values.map((part) => [part, write(read(key, row?.[part]))]),
      ),
      at,
    }
  }
  // On an x of times, the row a series reads at a stop in words: its row there, or its own
  // nearest (`nearestRow`) with the stop that row is at; null with none near.
  const chartGap = datasets.get(CHART_ROWS)?.gap ?? null
  const stopAt = new Map(timeline?.map((stop, at) => [stop.time, current[at]!]))
  const readNear = (key: string, stop: ChartItem) => {
    const time = timeline?.[stop.index]?.time
    const dataset = datasets.get(Object.hasOwn(own, key) ? key : CHART_ROWS)
    if (time === undefined || !dataset) return null
    const at = nearestRow(dataset.times, time, { own: dataset.gap, chart: chartGap })
    const near = at === null ? undefined : stopAt.get(dataset.times[at]!)
    if (at === null || !near) return null
    return { row: dataset.rows[at] ?? null, before: dataset.rows[at - 1] ?? null, near }
  }
  const browsed =
    Object.keys(own).length === 0
      ? current
      : current.filter((stop) => shown.some((key) => rowOf(key, stop) !== null))
  if (parts.notes.length > 0 && !times) {
    throw new Error(
      'Events and other notes go on dates: give the chart `indexType="time"`.',
    )
  }
  const notesOf = (): CartesianNotes => {
    if (parts.notes.length === 0 || !timeline) return NO_NOTES
    const gaps = [...datasets.values()].flatMap(({ gap }) => gap ?? [])
    const axis: NoteAxis = {
      times: browsed.map((stop) => timeline[stop.index]!.time),
      gap: chartGap ?? (gaps.length > 0 ? Math.min(...gaps) : null),
      rows: props.spacing === 'rows',
      instants: readTime(browsed[0]?.value)?.instant ?? false,
      timeZone,
    }
    const placed = placeNotes(parts.notes, axis)
    return {
      placed,
      axis,
      at: (key) =>
        notesAt(
          placed,
          browsed.findIndex((stop) => stop.key === key),
          { axis, locale: localeTag(props.locale), month: 'short' },
        ),
    }
  }
  const nearOf = (key: string, stop: ChartItem) =>
    timeline ? (readNear(key, stop)?.near ?? null) : (current[stop.index] ?? null)
  const chart: CartesianChartValue = {
    ...state,
    stops,
    current,
    browsed,
    orientation: options.orientation,
    stack: options.stack,
    frame,
    inset: options.inset ?? 0,
    rowOf,
    valueOf,
    partsOf,
    partNames,
    nearOf,
    seriesText,
    // Along categories or numbers every stop is a row of the chart's. A row that leaves a
    // series' key out has none of it at this stop, as a pace has only on the day still coming
    // in: no line in the tooltip or the table. Null is a missing value.
    seriesNear: (stop, key) => {
      if (!timeline) {
        const row = rowOf(key, stop)
        if (row !== null && !hasSeries(row, key, partsIn(key))) return null
        return nearWords(row, key, null)
      }
      const read = readNear(key, stop)
      if (!read) return null
      if (
        read.near.key === stop.key &&
        read.row &&
        !hasSeries(read.row, key, partsIn(key))
      )
        return null
      return nearWords(
        read.row,
        key,
        read.near.key === stop.key ? null : nameText(read.near.value),
      )
    },
    seriesChange: (stop, before, key) => {
      // A span from a series' lowest part to its highest has no one value to change.
      if (partsIn(key)) return null
      const written = frame.y[frame.axisOf(key)]?.format ?? format
      if (typeof written === 'object' && written.style === 'percent') return null
      if (!timeline) return changeSince(valueOf(key, stop), valueOf(key, before))
      // A series compares its own rows: the one it reads here, and the one before that.
      const near = readNear(key, stop)
      return near
        ? changeSince(read(key, near.row?.[key]), read(key, near.before?.[key]))
        : null
    },
    stopText: (stop) => nameText(stop.value),
    selected: pick.picked,
    entered,
    status,
    ordered,
    parts,
    forecasts: parts.forecasts,
    rowsText,
    overall: model.overall,
    notes: notesOf(),
  }
  return {
    chart,
    placeholder: load.placeholder,
    fromPlaceholder,
    phase,
    model,
    axes: cartesianAxes(chart, model, nameText),
    pick,
    active: { activeIndex, defaultActiveIndex, onActiveIndexChange },
  }
}

function stopKey(stop: CartesianStop) {
  return stop.key
}

/** A stop as a range names it: by its x as the data writes it, or by its key where that is no text, such as a `Date`. */
function rangeStop(key: string, value: unknown, time: number | null): RangeStop {
  return { name: typeof value === 'string' ? value : key, time }
}

/**
 * The stops the data table and a summary such as the mean hold: those in
 * view, as they were before a drag until it ends, so neither is rewritten
 * during it.
 */
function settledStops(
  chart: Pick<CartesianChartValue, 'frame'>,
  stops: readonly CartesianStop[],
) {
  const rows = chart.frame.range?.settled
  return rows
    ? stops.filter(({ index }) => index >= rows.first && index <= rows.last)
    : stops
}

/** The stops of `stops` in view, each in the band it has on the plot as it shows now. */
function stopsInView(
  { view }: ChartFrame,
  stops: readonly CartesianStop[],
): readonly CartesianStop[] {
  if (isWhole(view)) return stops
  return stops
    .filter(({ index }) => index >= view.first && index <= view.last)
    .map((stop) => ({ ...stop, band: bandInView(stop.band, view) }))
}

/**
 * What the shared axes, grid and reference parts read of a cartesian chart:
 * its frame; the stops along x when it names them, upright bars or lines
 * over categories or times, or down the side for lying bars; and every value
 * a reference at a summary reads.
 */
function cartesianAxes(
  chart: CartesianChartValue,
  model: CartesianModel,
  nameText: (value: unknown) => string,
): ChartAxesValue {
  const { frame, orientation, current, stops, series, hidden, stack } = chart
  const settled = settledStops(chart, current)
  const keys = current.map((stop) => stop.key)
  const named = {
    all: stops,
    current,
    nameOf: (target: { kind: string; key?: string }) => {
      const at = target.key === undefined ? -1 : keys.indexOf(target.key)
      return at === -1 ? null : at
    },
    format: nameText,
    keepInside: true,
    standing: () => null,
  }
  const numbersAlong = isNumberScale(frame.x.scale)
  return {
    frame,
    orientation,
    inset: chart.inset,
    names: {
      x: !numbersAlong && orientation === 'vertical' ? named : null,
      y: !numbersAlong && orientation === 'horizontal' ? named : null,
    },
    summaryValues: (axis) => {
      // Points placed by both values each have a value on either axis.
      if (numbersAlong) {
        return settled.map((stop) => {
          const point = model.point(stop.index)?.value
          return point ? (axis === 'x' ? point.x : point.y) : null
        })
      }
      // Only the series read against the axis.
      const onAxis = series.filter(
        (key) => !hidden.includes(key) && frame.axisOf(key) === axis,
      )
      if (!addsUp(stack)) {
        return settled.flatMap((stop) => onAxis.map((key) => chart.valueOf(key, stop)))
      }
      // A stop's sum adds the series that share the chart's rows, where it has a row of the chart's;
      // a series with rows of its own stacks with nothing, so its values count one by one.
      const ownRows = onAxis.filter((key) => chart.parts.own.has(key))
      const shared = onAxis.filter((key) => !chart.parts.own.has(key))
      return settled.flatMap((stop) => [
        ...(stop.datum && shared.length > 0
          ? [
              shared.reduce(
                (sum, key) => sum + (numberOf(chart.valueOf(key, stop)) ?? 0),
                0,
              ),
            ]
          : []),
        ...ownRows.map((key) => chart.valueOf(key, stop)),
      ])
    },
    percent: stack === 'expand',
  }
}

/* What a cartesian chart says. */

/**
 * The words of a cartesian chart as `seriesWords` reads them: its stops,
 * each series' value as the chart writes it, the total of what stacks on
 * the chart's own value axis, and the chart's `own` words, or null.
 */
function cartesianWords(
  chart: CartesianChartValue,
  own: SeriesWordsInput['own'],
): SeriesWordsInput {
  const shown = chart.series.filter((key) => !chart.hidden.includes(key))
  // Only what stacks adds up, never a line or a point beside it or a series on another axis.
  const summed = shown.filter((key) => chart.frame.totals(key))
  return {
    stops: chart.browsed,
    tabled: settledStops(chart, chart.browsed),
    seriesText: chart.seriesText,
    seriesNear: chart.seriesNear,
    partNames: chart.partNames,
    seriesChange: chart.seriesChange,
    stopText: chart.stopText,
    ordered: chart.ordered,
    sum:
      summed.length > 1
        ? {
            name: chart.messages.total,
            text: (stop) => {
              // A stop where only a series' own rows are has nothing stacked to add up.
              const sum =
                stop.datum === null
                  ? null
                  : sumOf(summed.map((key) => chart.valueOf(key, stop)))
              return sum === null ? null : chart.valueText(sum)
            },
          }
        : null,
    sumByDefault: addsUp(chart.stack),
    tooltip: chart.parts.tooltip,
    forecast: (series, stop) => isForecast(chart, series, stop.index),
    picked: chart.selected,
    alone: null,
    own,
  }
}

/** The data table of a chart that writes its own: a row for each stop, under `columns`, with `cells` of each. */
function cartesianTable(
  chart: CartesianChartValue,
  columns: readonly string[],
  cells: (stop: CartesianStop) => readonly string[],
): ChartTable {
  return {
    header: chart.messages.category,
    columns,
    rows: settledStops(chart, chart.current).map((stop) => ({
      key: stop.key,
      name: chart.stopText(stop),
      cells: cells(stop),
    })),
    footer: [],
  }
}

/**
 * A chart's `words` with its parts' notes: after a stop's values in what is
 * read out, and in the data table's last column. The tooltip draws them
 * itself (`ChartTooltip`), under a content of yours too.
 */
function wordsWithNotes(words: ChartWords, chart: CartesianChartValue): ChartWords {
  const { notes, messages } = chart
  if (!notes.placed.some(({ stops }) => stops !== null)) return words
  const told = (stop: string) =>
    notes.at(stop).map(({ text, date }) => (date === null ? text : `${text}, ${date}`))
  const { table } = words
  return {
    ...words,
    describe: (item) => [words.describe(item), ...told(item.key)].join('; '),
    table: {
      ...table,
      columns: [...table.columns, messages.notes],
      rows: table.rows.map((row) => ({
        ...row,
        cells: [...row.cells, told(row.key).join('; ')],
      })),
      footer: table.footer.length > 0 ? [...table.footer, ''] : table.footer,
    },
  }
}

/* The frame. */

interface CartesianChartFrameProps extends Omit<ComponentProps<'figure'>, 'children'> {
  chart: CartesianChart
  slot: string
  description?: string
  /** What shows while the data loads; nothing once it has. */
  placeholder: ReactNode
  empty?: ReactNode
  /** A series' marker shape for its legend swatch (the Scatter's, the Composed chart's), or null. */
  markerOf: (series: string) => string | null
  /** Where the tooltip of a stop sits, and its side; `series` for a target on one series. */
  anchor: (stop: CartesianStop, series: string | null) => ChartAnchor | null
  words: ChartWords
  /** How the pointer and the keys move among the stops; the frame keeps the axis a scatter's keys last moved along. */
  browse:
    | Extract<CartesianBrowse, { kind: 'x' | 'x-series' }>
    | {
        kind: 'points'
        point: (stop: CartesianStop) => CartesianPoint | null
        inset: number
      }
  children: ReactNode
}

/**
 * The `<figure>` of a cartesian chart, on the root's frame: the chart's
 * reader and focus from its stops, a live chart's clock, the parts written
 * inside it, and the chart's placeholder while it loads.
 */
function CartesianChartFrame({
  chart: cartesian,
  slot,
  description,
  placeholder,
  empty,
  markerOf,
  anchor,
  words,
  browse,
  children,
  ...props
}: CartesianChartFrameProps) {
  const { chart, axes, pick, active } = cartesian
  // The axis the last arrow stepped along among points, which the slider's value counts on.
  const [along, setAlong] = useState<'x' | 'y'>('x')
  const live = chart.frame.live
  const own = cartesianReader({
    current: stopsInView(chart.frame, chart.browsed),
    every: chart.current,
    browse: browse.kind === 'points' ? { ...browse, along, onAlong: setAlong } : browse,
    orientation: chart.orientation,
    direction: chart.direction,
    anchor,
    words: wordsWithNotes(words, chart),
    // A window opens at its end, so the keys start there too.
    start: live ? 'last' : 'first',
    series: chart.series,
    hidden: chart.hidden,
  })
  const reader = live ? liveReader(own, live, chart.direction) : own
  const root: ChartRootValue = {
    ...chart,
    reader,
    markerOf,
    ...rootPick(pick, 'x', reader.holds),
  }
  const { focusProps, toldRef } = useIndexFocus(reader.items, active)
  return (
    <RootFrame
      root={root}
      focus={focusProps}
      slot={slot}
      description={description}
      empty={empty}
      measuring={chart.frame.measuring}
      inset={chart.inset}
      data-orientation={chart.orientation}
      {...props}
    >
      <CartesianContext value={chart}>
        <ChartPartsContext value={chart.parts}>
          <ChartAxesContext value={axes}>
            <SeriesWordsContext value={cartesianWords(chart, null)}>
              <StopNotesContext value={chart.notes.at}>
                <IndexActive items={reader.items} active={active} toldRef={toldRef}>
                  {live && <LiveHold hold={live.hold} />}
                  {children}
                  {placeholder}
                  {chart.frame.range && (
                    <BlankRange
                      blank={cartesian.model.blank && chart.status === 'ready'}
                      held={chart.frame.range.held}
                      empty={empty}
                    />
                  )}
                </IndexActive>
              </StopNotesContext>
            </SeriesWordsContext>
          </ChartAxesContext>
        </ChartPartsContext>
      </CartesianContext>
    </RootFrame>
  )
}

/**
 * What a chart says over its plot while its range holds only missing values
 * (`blank`), its axes staying as they are. A screen reader hears it once the
 * range has come to one, a drag's at its end.
 */
function BlankRange({
  blank,
  held,
  empty,
}: {
  blank: boolean
  held: boolean
  empty?: ReactNode
}) {
  const { messages } = useChartRootValue()
  const was = useRef(blank)
  useEffect(() => {
    if (held || was.current === blank) return
    if (blank) announce(messages.empty)
    was.current = blank
  }, [blank, held, messages.empty])
  return (
    blank && (
      <div data-slot='chart-status' className={plotNoteClassName}>
        <ChartEmptyNote empty={empty} />
      </div>
    )
  )
}

/** Holds a live plot still while anything on it is lit, by the pointer or the keys, so it can be read. */
function LiveHold({ hold }: Pick<ChartLive, 'hold'>) {
  const lit = useChartActive().spotlit !== null
  useLayoutEffect(() => {
    hold('stop', lit)
  }, [hold, lit])
  return null
}

export {
  type CartesianChart,
  CartesianChartFrame,
  type CartesianChartFrameProps,
  type CartesianChartOptions,
  type CartesianChartProps,
  type CartesianChartValue,
  cartesianChartKeys,
  type CartesianParts,
  cartesianParts,
  type CartesianPoint,
  cartesianSignature,
  type CartesianStop,
  cartesianTable,
  type CartesianValue,
  cartesianWords,
  type ChartPartDeclaration,
  type ChartRoomState,
  datasetsOf,
  everyStop,
  type LiveChartProps,
  type LogNeverStacks,
  marksAnchor,
  type NamedValueAxis,
  settledStops,
  stopsInView,
  stopUnits,
  useCartesian,
  useCartesianChart,
  useCartesianParts,
  type ValueScaleProps,
}
