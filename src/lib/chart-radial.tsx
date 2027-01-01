'use client'

import type { ChartAnchor } from '@/lib/chart-root'
import { arc as d3Arc } from 'd3-shape'
import { type ComponentProps, type CSSProperties, memo, type Ref } from 'react'

import { cn } from '@/lib/utils'

/*
 * What the charts drawn round a centre share, on the chart core: the Donut
 * chart's rings and the Radar chart's axes. Places are turns, fractions of a
 * whole turn clockwise from the top, so a part moves by turning, and every
 * label round the edge stands upright on the same transform.
 */

/** A slice's place on the ring, as fractions of a turn clockwise from the top. */
interface Slice {
  start: number
  size: number
}

/** A ring's edges, in px from the centre. */
interface RingBand {
  inner: number
  outer: number
}

/** How far past the ring, in px, the pointer still finds a slice. */
const PICK_SLACK = 8

/** A label's line past the ring: the gap before it and its length, then the gap before the text, in px. */
const LEADER = { gap: 3, length: 10, text: 4 } as const

/** A line of the chart's text, in px. */
const TEXT_HEIGHT = 16

/**
 * Each value's slice of the ring, in order clockwise from the top, as
 * fractions of a turn. A value above zero takes at least `least` of the turn,
 * taken from the others in proportion, so it shows and can be pointed at.
 * With nothing to share, every slice is empty at the top.
 */
function ringSlices(values: readonly number[], least = 0): Slice[] {
  const positive = values.map((value) => Math.max(0, value))
  const count = positive.filter((value) => value > 0).length
  const floor = count === 0 ? 0 : Math.min(least, 1 / count)
  // The values held at the floor: each pass adds those the rest's shares leave below it.
  const held = new Set<number>()
  const sizesWith = () => {
    const free = 1 - held.size * floor
    const rest = positive.reduce(
      (sum, value, at) => (held.has(at) ? sum : sum + value),
      0,
    )
    return positive.map((value, at) =>
      value === 0 ? 0 : held.has(at) ? floor : rest === 0 ? 0 : (value / rest) * free,
    )
  }
  let sizes = sizesWith()
  for (;;) {
    const below = sizes.flatMap((size, at) =>
      positive[at]! > 0 && !held.has(at) && size < floor ? [at] : [],
    )
    if (below.length === 0) break
    for (const at of below) held.add(at)
    sizes = sizesWith()
  }
  let start = 0
  return sizes.map((size) => {
    const slice = { start, size }
    start += size
    return slice
  })
}

/**
 * The rings' bands, outermost first: the room from `inner` to `outer` px
 * shared evenly by `count` rings, `gap` px apart. A gap never takes more
 * than a fifth of a ring's room, so thin rings stay rings.
 */
function ringBands(outer: number, inner: number, count: number, gap: number): RingBand[] {
  const rings = Math.max(1, count)
  const room = Math.max(0, outer - inner)
  const between = rings === 1 ? 0 : Math.min(gap, room / rings / 5)
  const thickness = (room - between * (rings - 1)) / rings
  return Array.from({ length: rings }, (_, at) => {
    const edge = outer - at * (thickness + between)
    return { outer: edge, inner: Math.max(0, edge - thickness) }
  })
}

/** Where a slice that leaves from place `at` folds to: the start of the slice now there, or the end. */
function foldPoint(slices: readonly Slice[], at: number) {
  const next = slices[at]
  if (next) return next.start
  const last = slices.at(-1)
  return last ? last.start + last.size : 0
}

/**
 * The ring a point `distance` px from the centre is on, or nearest to while
 * it is close, by its place among `rings`, outermost first; null past them
 * or in the hole.
 */
function nearestRing(distance: number, rings: readonly RingBand[]): number | null {
  const outermost = rings[0]
  const innermost = rings.at(-1)
  if (!outermost || !innermost || outermost.outer <= 0) return null
  if (distance > outermost.outer + PICK_SLACK) return null
  if (innermost.inner > 0 && distance < innermost.inner - PICK_SLACK) return null
  const away = (band: RingBand) =>
    Math.max(0, band.inner - distance, distance - band.outer)
  // A ring with no room, such as one leaving, is never found.
  let near: number | null = null
  rings.forEach((band, at) => {
    if (band.outer <= band.inner) return
    if (near === null || away(band) < away(rings[near]!)) near = at
  })
  return near
}

