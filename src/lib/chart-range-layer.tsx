'use client'

import type { ChartFrame } from '@/lib/chart-base'
import type { ReadingDirection } from '@/lib/chart-math'
import {
  type ChartRange,
  type ChartView,
  isWhole,
  keptSpan,
  layerStyle,
  nearestRows,
  periodOf,
  pinOf,
  type RangeStop,
  rangeOfRows,
  type RowEdges,
  type RowSpan,
  sameSpan,
  spanBetween,
  type ViewSpan,
  viewOf,
} from '@/lib/chart-range'
import type { ChartMoves } from '@/lib/chart-root'
import { isCanceled, useControllable } from '@/lib/controllable'
import type { ChangeDetails, CommitDetails } from '@ui-sdk/core'
import {
  type CSSProperties,
  type ReactNode,
  type RefCallback,
  type RefObject,
  startTransition,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * A chart that shows a range of its rows: every layer placed by x, such as a
 * series, the lit marks and the x axis's ticks, sits in a `ChartRangeLayer`,
 * which holds the whole period and is sized and moved so that the plot shows
 * the range. A drag writes every layer at once with no render, so x follows
 * the pointer; React renders only when a row comes in or goes, in a
 * transition, so a chart of many rows never holds the pointer up, and the
 * value axis eases to its new fit. Let go, or given a new range, the layers glide.
 * Another chart given the ranges a drag asks for moves with it, between rows too.
 */

/** The range a chart shows, yours to control or its own. */
interface ChartRangeProps {
  /** The first and last row the plot shows, by their `index` as the data writes it: `{ from, to }`, or null for the whole period. */
  range?: ChartRange
  /** The range it shows first, when you don't control it. */
  defaultRange?: ChartRange
  /** Each time the range takes in or lets go of a row, during a drag too, when it runs in a React transition. */
  onRangeChange?: (range: ChartRange, details: ChangeDetails) => void
  /** Once a drag, a press or a key that changed the range ends, with the range it asked for last: the time to load what the range needs. */
  onRangeCommit?: (range: ChartRange, details: CommitDetails) => void
}

/** The props of `ChartRangeProps`, which aren't a chart's `<figure>`'s. */
const chartRangeKeys = [
  'range',
  'defaultRange',
  'onRangeChange',
  'onRangeCommit',
] as const satisfies readonly (keyof ChartRangeProps)[]

/** Every layer of a chart that shows a range, and the stretch of the period they show now. */
interface RangeLayers {
  /** Keeps a layer in step with the rest; a ref. */
  layer: RefCallback<HTMLElement>
  /** The stretch shown now, mid-drag and mid-glide too. */
  drawn: () => ViewSpan
  /** Calls `draw` with the stretch each time it changes, until what it returns is called. */
  follow: (draw: (span: ViewSpan) => void) => () => void
  /** Shows `span` in every layer at once, to stay there at `rest`, or on the way of a drag or a glide. */
  show: (span: ViewSpan, direction: ReadingDirection, rest?: boolean) => void
}

function createRangeLayers(first: ViewSpan): RangeLayers {
  let shown = first
  let way: ReadingDirection = 'ltr'
  let still = true
  const layers = new Set<HTMLElement>()
  const followers = new Set<(span: ViewSpan) => void>()
  const write = (element: HTMLElement) => {
    Object.assign(element.style, layerStyle(shown, way, still))
    if (element.dataset.pins !== undefined) {
      for (const label of element.querySelectorAll<HTMLElement>('[data-pin]')) {
        const pin = String(pinOf(Number(label.dataset.pin), shown, way))
        if (label.style.getPropertyValue('--pin') !== pin)
          label.style.setProperty('--pin', pin)
      }
    }
    element.parentElement?.toggleAttribute('data-whole', isWhole(shown))
  }
  return {
    layer: (element) => {
      if (!element) return undefined
      layers.add(element)
      return () => {
        layers.delete(element)
      }
    },
    drawn: () => shown,
    follow: (draw) => {
      followers.add(draw)
      return () => {
        followers.delete(draw)
      }
    },
    show: (span, direction, rest = false) => {
      shown = span
      way = direction
      still = rest
      for (const element of layers) write(element)
      for (const draw of followers) draw(span)
    },
  }
}

/** A drag of one chart's range, for the charts beside it that are given the ranges it asks for. */
interface RangeDrag {
  layers: RangeLayers
  isOver: () => boolean
  /** Calls `hear` once it ends, until what it returns is called. */
  onEnd: (hear: () => void) => () => void
  end: () => void
}

function createRangeDrag(layers: RangeLayers): RangeDrag {
  let over = false
  const heard = new Set<() => void>()
  return {
    layers,
    isOver: () => over,
    onEnd: (hear) => {
      heard.add(hear)
      return () => {
        heard.delete(hear)
      }
    },
    end: () => {
      over = true
      for (const hear of heard) hear()
    },
  }
}

/** The drag that asked for each range, set before a chart is given it, and where the range rests on the chart dragged. */
const askedBy = new WeakMap<
  NonNullable<ChartRange>,
  { drag: RangeDrag; period: string; rest: ViewSpan }
>()

const hearNothing = () => () => {}

/**
 * The drag on another chart that `value` came from, while it runs, when both
 * charts hold the same period and the range rests in the same place on each.
 */
function useLeadingDrag(
  value: ChartRange,
  { layers, period, rest }: { layers: RangeLayers; period: string; rest: ViewSpan },
): RangeDrag | null {
  const source = value ? askedBy.get(value) : undefined
  const drag = source?.drag
  const isRunning = useSyncExternalStore(
    drag?.onEnd ?? hearNothing,
    () => drag !== undefined && !drag.isOver(),
    () => false,
  )
  const isLed =
    isRunning &&
    source !== undefined &&
    source.drag.layers !== layers &&
    source.period === period &&
    sameSpan(source.rest, rest)
  return isLed ? source.drag : null
}

/** What a chart that shows a range hands its parts: its layers, and how a drag, a press or a key changes it. */
interface ChartRangeState extends Pick<RangeLayers, 'layer' | 'drawn' | 'follow'> {
  range: ChartRange
  /** Every row a range may start or end on, and where each one's room starts and ends along the period. */
  stops: readonly RangeStop[]
  edges: RowEdges
  /** The fewest rows a range holds. */
  least: number
  /** Whether a drag holds the range now. */
  held: boolean
  /** The view as it was before a drag, until it ends. */
  settled: ChartView
  /** The first and last row a move can show. */
  moving: RowSpan
  /** The range last asked for and the stretch shown, as an event finds them, before a render has caught up. */
  now: () => { range: ChartRange; span: ViewSpan }
  /** Moves the plot to `span` at once, and the range to the whole rows nearest it: a drag's every move. */
  hold: (span: ViewSpan, details: ChangeDetails) => void
  /** Ends a drag, in a transition as its moves are, so it lands after them: the plot settles on the range's whole rows. With null, one called off, which commits nothing. */
  release: (details: CommitDetails | null) => void
  /** Sets the range, which the plot glides to: a press, a key or an agent. False when `onRangeChange` called it off. */
  set: (range: ChartRange, details: ChangeDetails) => boolean
}

/** The range a chart shows, and whether it shows one at all: null for a chart given none. */
function useRangeValue({ range, defaultRange, onRangeChange }: ChartRangeProps) {
  // In a box, new each time: a drag back to the range shown now, before the one it asked for has
  // rendered, still takes that one back.
  const [{ value }, setBox] = useControllable(
    range === undefined ? undefined : { value: range },
    { value: defaultRange ?? null },
    (box, details: ChangeDetails) => onRangeChange?.(box.value, details),
  )
  // The view a drag started from, until it ends.
  const [heldFrom, setHeldFrom] = useState<ChartView | null>(null)
  const ranged = range !== undefined || defaultRange !== undefined
  return {
    ranged,
    value,
    setValue: (next: ChartRange, details: ChangeDetails) =>
      setBox({ value: next }, details),
    heldFrom,
    setHeldFrom,
  }
}

/**
 * Keeps a chart's layers on `view`: at once while a drag holds them, on this
 * chart or on one that shares its range, before the chart has painted and
 * when its first rows arrive; otherwise gliding there on `layout`, in step
 * with the marks and the value axis.
 */
function useChartRange(
  { ranged, value, setValue, heldFrom, setHeldFrom }: ReturnType<typeof useRangeValue>,
  {
    view,
    edges,
    stops,
    least,
    moves,
    root,
    direction,
    onRangeCommit,
  }: {
    view: ChartView
    edges: RowEdges
    stops: readonly RangeStop[]
    least: number
    moves: ChartMoves
    root: RefObject<HTMLElement | null>
    direction: ReadingDirection
    onRangeCommit: ChartRangeProps['onRangeCommit']
  },
): ChartRangeState | null {
  const { start, end } = view
  const held = heldFrom !== null
  const moving = useRowsMoving(view, { ranged, held, moves })
  const [layers] = useState(() => createRangeLayers({ start, end }))
  const count = stops.length
  const period = periodOf(stops)
  const { start: restStart, end: restEnd } = viewOf(view, edges)
  const drag = useRef<RangeDrag | null>(null)
  const leading = useLeadingDrag(value, {
    layers,
    period,
    rest: { start: restStart, end: restEnd },
  })
  const isLed = leading !== null
  const drew = useRef({ count: 0, period, direction })
  useLayoutEffect(() => {
    if (!ranged) return
    const was = drew.current
    drew.current = { count, period, direction }
    const from = layers.drawn()
    // React has just written where the view rests; a drag's place goes back over it. Rows that
    // came or went meanwhile moved every place, so the range's own rows show instead.
    if (held || isLed) {
      const isMoved = was.period !== period
      layers.show(isMoved ? { start: restStart, end: restEnd } : from, direction)
      return
    }
    drag.current?.end()
    drag.current = null
    const to = { start, end }
    const atOnce =
      was.count === 0 ||
      was.direction !== direction ||
      sameSpan(from, to) ||
      !root.current?.closest('[data-mounted]')
    if (atOnce) {
      layers.show(to, direction, true)
      return
    }
    return moves.follow(
      'layout',
      (progress, done) => layers.show(spanBetween(from, to, progress), direction, done),
      1,
    ).stop
  }, [
    ranged,
    start,
    end,
    restStart,
    restEnd,
    count,
    period,
    held,
    isLed,
    direction,
    layers,
    moves,
    root,
  ])
  useLayoutEffect(() => {
    if (!leading) return
    const from = layers.drawn()
    let caughtUp = 0
    const draw = () =>
      layers.show(spanBetween(from, leading.layers.drawn(), caughtUp), direction)
    const stop = leading.layers.follow(draw)
    const catchUp = moves.follow(
      'layout',
      (progress) => {
        caughtUp = progress
        draw()
      },
      1,
    )
    return () => {
      stop()
      catchUp.stop()
    }
  }, [leading, direction, layers, moves])
  useEffect(() => () => drag.current?.end(), [])

  // The range asked for that no render has shown yet, so a drag asks for each once.
  const asked = useRef<{ range: ChartRange } | null>(null)
  // The range a drag, a press or a key asked for last, until it ends.
  const changed = useRef<{ range: ChartRange } | null>(null)
  const [ended, countEnd] = useReducer((times: number) => times + 1, 0)
  useEffect(() => {
    if (asked.current && sameRange(asked.current.range, value)) asked.current = null
  }, [value])
  useEffect(() => {
    asked.current = null
  }, [ended])

  if (!ranged) return null
  const set = (range: ChartRange, details: ChangeDetails) => {
    if (sameRange(range, value) && asked.current === null) return true
    setValue(range, details)
    if (isCanceled(details)) return false
    asked.current = { range }
    changed.current = { range }
    return true
  }
  return {
    layer: layers.layer,
    drawn: layers.drawn,
    follow: layers.follow,
    range: value,
    stops,
    edges,
    least,
    held,
    settled: heldFrom ?? view,
    moving,
    now: () => ({
      range: asked.current ? asked.current.range : value,
      span: layers.drawn(),
    }),
    hold: (span, details) => {
      const kept = keptSpan(span)
      const running = (drag.current ??= createRangeDrag(layers))
      setHeldFrom((from) => from ?? view)
      layers.show(kept, direction)
      startTransition(() => {
        const rows = nearestRows(kept, edges, least)
        const range = rangeOfRows(rows, stops)
        if (held && asked.current && sameRange(range, asked.current.range)) return
        if (range)
          askedBy.set(range, { drag: running, period, rest: viewOf(rows, edges) })
        set(range, details)
      })
    },
    release: (details) => {
      const done = changed.current
      changed.current = null
      startTransition(() => {
        setHeldFrom(null)
        countEnd()
      })
      if (details && done) onRangeCommit?.(done.range, details)
    },
    set,
  }
}

function sameRange(a: ChartRange, b: ChartRange) {
  return a === b || (a?.from === b?.from && a?.to === b?.to)
}

/** How far past the plot's sides a layer shows, for what stands on its edge. */
const reaches = {
  /** Not at all: a line, an area or a bar is cut at the plot's edge, but for half a stroke of the whole period's own ends. */
  plot: 'inset-x-0 data-whole:-inset-x-(--chart-side-room) data-whole:px-(--chart-side-room)',
  /** By the room the frame keeps there (`chartSideRoomClassName`): none on a Bar chart. */
  room: '-inset-x-(--chart-side-room) px-(--chart-side-room)',
}

/**
 * Holds a label at `place` along the whole period inside the plot while its
 * place is in view: centred on it, or against the edge it is near. Once its
 * place has gone past the edge, the label goes after it. For an element in a
 * layer with `pins`, around the label or the label itself, which takes
 * `pinnedClassName`. Each has a variable of its own, so a drag restyles only
 * the labels in view.
 */
function pinnedAt(place: number, view: ViewSpan, direction: ReadingDirection) {
  return {
    'data-pin': place,
    style: { '--pin': pinOf(place, view, direction) } as CSSProperties,
  }
}

const pinnedClassName =
  '[translate:clamp(-100%,clamp(-100cqw*var(--pin),-50%,100cqw*(1-var(--pin))-100%),0%)_0]'

/**
 * The first and last row a move can show: those in view, and those the
 * moves still running began on or pass on their way. A drag takes x along at
 * once, so while one holds the range that is the view before alone. A mark
 * past them changes at once, unseen, so a chart of hundreds of rows never
 * starts a transition on each when its value axis fits anew.
 */
function useRowsMoving(
  { first, last }: RowSpan,
  { ranged, held, moves }: { ranged: boolean; held: boolean; moves: ChartMoves },
): RowSpan {
  const [seen, setSeen] = useState({ view: { first, last }, moving: { first, last } })
  const { view, moving } = seen
  if (!sameRows(view, { first, last })) {
    const from = held ? view : moving
    setSeen({
      view: { first, last },
      moving: { first: Math.min(first, from.first), last: Math.max(last, from.last) },
    })
  }
  useEffect(() => {
    if (!ranged) return
    return moves.follow(
      'layout',
      (_, done) => {
        if (!done) return
        startTransition(() =>
          setSeen((was) =>
            sameRows(was.moving, was.view) ? was : { view: was.view, moving: was.view },
          ),
        )
      },
      1,
    ).stop
  }, [ranged, first, last, moves])
  return moving
}

function sameRows(a: RowSpan, b: RowSpan) {
  return a.first === b.first && a.last === b.last
}

/** Whether a mark at `stop` is out of sight of every move, so it takes a new shape at once; never one on a chart with no range, or one leaving. */
function isStill(
  range: Pick<ChartRangeState, 'moving'> | null,
  { index, leaving }: { index: number; leaving: boolean },
): boolean {
  if (!range || leaving) return false
  return index < range.moving.first || index > range.moving.last
}

/**
 * A layer placed by x, on a chart that shows a range of its rows: as long as
 * the whole period needs, cut at the plot's sides and as far past them as
 * `reach` says. What stands along the period is placed in percent, which a
 * drag moves with no transition starting again; `cqw` still measures the
 * plot, so the layer is no size container. With `pins`, its labels hold
 * themselves inside the plot (`pinnedAt`). Its children as they are on a
 * chart with no range.
 */
function ChartRangeLayer({
  frame: { range, view },
  direction,
  reach = 'plot',
  pins = false,
  className,
  children,
}: {
  frame: Pick<ChartFrame, 'range' | 'view'>
  direction: ReadingDirection
  reach?: keyof typeof reaches
  /** Whether labels in it are `pinnedAt` places. */
  pins?: boolean
  className?: string
  children: ReactNode
}) {
  if (!range) return children
  const { layer } = range
  return (
    <div
      data-slot='chart-range-layer'
      data-whole={isWhole(view) ? '' : undefined}
      className={cn('absolute inset-y-0 overflow-x-clip', reaches[reach], className)}
    >
      <div
        ref={layer}
        data-pins={pins ? '' : undefined}
        className='relative h-full'
        style={layerStyle(view, direction, true)}
      >
        {children}
      </div>
    </div>
  )
}

export {
  chartRangeKeys,
  ChartRangeLayer,
  type ChartRangeProps,
  type ChartRangeState,
  isStill,
  pinnedAt,
  pinnedClassName,
  useChartRange,
  useRangeValue,
  useRowsMoving,
}