/**
 * The slice under a point `x` across and `y` down from the centre, in px, by
 * its place in the data: the ring the point is on, or nearest to while it is
 * close, then the slice its angle falls in.
 */
function sliceAt(
  x: number,
  y: number,
  rings: readonly (RingBand & { slices: readonly Slice[] })[],
): number | null {
  const near = nearestRing(Math.hypot(x, y), rings)
  if (near === null) return null
  const turn = turnOf(x, y)
  const at = rings[near]!.slices.findIndex(
    (slice) => slice.size > 0 && turn >= slice.start && turn < slice.start + slice.size,
  )
  return at === -1 ? null : at
}

/**
 * Where an arc runs: from `start`, `size` round, clockwise, as fractions of
 * a turn from the top. A whole circle has a size of 1.
 */
interface Sweep {
  start: number
  size: number
}

/**
 * The arc from `startAngle` to `endAngle`, in degrees clockwise from the
 * top. One that runs backwards, or further than a turn, is held to none or
 * one.
 */
function sweepOf(startAngle: number, endAngle: number): Sweep {
  const size = Math.min(1, Math.max(0, (endAngle - startAngle) / 360))
  return { start: (((startAngle / 360) % 1) + 1) % 1, size }
}

/** How far round `turn` is from the sweep's start, clockwise, from 0 to under 1. */
function turnIntoSweep(turn: number, sweep: Sweep) {
  return (((turn - sweep.start) % 1) + 1) % 1
}

/** Whether `turn` lies on the arc. */
function withinSweep(turn: number, sweep: Sweep) {
  return sweep.size >= 1 || turnIntoSweep(turn, sweep) <= sweep.size + 1e-9
}

/**
 * The ring under a point `x` across and `y` down from the centre, in px, by
 * its place among `rings`: the one it is on or nearest, wherever along the
 * arc, value or track, so a ring with little value is as easy to point at.
 */
function ringAt(
  x: number,
  y: number,
  rings: readonly RingBand[],
  sweep: Sweep,
): number | null {
  if (!withinSweep(turnOf(x, y), sweep)) return null
  return nearestRing(Math.hypot(x, y), rings)
}

/**
 * What a round chart has to fit in its plot: a point at `x` across and `y`
 * down from the centre, as fractions of the radius, and the px it needs
 * round it, such as a line of text below.
 */
interface RoundMark {
  x: number
  y: number
  left?: number
  right?: number
  up?: number
  down?: number
}

/**
 * The marks that hold an arc `sweep` with a hole of `inner`, as a share of
 * the radius: its ends, inside and out, each side of the circle it passes,
 * and the centre, where its centre's words sit.
 */
function sweepMarks(sweep: Sweep, inner: number): RoundMark[] {
  const at = (turn: number, radius: number): RoundMark => ({
    x: radius * Math.sin(turn * Math.PI * 2),
    y: -radius * Math.cos(turn * Math.PI * 2),
  })
  const marks: RoundMark[] = [{ x: 0, y: 0 }]
  for (const side of [0, 0.25, 0.5, 0.75]) {
    if (withinSweep(side, sweep)) marks.push(at(side, 1))
  }
  const end = sweep.start + sweep.size
  for (const turn of [sweep.start, end]) marks.push(at(turn, 1), at(turn, inner))
  return marks
}

/** How far a set of marks reaches along one axis, in px, at a radius of `radius` px. */
function reachOf(
  marks: readonly RoundMark[],
  radius: number,
  axis: 'x' | 'y',
): { low: number; high: number } {
  let low = Infinity
  let high = -Infinity
  for (const mark of marks) {
    const place = mark[axis] * radius
    low = Math.min(low, place - ((axis === 'x' ? mark.left : mark.up) ?? 0))
    high = Math.max(high, place + ((axis === 'x' ? mark.right : mark.down) ?? 0))
  }
  return { low, high }
}

/**
 * The largest radius at which `marks` fit a plot `width` by `height` px, in
 * whole px, and where the centre sits, in px from the plot's top left, so
 * that what they reach is centred in the plot both ways.
 */
function fitRound(
  width: number,
  height: number,
  marks: readonly RoundMark[],
): { radius: number; x: number; y: number } {
  const fits = (radius: number) => {
    const across = reachOf(marks, radius, 'x')
    const down = reachOf(marks, radius, 'y')
    return across.high - across.low <= width && down.high - down.low <= height
  }
  let low = 0
  let high = Math.max(width, height)
  if (marks.length === 0 || !fits(0)) high = 0
  // What the marks reach grows steadily with the radius, so halving finds the largest that fits.
  for (let step = 0; step < 40 && high - low > 0.01; step++) {
    const middle = (low + high) / 2
    if (fits(middle)) low = middle
    else high = middle
  }
  const radius = Math.max(0, Math.floor(low * 2) / 2 - 0.5)
  const across = reachOf(marks, radius, 'x')
  const down = reachOf(marks, radius, 'y')
  return {
    radius,
    x: (width - (across.high - across.low)) / 2 - across.low,
    y: (height - (down.high - down.low)) / 2 - down.low,
  }
}

/**
 * The rings' bands, outermost first, as `ringBands` shares them among the
 * rings `present`; a ring that isn't present, such as one leaving, takes no
 * room where it sits, at the edge between its neighbours, so it thins to
 * nothing there while the rest take its room.
 */
function ringBandsOf(
  outer: number,
  inner: number,
  present: readonly boolean[],
  gap: number,
): RingBand[] {
  const shared = ringBands(outer, inner, present.filter(Boolean).length, gap)
  let next = 0
  return present.map((here) => {
    if (here) return shared[next++]!
    const edge = shared[next - 1]?.inner ?? shared[next]?.outer ?? outer
    return { inner: edge, outer: edge }
  })
}

/** How far round a point is from the top, clockwise, as a fraction of a turn. */
function turnOf(x: number, y: number) {
  const turn = Math.atan2(x, -y) / (Math.PI * 2)
  return turn < 0 ? turn + 1 : turn
}

/**
 * What the tooltip of `arc`, in px round `centre`, opens from: its outer edge
 * at `turn`, on the side away from the centre, down or up to the arc's far
 * edge, which it clears where that side has no room. The centre is the
 * plot's, unless it is given in px.
 */
function arcAnchor(
  turn: number,
  arc: ArcBox,
  width: number,
  height: number,
  centre = { x: width / 2, y: height / 2 },
): ChartAnchor {
  const angle = turn * Math.PI * 2
  const x = (centre.x + arc.outer * Math.sin(angle)) / width
  const y = centre.y - arc.outer * Math.cos(angle)
  const side = tooltipSide(turn)
  const heights = arcHeights(arc).map((up) => centre.y - up)
  const top = side === 'top' ? y : Math.min(y, ...heights)
  const bottom = side === 'bottom' ? y : Math.max(y, ...heights)
  return {
    x,
    y: top / height,
    width: 0,
    height: (bottom - top) / height,
    side,
  }
}

/** How far above the centre an arc's corners are, and its edge where it passes the top or the bottom, in px. */
function arcHeights({ start, end, inner, outer }: ArcBox): number[] {
  const heights = [start, end].flatMap((turn) => {
    const up = Math.cos(turn * Math.PI * 2)
    return [inner * up, outer * up]
  })
  if (Math.floor(end) >= start) heights.push(outer)
  if (Math.floor(end - 0.5) + 0.5 >= start) heights.push(-outer)
  return heights
}

/**
 * The side a tooltip opens on at `turn`: above the top half and below the
 * bottom half, never beside the centre, where a tooltip that doesn't fit
 * would flip across it.
 */
function tooltipSide(turn: number): 'top' | 'bottom' {
  return turn >= 0.25 && turn < 0.75 ? 'bottom' : 'top'
}

/** A dash along a circle, in px: its length and the offset that starts it where it belongs. */
interface SliceDash {
  dash: string
  offset: number
  /** The slice has nothing to draw, so it shows nothing rather than a hairline. */
  empty: boolean
}

/**
 * A slice as a dash along a circle `circumference` px round that starts at
 * the top: its length, and an offset that is never negative, as Safari
 * misplaces a negative one. Slices meet end to end; the gaps between them are
 * cut out by the ring's mask. The dash repeats a px later than the circle
 * ends, so a browser that measures the circle a little longer never draws a
 * slice a second time.
 */
function sliceDash(slice: Slice, circumference: number, alone: boolean): SliceDash {
  const period = circumference + 1
  const length = slice.size * circumference
  // Never a dash of nothing, which Safari draws as a hairline; a whole ring, the whole period,
  // so it has no seam.
  const drawn =
    alone && slice.size > 0 ? period : Math.max(0.01, Math.min(length, circumference))
  return {
    dash: `${round(drawn)} ${round(period - drawn)}`,
    offset: round(period - slice.start * circumference),
    empty: length === 0,
  }
}

function round(value: number) {
  return Math.round(value * 100) / 100
}

/** A box in px from the centre. */
interface RadialBox {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * A label's box round the edge, in px from the centre: its point sits
 * `radius` out, `turn` round, and the box `width` by `height` px sits
 * against that point, away from the centre, as `RadialLabel` places it.
 */
function labelBoxAt(
  turn: number,
  radius: number,
  width: number,
  height = TEXT_HEIGHT,
): RadialBox {
  const angle = turn * Math.PI * 2
  const sin = Math.sin(angle)
  const cos = Math.cos(angle)
  const x = radius * sin + (sin * width) / 2
  const y = -radius * cos - (cos * height) / 2
  return {
    left: x - width / 2,
    right: x + width / 2,
    top: y - height / 2,
    bottom: y + height / 2,
  }
}

/**
 * The room outside labels take past the ring, in px, in a plot `width` by
 * `height` px whose widest label is `widest` px: a line of text above and
 * below, and the widest beside, each past its line.
 */
function outsideRoom(width: number, height: number, widest: number) {
  if (width === 0 || height === 0) return 0
  const past = LEADER.gap + LEADER.length + LEADER.text
  const half = Math.min(width, height) / 2 - 0.5
  const edge = Math.min(width / 2 - past - widest, height / 2 - past - TEXT_HEIGHT)
  return Math.ceil(Math.max(0, half - Math.max(0, edge)))
}

/** A label to place round the edge: where it is, and its size in px. */
interface EdgeLabel {
  turn: number
  width: number
  height: number
}

/**
 * The room labels round the edge take, in px inward from the largest circle
 * a plot `width` by `height` px holds, so that each label, `gap` px past the
 * edge at its own turn, stays inside the plot: the labels at the sides hold
 * the edge in by their widths, those at the top and bottom by their heights.
 */
function edgeRoom(
  width: number,
  height: number,
  labels: readonly EdgeLabel[],
  gap: number,
) {
  if (width === 0 || height === 0) return 0
  const half = Math.min(width, height) / 2 - 0.5
  let radius = half
  for (const label of labels) {
    const angle = label.turn * Math.PI * 2
    const sin = Math.abs(Math.sin(angle))
    const cos = Math.abs(Math.cos(angle))
    // How far out its point may sit before the box, against it, crosses a side.
    if (sin > 1e-9) {
      radius = Math.min(radius, (width / 2 - (label.width * (1 + sin)) / 2) / sin - gap)
    }
    if (cos > 1e-9) {
      radius = Math.min(radius, (height / 2 - (label.height * (1 + cos)) / 2) / cos - gap)
    }
  }
  return Math.ceil(Math.max(0, half - Math.max(0, radius)))
}

/** Whether a label's box stands clear of every box in `placed`, with a little room across. */
function standsClear(box: RadialBox, placed: readonly RadialBox[]) {
  return placed.every(
    (other) =>
      box.right + 2 <= other.left ||
      box.left - 2 >= other.right ||
      box.bottom <= other.top ||
      box.top >= other.bottom,
  )
}

/**
 * Which outside labels show, by place: each slice with a share, unless its
 * box `widths` wide would overlap that of a bigger slice that shows. Labels
 * end `radius` px from the centre.
 */
function outsideLabelsShown(
  slices: readonly Slice[],
  widths: readonly number[],
  radius: number,
): boolean[] {
  const shown = slices.map(() => false)
  const placed: RadialBox[] = []
  const order = slices
    .map((slice, at) => ({ slice, at }))
    .filter(({ slice }) => slice.size > 0)
    .sort((a, b) => b.slice.size - a.slice.size)
  for (const { slice, at } of order) {
    const box = labelBoxAt(slice.start + slice.size / 2, radius, widths[at] ?? 0)
    if (!standsClear(box, placed)) continue
    placed.push(box)
    shown[at] = true
  }
  return shown
}

/**
 * Whether a label `width` px wide fits on its slice, centred `radius` px
 * out on a ring `thickness` px thick: the upright box, measured across the
 * ring and along it, with a little room to spare.
 */
function insideLabelFits(
  slice: Slice,
  width: number,
  radius: number,
  thickness: number,
  gap: number,
) {
  if (slice.size <= 0) return false
  const angle = (slice.start + slice.size / 2) * Math.PI * 2
  const sin = Math.abs(Math.sin(angle))
  const cos = Math.abs(Math.cos(angle))
  const across = width * sin + TEXT_HEIGHT * cos
  const along = width * cos + TEXT_HEIGHT * sin
  const chord = 2 * radius * Math.sin(Math.min(Math.PI / 2, slice.size * Math.PI)) - gap
  // A slice over half the ring is wide enough wherever the label sits along it.
  const room = slice.size >= 0.5 ? Infinity : chord
  return across + 4 <= thickness && along + 6 <= room
}

/**
 * A label round the centre, turned to `turn` and stood back upright, so it
 * travels round with what it names: against its point, away from the
 * centre, or with `centred`, centred on it. With `edge`, a short line leads
 * to it from that far out. Memoised, as what it names is.
 */
const RadialLabel = memo(function RadialLabel({
  turn,
  radius,
  stretch,
  edge = null,
  centred = false,
  shown,
  className,
  style,
  ref,
  ...props
}: Omit<ComponentProps<'span'>, 'ref'> & {
  turn: number
  radius: number
  /** Before the plot is measured, one over the stand-in's shorter side, which `radius` is in; else null. */
  stretch: number | null
  /** How far out the line before it starts, in px; null for no line. */
  edge?: number | null
  /** Centred on its point, as a label on its slice is, rather than against it. */
  centred?: boolean
  shown: boolean
  ref?: Ref<HTMLSpanElement>
}) {
  const angle = turn * Math.PI * 2
  return (
    <div
      className={cn(
        'absolute top-1/2 left-1/2 size-0 transition-none duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) group-data-mounted/chart:transition-[opacity]',
        !shown && 'opacity-0',
      )}
      style={
        {
          '--label-turn': `${round(turn * 360)}deg`,
          '--label-out':
            stretch === null
              ? `${-round(radius)}px`
              : `calc(min(100cqw, 100cqh) * ${-round(radius * stretch * 100) / 100})`,
        } as CSSProperties
      }
    >
      {edge !== null && (
        <div className='absolute size-0 [rotate:var(--label-turn)] transition-none duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:group-data-mounted/chart:transition-none group-data-mounted/chart:transition-[rotate]'>
          <span
            className='bg-muted-foreground/60 absolute left-0 w-px -translate-x-1/2 forced-colors:bg-[CanvasText]'
            style={{ bottom: round(edge + LEADER.gap), height: LEADER.length }}
          />
        </div>
      )}
      {/*
       * Out along its turn and turned back as far, in one transform, so both turns move in
       * step and the text stays upright all the way round.
       */}
      <div className='absolute size-0 [transform:rotate(var(--label-turn))_translateY(var(--label-out))_rotate(calc(var(--label-turn)*-1))] transition-none duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:group-data-mounted/chart:transition-none group-data-mounted/chart:transition-[transform]'>
        <span
          ref={ref}
          dir='auto'
          className={cn(
            'absolute top-0 left-0 transition-none duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] group-data-mounted/chart:transition-[color,translate] motion-reduce:group-data-mounted/chart:transition-[color]',
            className,
          )}
          style={{
            // Against its point and away from the centre, or centred on it.
            translate: centred
              ? '-50% -50%'
              : `calc(-50% + ${round(Math.sin(angle) * 50)}%) calc(-50% - ${round(Math.cos(angle) * 50)}%)`,
            ...style,
          }}
          {...props}
        />
      </div>
    </div>
  )
})

/*
 * Arcs: the rings of a chart of a tree round a centre, such as a sunburst's,
 * each arc a place as fractions (`ArcPlace` in `chart-tiles`) drawn in px
 * between the hole and the edge.
 */

/** Where an arc sits, as fractions: of a turn clockwise from the top, and of the room from the hole to the edge. */
interface ArcFractions {
  start: number
  end: number
  inner: number
  outer: number
}

/** The rings' room in px: the hole's radius and the edge's. */
interface RingRoom {
  hole: number
  edge: number
}

/** An arc's edges in px from the centre, and its turns. */
interface ArcBox {
  start: number
  end: number
  inner: number
  outer: number
}

/** The room between two arcs, and between two rings, in px, as between a donut's slices. */
const ARC_GAP = 2

/**
 * An arc's edges in px: its fractions of the room from the hole to the edge,
 * each side that meets another ring half a gap in, so rings sit `ARC_GAP`
 * apart while the edge and a centre with no hole stay flush.
 */
function arcBox(place: ArcFractions, room: RingRoom): ArcBox {
  const across = Math.max(0, room.edge - room.hole)
  const half = ARC_GAP / 2
  const inner =
    room.hole + place.inner * across + (place.inner > 0 || room.hole > 0 ? half : 0)
  const outer = room.hole + place.outer * across - (place.outer < 1 ? half : 0)
  return {
    start: place.start,
    end: place.end,
    inner,
    outer: Math.max(inner, outer),
  }
}

/**
 * An arc's path round a centre at 0, 0, by d3's arc: `ARC_GAP` px between
 * it and the arcs beside it, as wide at the hole as at the edge, and a
 * whole turn drawn as a ring with no seam. Empty for an arc with no room.
 */
function arcPath(place: ArcFractions, room: RingRoom): string {
  const box = arcBox(place, room)
  if (box.end - box.start <= 1e-6 || box.outer - box.inner <= 1e-3) return ''
  const turn = Math.PI * 2
  const pad = room.edge > 0 ? ARC_GAP / room.edge : 0
  return (
    d3Arc<ArcBox>()
      .innerRadius(box.inner)
      .outerRadius(box.outer)
      .startAngle(box.start * turn)
      .endAngle(box.end * turn)
      // A gap as wide everywhere: the pad's angle at the edge, held to its px at every radius.
      .padRadius(room.edge)
      .padAngle(pad)
      .digits(2)(box) ?? ''
  )
}

/** What a point is on: an arc, by its place among `arcs`, the hole, or nothing. */
type ArcHit = { kind: 'arc'; index: number } | { kind: 'hole' } | null

/**
 * What sits under a point `x` across and `y` down from the centre, in px:
 * the hole, or the arc its angle falls in on the ring it is on, or nearest
 * to within `PICK_SLACK` px, so the gaps between rings and just past the
 * edge still find one.
 */
function arcAt(
  x: number,
  y: number,
  arcs: readonly ArcFractions[],
  room: RingRoom,
): ArcHit {
  const distance = Math.hypot(x, y)
  if (room.edge <= 0 || distance > room.edge + PICK_SLACK) return null
  if (room.hole > 0 && distance < room.hole) return { kind: 'hole' }
  const turn = turnOf(x, y)
  let best: number | null = null
  let nearest = PICK_SLACK
  for (const [at, place] of arcs.entries()) {
    if (place.end - place.start <= 0 || turn < place.start || turn >= place.end) continue
    const box = arcBox(place, room)
    if (box.outer <= box.inner) continue
    const away = Math.max(0, box.inner - distance, distance - box.outer)
    if (away <= nearest) {
      best = at
      nearest = away
    }
  }
  return best === null ? null : { kind: 'arc', index: best }
}

/** How a label lies on its arc: along it, across the ring, or not at all. */
type ArcLabelFit = 'along' | 'across' | 'none'

/** The room a label keeps from its arc's edges, in px. */
const ARC_LABEL_PADDING = 4

/** A label's height on an arc, in px: a line of the chart's small text. */
const ARC_LABEL_HEIGHT = 12

/**
 * How a label `width` px wide lies on an arc, centred on its middle: along
 * the arc when the arc is at least as long there as the ring is thick, else
 * across the ring, and the other way when that one doesn't fit; or not at
 * all, never cut short. Along the arc, it stays inside the ring at its ends
 * and its middle; across, inside the ring's thickness and the arc's width
 * where it starts.
 */
function arcLabelFit(box: ArcBox, width: number): ArcLabelFit {
  const thickness = box.outer - box.inner
  const middle = (box.inner + box.outer) / 2
  const half = (box.end - box.start) * Math.PI
  // The angle each side of the middle the arc has, less the gap beside it.
  const room = Math.min(Math.PI, half) - (middle > 0 ? ARC_GAP / 2 / middle : 0)
  if (width <= 0 || thickness <= 0 || room <= 0) return 'none'
  const pad = ARC_LABEL_PADDING
  const line = ARC_LABEL_HEIGHT
  const along = () => {
    const low = middle - line / 2
    if (low < box.inner + pad) return false
    if (Math.hypot(width / 2, middle + line / 2) > box.outer - pad) return false
    return Math.atan2(width / 2 + pad, low) <= room
  }
  const across = () => {
    if (width + pad * 2 > thickness) return false
    const foot = box.inner + pad
    return foot * Math.sin(Math.min(room, Math.PI / 2)) >= line / 2 + 1
  }
  const order: ArcLabelFit[] =
    room * 2 * middle >= thickness ? ['along', 'across'] : ['across', 'along']
  for (const way of order) if (way === 'along' ? along() : across()) return way
  return 'none'
}

/**
 * How far a label on an arc whose middle is `turn` round turns past the
 * arc's own direction, in degrees, so it reads upright: along the arc it
 * flips on the bottom half, and across the ring a quarter back, flipping on
 * the left half.
 */
function arcLabelSpin(fit: Exclude<ArcLabelFit, 'none'>, turn: number): number {
  const at = ((turn % 1) + 1) % 1
  if (fit === 'along') return at > 0.25 && at < 0.75 ? 180 : 0
  return at > 0.5 ? 90 : -90
}

/**
 * The SVG transform that puts a label on an arc's middle, `turn` round and
 * `radius` px out from the centre at 0, 0, turned `spin` degrees past the
 * arc's own direction.
 */
function arcLabelTransform(turn: number, radius: number, spin: number): string {
  return `rotate(${round(turn * 360)}) translate(0 ${-round(radius)}) rotate(${round(spin)})`
}

export {
  ARC_GAP,
  type ArcBox,
  arcAt,
  arcBox,
  type ArcFractions,
  type ArcHit,
  type ArcLabelFit,
  arcLabelFit,
  arcLabelSpin,
  arcLabelTransform,
  arcPath,
  type RingRoom,
  edgeRoom,
  fitRound,
  ringAt,
  ringBandsOf,
  type RoundMark,
  type Sweep,
  sweepMarks,
  sweepOf,
  turnIntoSweep,
  withinSweep,
  type EdgeLabel,
  foldPoint,
  insideLabelFits,
  labelBoxAt,
  LEADER,
  arcAnchor,
  outsideLabelsShown,
  outsideRoom,
  type RadialBox,
  RadialLabel,
  ringBands,
  type RingBand,
  ringSlices,
  round,
  type Slice,
  sliceAt,
  sliceDash,
  type SliceDash,
  standsClear,
  TEXT_HEIGHT,
  tooltipSide,
  turnOf,
}
