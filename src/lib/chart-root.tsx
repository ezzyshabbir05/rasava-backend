'use client'

import { AnimatedNumber } from '@/components/kino/animated-number'
import { Button, buttonVariants } from '@/components/kino/button'
import { announce } from '@/lib/announce'
import {
  type ChartAgentMoves,
  chart as chartPrimitive,
  stillChart,
} from '@/lib/chart-agent'
import { chartColor, ruleColor, seriesVariable } from '@/lib/chart-colour'
import {
  type ChartConfig,
  type ChartDatum,
  type ChartPattern,
  labelLength,
  type ReadingDirection,
} from '@/lib/chart-math'
import {
  type ChartStatus,
  type ChartTable,
  type ChartTarget,
  durationOf,
  leavingAfter,
  moveTiming,
  resolveFocus,
  sameTarget,
  targetKey,
  travelOf,
} from '@/lib/chart-state'
import { useControllable } from '@/lib/controllable'
import { CutTooltip } from '@/lib/cut'
import { useSize } from '@/lib/element-size'
import {
  GlideContent,
  tooltipBoxClassName,
  tooltipLabelClassName,
  TooltipSurface,
} from '@/lib/glide'
import { numberFormatter } from '@/lib/number-format'
import { POPUP_COLLISION_PADDING } from '@/lib/popup'
import { reducesMotion } from '@/lib/reduce-motion'
import { markMounted, mergeRefs, useEntered } from '@/lib/refs'
import { FOLLOWS_TRANSITION, holdResizing } from '@/lib/resize'
import { revealBehavior, revealBy } from '@/lib/scroll'
import { Swap } from '@/lib/swap'
import { isRTL } from '@ui-sdk/core'
import { type PartProps, usePart, usePrimitive } from '@ui-sdk/react/primitive'
import { Toggle as TogglePrimitive } from '@ui-sdk/react/toggle'
import {
  createTooltipController,
  TooltipContent as TooltipContentPrimitive,
  type TooltipController,
  TooltipTrigger as TooltipTriggerPrimitive,
} from '@ui-sdk/react/tooltip'
import {
  type ComponentProps,
  createContext,
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'

import { cn } from '@/lib/utils'

/*
 * The root every chart sits on, whatever its shape: its series and their
 * colours, what is hidden and brought forward, its status and its words,
 * the figure and its plot, the one tooltip, the data table, what a screen
 * reader hears, the focus and the moves. It knows nothing about categories,
 * bands or axes: each family of charts hands it a reader (`ChartReader`)
 * that answers for its own marks.
 */

/** A point of the plot under the pointer, in px from its top left, and the plot's size. */
interface PlotPoint {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The box of the mark a tooltip opens from, as fractions of the plot from its
 * top left, and the side it opens on. One with no room there opens on the
 * other side of the box, so it never covers the mark. A box with no height
 * is level with its mark's middle, and clear of it at its two ends alone.
 */
interface ChartAnchor {
  x: number
  y: number
  width: number
  height: number
  side: 'top' | 'bottom' | 'left' | 'right' | 'inline-start' | 'inline-end'
}

/** One thing a chart's API counts and hands back: a category, a tile, a slice, a flow. */
interface ChartItem {
  key: string
  /** As the data has it: the category, or a tile's or a node's name. */
  value: unknown
  /** Its row of your data, or null where none sits: a Sankey node, the Waffle's remaining share, a heatmap cell the data leaves out, a stop only a series' own data has. */
  datum: ChartDatum | null
  /** Its place in the chart's items: what `activeIndex` counts. */
  index: number
}

/**
 * What a family of charts answers for its marks, so the root can keep the
 * focus, bring series forward and hand items back through the chart's API.
 */
interface ChartReader {
  /** Whether `target` is one of the chart's now: a stop the keys reach and the tooltip shows. */
  holds: (target: ChartTarget) => boolean
  /** The series `target` brings forward, or null. */
  lights: (target: ChartTarget) => string | null
  /** The item `target` is on, as the public API hands it back, or null. */
  item: (target: ChartTarget) => ChartItem | null
  /** Every item, in the order `activeIndex` counts. */
  items: readonly ChartTarget[]
  /** What the pointer, the keys, the tooltip and the data table read, or null on a chart they don't reach, such as the Bar list. */
  browse: ChartBrowseReader | null
}

/**
 * How the pointer and the keys move through a chart's marks, where its
 * tooltip sits and what it says, and how the chart is read out.
 */
interface ChartBrowseReader {
  /** What is under the pointer, or null for nothing. */
  targetAt: (point: PlotPoint) => ChartTarget | null
  /** Where the keys start when nothing is reached or picked yet. */
  start: ChartTarget | null
  /** Where `key` goes from `from`, or null for a key the chart doesn't take. */
  step: (from: ChartTarget, key: string) => ChartTarget | null
  /** The place of `target` among the stops, from 1, as the slider's value. */
  rank: (target: ChartTarget) => number
  /** How many stops the keys reach, as the slider's most. */
  stops: number
  /** The way the keys step, as the slider's orientation. */
  orientation: 'horizontal' | 'vertical'
  /** Where the tooltip of `target` sits, or null before the plot is measured. */
  anchor: (target: ChartTarget) => ChartAnchor | null
  /** What a screen reader hears on `target`. */
  describe: (target: ChartTarget) => string
  /** What the tooltip shows on `target`. */
  tooltip: (target: ChartTarget) => ReactNode
  table: ChartTable
  /** What opening `target` does, such as zooming into its group, or null. */
  open: (target: ChartTarget) => (() => void) | null
  /** What Escape goes back to once nothing is lit, such as zooming back out, or null. */
  back: (() => void) | null
}

/** Every word the chart says or reads out, for a chart in another language. */
interface ChartMessages {
  /** The data table's name. */
  table: string
  /** The data table's first column. */
  category: string
  /** The name of the layer that steps through the categories by keyboard. */
  browse: string
  noValue: string
  /** A value's column of the data table, when the chart has no name for its values. */
  value: string
  total: string
  /** A value's share of the whole, as a column of the data table. */
  share: string
  /** The legend's name. */
  series: string
  /** A legend toggle's name, from its series' label: the label alone by default. Beside other controls named after the same things, such as a table's rows, it tells them apart. */
  legendItem: (label: string) => string
  selected: string
  /** Said of a value that is projected, not measured. */
  forecast: string
  /** A change since the category before, such as "up 22%". */
  change: (change: number, size: string) => string
  /** A value against the most it could be, such as "86 of 120". */
  outOf: (value: string, most: string) => string
  /** The column of the data table naming the group a value is in, such as a treemap tile's. */
  group: string
  /** The whole of a chart that zooms, such as a treemap's first crumb. */
  whole: string
  /** The data table's columns for where a flow starts and where it ends, such as a Sankey's. */
  from: string
  to: string
  /** A flow from one node to another, with their names. */
  flow: (from: string, to: string) => string
  /** A share of a part, read out, such as "38% of src". */
  shareOf: (share: string, part: string) => string
  /** A row of a tooltip, or a column of the data table, for a share of a part, such as "Of src". */
  ofPart: (part: string) => string
  /** How deep a node of a tree is, read out, such as "level 2" for the parts of a top. */
  level: (depth: number) => string
  /** The way back out of a chart that zooms, with the chart's `label`, so each chart's is its own. */
  zoomPath: (label: string) => string
  /** Said once a chart that zooms shows another part of it, with the part's name. */
  zoomedTo: (name: string) => string
  /** A funnel step's share of the first step, as a row of its tooltip and a column of the data table. */
  ofFirst: string
  /** A funnel step's share of the step before. */
  ofPrevious: string
  /** How many a funnel lost since the step before. */
  droppedOff: string
  /** The data table's first column on a bridge, whose categories are steps. */
  step: string
  /** A bridge step's change, as a row of its tooltip and a column of the data table. */
  stepChange: string
  /** A bridge's total after each step, as a row of its tooltip and a column of the data table. */
  runningTotal: string
  /** What a bridge's step says after its name: its change, such as "down 120", and the running total after it. */
  bridgeStep: (change: string, total: string) => string
  /** What a bridge's total says after its name, with its value. */
  bridgeTotal: (total: string) => string
  /** The name of a range brush, with the chart's `label`, so each chart's is its own. */
  rangeOf: (label: string) => string
  /** The names of its two ends, and of the window between them. */
  rangeStart: string
  rangeEnd: string
  rangeWindow: string
  /** The name of the row of months or other stretches under it, and of each, with the rows it shows. */
  rangeJump: string
  rangeShow: (rows: string) => string
  /** A range's rows by its first and last category; dates are written as the locale writes a stretch of them. */
  rangeRows: (from: string, to: string) => string
  /** The data table's column for what the chart's parts say of its dates, such as its events. */
  notes: string
  /** The notes a tooltip leaves out past its first few. */
  moreNotes: (count: number) => string
  /** The name of the row of events over the plot, with the chart's `label`. */
  eventsOf: (label: string) => string
  /** Several events under one pin. */
  eventCount: (count: number) => string
  loading: string
  /** Said when the data arrives, with the chart's `label`. */
  loaded: (label: string) => string
  empty: string
  allHidden: string
  showAll: (count: number) => string
  error: string
  retry: string
}

const defaultMessages: ChartMessages = {
  table: 'Chart data',
  category: 'Category',
  browse: 'Values',
  noValue: 'No value',
  value: 'Value',
  total: 'Total',
  share: 'Share',
  series: 'Series',
  legendItem: (label) => label,
  selected: 'selected',
  forecast: 'forecast',
  change: (change, size) =>
    change > 0 ? `up ${size}` : change < 0 ? `down ${size}` : 'no change',
  outOf: (value, most) => `${value} of ${most}`,
  group: 'Group',
  whole: 'All',
  from: 'From',
  to: 'To',
  flow: (from, to) => `${from} to ${to}`,
  shareOf: (share, part) => `${share} of ${part}`,
  ofPart: (part) => `Of ${part}`,
  level: (depth) => `level ${depth}`,
  zoomPath: (label) => `Zoom path for ${label}`,
  zoomedTo: (name) => `Showing ${name}`,
  ofFirst: 'Of the first step',
  ofPrevious: 'Of the step before',
  droppedOff: 'Dropped off',
  step: 'Step',
  stepChange: 'Change',
  runningTotal: 'Running total',
  bridgeStep: (change, total) => `${change}, running total ${total}`,
  bridgeTotal: (total) => `${total}, total`,
  rangeOf: (label) => `Range of ${label}`,
  rangeStart: 'Range start',
  rangeEnd: 'Range end',
  rangeWindow: 'Range',
  rangeJump: 'Jump to',
  rangeShow: (rows) => `Show ${rows}`,
  rangeRows: (from, to) => `${from} to ${to}`,
  notes: 'Events',
  moreNotes: (count) => `${count} more`,
  eventsOf: (label) => `Events on ${label}`,
  eventCount: (count) => `${count} events`,
  loading: 'Loading chart',
  loaded: (label) => `${label} loaded`,
  empty: 'No data for this range',
  allHidden: 'Every series is hidden',
  showAll: (count) => `Show all ${count} series`,
  error: 'The chart couldn’t load',
  retry: 'Try again',
}

/** How values are written: Intl's number options, or a function of your own. */
type ChartFormat = Intl.NumberFormatOptions | ((value: number) => string)

/** The series' colour as a CSS value, set on the chart as `--color-<key>`. */
function seriesColor(key: string) {
  return `var(${seriesVariable(key)})`
}

/**
 * Each series' colour as `--color-<key>`, from its `color`, its `theme`, or
 * else the next of `--chart-1` to `--chart-5`, as shadcn's chart does. While
 * the chart changes size, nothing in it eases, so the bars keep up with the
 * axes.
 */
function ChartStyle({
  id,
  config,
  series,
}: {
  id: string
  config: ChartConfig
  series: readonly string[]
}) {
  const rule = (theme: 'light' | 'dark') =>
    series
      .map((key, slot) => {
        const entry = config[key]
        const color = ruleColor(entry?.theme?.[theme] ?? entry?.color) ?? chartColor(slot)
        return `${seriesVariable(key)}: ${color};`
      })
      .join(' ')
  return (
    // `hidden` keeps its rules out of the words ui-sdk's agent reads from a row the chart sits in.
    // oxlint-disable-next-line react/no-danger -- the colours are the chart's own config
    <style
      hidden
      dangerouslySetInnerHTML={{
        __html: `[data-chart='${id}'] { ${rule('light')} } .dark [data-chart='${id}'] { ${rule('dark')} } [data-chart='${id}'][data-resizing] * { transition-property: none; }`,
      }}
    />
  )
}

/**
 * The colour forced colours draw a series in, by its place: system colours
 * stand in for the chart's, the four that a browser keeps apart.
 */
const forcedSeriesColors = [
  'forced-colors:bg-[CanvasText]',
  'forced-colors:bg-[Highlight]',
  'forced-colors:bg-[LinkText]',
  'forced-colors:bg-[GrayText]',
] as const

/**
 * A series past the last system colour takes the first ones again, with
 * these lines over it, so it reads apart from the series it shares one with.
 */
const forcedLapClassName =
  // Forced colours drop a gradient, but where the mark keeps its own colours, all of them the system's.
  'forced-colors:forced-color-adjust-none forced-colors:[background-image:repeating-linear-gradient(45deg,Canvas_0_2px,transparent_2px_5px)]'

/** The same lines on a legend's swatch, finer, while its series shows. */
const forcedSwatchLapClassName =
  'forced-colors:forced-color-adjust-none forced-colors:group-data-pressed/legend:[background-image:repeating-linear-gradient(45deg,Canvas_0_1px,transparent_1px_3px)]'

function forcedSeriesColor(slot: number) {
  const color = forcedSeriesColors[slot % forcedSeriesColors.length]
  return slot < forcedSeriesColors.length ? color : cn(color, forcedLapClassName)
}

/** The same colours for a mark drawn in its text colour, such as a line. */
const forcedSeriesTextColors = [
  'forced-colors:text-[CanvasText]',
  'forced-colors:text-[Highlight]',
  'forced-colors:text-[LinkText]',
  'forced-colors:text-[GrayText]',
] as const

function forcedSeriesTextColor(slot: number) {
  return forcedSeriesTextColors[slot % forcedSeriesTextColors.length]
}

/**
 * The patterns the chart's `patterns` hands out, in series order, the first
 * left plain: fine lines and dots that tell series apart in grey and in
 * print without fighting their colours.
 */
const patternOrder: readonly ChartPattern[] = [
  'solid',
  'diagonal',
  'dots',
  'stripes',
  'grid',
]

/**
 * A pattern's ink: the page's background, a little see-through, so it reads
 * as a lighter tone of a series' colour in light mode and a darker one in
 * dark. A mark with a label over its pattern sets `--pattern-ink`
 * (`patternUnderLabelClassName`).
 */
const ink = 'var(--pattern-ink,color-mix(in oklab, var(--background) 42%, transparent))'

/** A pattern's tile, in px: its lines are a px wide, this far apart. */
const PATTERN_TILE = 6

/** A swatch's tile, in px: finer, so a swatch shows a few of its lines. */
const SWATCH_TILE = 3

/** One layer of a pattern: its image, and where its tiles start and their size, for one that repeats by them. */
interface PatternLayer {
  image: string
  place?: string
  size?: string
}

/** The layers of `pattern`, its lines `tile` px apart. */
function patternLayers(pattern: ChartPattern, tile: number): PatternLayer[] {
  const size = `${tile}px ${tile}px`
  const dot = `radial-gradient(${ink} 0.9px, transparent 1.2px)`
  switch (pattern) {
    case 'stripes':
      return [
        {
          image: `repeating-linear-gradient(90deg, ${ink} 0 1px, transparent 1px ${tile}px)`,
        },
      ]
    case 'diagonal':
      return [
        {
          image: `repeating-linear-gradient(45deg, ${ink} 0 1px, transparent 1px ${tile / Math.SQRT2}px)`,
        },
      ]
    case 'dots':
      // Two dots a tile, staggered, so they sit evenly rather than in rows.
      return [
        { image: dot, place: '0 0', size },
        { image: dot, place: `${tile / 2}px ${tile / 2}px`, size },
      ]
    case 'grid':
      return [
        {
          image: `linear-gradient(${ink} 1px, transparent 1px)`,
          place: '0 0',
          size,
        },
        {
          image: `linear-gradient(90deg, ${ink} 1px, transparent 1px)`,
          place: '0 0',
          size,
        },
      ]
    default:
      return []
  }
}

/**
 * The pattern as the images of a `background`, or none, its lines `tile` px
 * apart: a swatch takes a finer one, so a few show in it. A mark whose
 * colour is its `background-color` takes `patternStyle` instead.
 */
function patternImage(pattern: ChartPattern, tile = PATTERN_TILE): string | undefined {
  const layers = patternLayers(pattern, tile).map(({ image, place, size }) =>
    size ? `${image} ${place} / ${size}` : image,
  )
  return layers.join(', ') || undefined
}

/**
 * The pattern over a mark's `background-color`, which it leaves alone, with
 * `under`, such as a gradient, between the two.
 */
function patternStyle(pattern: ChartPattern, under?: string): CSSProperties | undefined {
  const layers = patternLayers(pattern, PATTERN_TILE)
  if (under) layers.push({ image: under })
  if (layers.length === 0) return undefined
  return {
    backgroundImage: layers.map((layer) => layer.image).join(', '),
    backgroundPosition: layers.map((layer) => layer.place ?? '0 0').join(', '),
    backgroundSize: layers.map((layer) => layer.size ?? 'auto').join(', '),
  }
}

/**
 * The same pattern for an SVG mark, as a `<pattern>` with the id `id`, drawn
 * over `currentColor` in px. `turn` undoes a rotation of the mark that uses
 * it, in degrees, so its lines run the way the swatches' do.
 */
function ChartSvgPattern({
  id,
  pattern,
  turn = 0,
}: {
  id: string
  pattern: ChartPattern
  turn?: number
}) {
  // A CSS gradient at 45deg runs its stripes down to the right, so the SVG's turn the other way.
  const angle = turn + (pattern === 'diagonal' ? -45 : 0)
  // Diagonal lines a tile apart across, as the gradient's are.
  const tile = pattern === 'diagonal' ? PATTERN_TILE / Math.SQRT2 : PATTERN_TILE
  const half = tile / 2
  return (
    <pattern
      id={id}
      width={tile}
      height={tile}
      patternUnits='userSpaceOnUse'
      patternTransform={angle === 0 ? undefined : `rotate(${angle})`}
    >
      <rect width={tile} height={tile} fill='currentColor' />
      {(pattern === 'stripes' || pattern === 'diagonal') && (
        <rect width={1} height={tile} style={{ fill: ink }} />
      )}
      {pattern === 'dots' && (
        <>
          <circle cx={0} cy={0} r={0.9} style={{ fill: ink }} />
          <circle cx={tile} cy={0} r={0.9} style={{ fill: ink }} />
          <circle cx={0} cy={tile} r={0.9} style={{ fill: ink }} />
          <circle cx={tile} cy={tile} r={0.9} style={{ fill: ink }} />
          <circle cx={half} cy={half} r={0.9} style={{ fill: ink }} />
        </>
      )}
      {pattern === 'grid' && (
        <>
          <rect width={tile} height={1} style={{ fill: ink }} />
          <rect width={1} height={tile} style={{ fill: ink }} />
        </>
      )}
    </pattern>
  )
}

/** A swatch of a series: its colour and its pattern, as the legend and the tooltip draw it. */
function swatchStyle(
  key: string,
  pattern: ChartPattern,
  color = seriesColor(key),
): CSSProperties {
  const image = patternImage(pattern, SWATCH_TILE)
  return {
    '--swatch': color,
    background: image ? `${image}, var(--swatch)` : undefined,
  } as CSSProperties
}

/**
 * Whether `key`'s marks are the pale grey of the series around a selected
 * one, which its keys inside the chart take too, so they say which one that is.
 */
function isPale(chart: Pick<ChartRootState, 'emphasis' | 'resting'>, key: string) {
  return chart.resting && key !== chart.emphasis
}

/** The colour a key inside the chart takes, such as the value axis's: its series' own, or the pale grey of its marks. */
function keyColor(chart: Pick<ChartRootState, 'emphasis' | 'resting'>, key: string) {
  return isPale(chart, key) ? 'var(--chart-pale)' : seriesColor(key)
}

/** A key that turns pale with its marks, in their time. */
const keyFadeClassName =
  'transition-[background-color,fill] duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)'

/**
 * One of the legend's toggles, which shows and hides `series`: its colour
 * fills the swatch while it shows. Pointing at it, or focusing it, asks for
 * its series to be brought forward. Every chart's legend is drawn from
 * these, so each looks and answers the same.
 */
function ChartLegendToggle({
  series,
  slot,
  shown,
  pattern,
  pale,
  marker,
  onShownChange,
  onEmphasisChange,
  name,
  children,
}: {
  series: string
  /** Its name, where it isn't its label. */
  name?: string
  /** The series' place, for its colour in forced colours. */
  slot: number
  shown: boolean
  pattern: ChartPattern
  /** Whether its marks are pale behind a selected series; undefined with none selected. */
  pale?: boolean
  /** The shape its marks take, as `markerOf` gives it, which the swatch takes in place of a square. */
  marker?: string
  onShownChange: (shown: boolean) => void
  /** Whether the series is pointed at or focused, so it can come forward. */
  onEmphasisChange: (emphasised: boolean) => void
  children: ReactNode
}) {
  // Pale, a series that shows keeps a strong outline and one pressed off a pale one, so they still read apart.
  const colors = {
    '--swatch': pale ? 'var(--chart-pale)' : seriesColor(series),
    '--swatch-line': pale && shown ? 'var(--muted-foreground)' : 'var(--swatch)',
  }
  // With a series selected, the swatches turn with the marks, in their time.
  const fade =
    pale !== undefined &&
    'duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing)'
  return (
    <CutTooltip
      render={
        <TogglePrimitive
          aria-label={name}
          pressed={shown}
          onPressedChange={onShownChange}
          onPointerEnter={() => onEmphasisChange(true)}
          onPointerLeave={() => onEmphasisChange(false)}
          onFocus={(event) => {
            if (event.currentTarget.matches(':focus-visible')) onEmphasisChange(true)
          }}
          onBlur={() => onEmphasisChange(false)}
          className={cn(
            buttonVariants({ variant: 'faint', size: 'xs' }),
            'group/legend gap-1.5 font-medium',
          )}
        >
          {marker ? (
            <svg
              aria-hidden
              viewBox='-1.2 -1.2 2.4 2.4'
              className={cn(
                'size-3 shrink-0 overflow-visible fill-transparent stroke-(--swatch-line) [stroke-width:1.5] transition-[fill,stroke] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) [vector-effect:non-scaling-stroke] group-data-pressed/legend:fill-(--swatch)',
                fade,
                forcedMarkerColors[slot % forcedMarkerColors.length],
              )}
              style={colors as CSSProperties}
            >
              <path d={marker} vectorEffect='non-scaling-stroke' />
            </svg>
          ) : (
            <span
              aria-hidden
              className={cn(
                'size-2.5 shrink-0 rounded-[calc(var(--control-radius-xs)/2.5)] border-2 border-(--swatch-line) bg-transparent transition-[background-color,border-color] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) group-data-pressed/legend:bg-(--swatch)',
                fade,
                forcedSwatchColors[slot % forcedSwatchColors.length],
                slot >= forcedSwatchColors.length && forcedSwatchLapClassName,
              )}
              style={{ ...swatchStyle(series, shown ? pattern : 'solid'), ...colors }}
            />
          )}
          <span data-cut className='truncate'>
            {children}
          </span>
        </TogglePrimitive>
      }
    />
  )
}

/**
 * A series' key beside words that name it, such as a value axis's title:
 * its colour and pattern in a square, or its marks' shape, as the legend's
 * pressed toggle draws it, and in forced colours, the series' system colour.
 */
function SeriesKey({
  series,
  slot,
  pattern,
  color = seriesColor(series),
  marker,
}: {
  series: string
  /** The series' place, for its colour in forced colours. */
  slot: number
  pattern: ChartPattern
  /** Its colour, the series' own unless you give one. */
  color?: string
  /** The shape its marks take, as `markerOf` gives it, in place of a square. */
  marker?: string
}) {
  return marker ? (
    <svg
      aria-hidden
      viewBox='-1.2 -1.2 2.4 2.4'
      className={cn(
        'size-3 shrink-0 overflow-visible fill-(--swatch)',
        keyFadeClassName,
        forcedMarkerFills[slot % forcedMarkerFills.length],
      )}
      style={{ '--swatch': color } as CSSProperties}
    >
      <path d={marker} />
    </svg>
  ) : (
    <span
      aria-hidden
      className={cn(
        'size-2.5 shrink-0 rounded-[calc(var(--control-radius-xs)/2.5)] bg-(--swatch)',
        keyFadeClassName,
        forcedSeriesColor(slot),
      )}
      style={swatchStyle(series, pattern, color)}
    />
  )
}

/**
 * A toggle for each of `series`, as every chart's legend draws them: one
 * pressed off hides its series, and pointing at or focusing one that shows
 * brings it forward.
 */
function ChartLegendToggles({
  series,
  labelOf,
  nameOf,
  patternOf,
  paleOf,
  markerOf,
  hidden,
  onHiddenChange,
  onEmphasisChange,
}: {
  series: readonly string[]
  labelOf: (key: string) => ReactNode
  /** A toggle's name, from its label: the legend's `messages.legendItem`. */
  nameOf: (label: string) => string
  patternOf: (key: string) => ChartPattern
  /** Whether a series is pale behind a selected one, while one is selected. */
  paleOf?: (key: string) => boolean
  markerOf?: (key: string) => string | undefined
  hidden: readonly string[]
  onHiddenChange: (hidden: string[]) => void
  /** The series brought forward, or null for none. */
  onEmphasisChange: (key: string | null) => void
}) {
  return series.map((key, slot) => {
    const shown = !hidden.includes(key)
    const label = labelOf(key)
    const name = typeof label === 'string' ? nameOf(label) : undefined
    return (
      <ChartLegendToggle
        key={key}
        series={key}
        slot={slot}
        name={name === label ? undefined : name}
        shown={shown}
        pattern={patternOf(key)}
        pale={paleOf?.(key)}
        marker={markerOf?.(key)}
        onShownChange={(pressed) => {
          onHiddenChange(pressed ? hidden.filter((k) => k !== key) : [...hidden, key])
          onEmphasisChange(pressed ? key : null)
        }}
        onEmphasisChange={(emphasised) =>
          onEmphasisChange(emphasised && shown ? key : null)
        }
      >
        {typeof label === 'string' ? <bdi>{label}</bdi> : label}
      </ChartLegendToggle>
    )
  })
}

/** The legend's swatch in forced colours: its outline always, its fill while the series shows. */
const forcedSwatchColors = [
  'forced-colors:border-[CanvasText] forced-colors:group-data-pressed/legend:bg-[CanvasText]',
  'forced-colors:border-[Highlight] forced-colors:group-data-pressed/legend:bg-[Highlight]',
  'forced-colors:border-[LinkText] forced-colors:group-data-pressed/legend:bg-[LinkText]',
  'forced-colors:border-[GrayText] forced-colors:group-data-pressed/legend:bg-[GrayText]',
] as const

/** The same for a swatch drawn as a marker's shape, which an SVG strokes and fills. */
const forcedMarkerColors = [
  'forced-colors:stroke-[CanvasText] forced-colors:group-data-pressed/legend:fill-[CanvasText]',
  'forced-colors:stroke-[Highlight] forced-colors:group-data-pressed/legend:fill-[Highlight]',
  'forced-colors:stroke-[LinkText] forced-colors:group-data-pressed/legend:fill-[LinkText]',
  'forced-colors:stroke-[GrayText] forced-colors:group-data-pressed/legend:fill-[GrayText]',
] as const

/** The series' system colours for a marker that stands alone, beside an axis's title or in the tooltip. */
const forcedMarkerFills = [
  'forced-colors:fill-[CanvasText]',
  'forced-colors:fill-[Highlight]',
  'forced-colors:fill-[LinkText]',
  'forced-colors:fill-[GrayText]',
] as const

/**
 * How much of its colour a mark keeps while it steps back for one that is
 * lit, from 0 to 1: a buyer's `--chart-dim`, set on a chart or anywhere
 * above it, resolved once where the chart starts. While a selected series
 * is all that is lit (`data-resting`), with no pointer on the chart to
 * explain it, the others go further: all to one pale grey, `--chart-pale`, as strong
 * on the surface as a buyer's `--chart-selected-dim` says.
 */
const stepBackScopeClassName =
  '[--chart-step-back:var(--chart-dim,0.65)] [--chart-rest:0] [--chart-pale:color-mix(in_oklab,var(--muted-foreground)_calc(var(--chart-selected-dim,0.24)*100%),var(--chart-surface,var(--card)))] data-resting:[--chart-step-back:0] data-resting:[--chart-rest:1]'

/**
 * A mark that steps back: it paints with `--mark-ink`, its `--mark-color`
 * with less colour, the same lightness and hue, or for a selected series
 * the one pale grey, solid so no grid line shows through. It steps back while
 * `data-dim`, or as far as a `--mark-step` from 0 to 1 that it inherits says,
 * which a part such as a gradient's stop takes from the mark around it. In
 * forced colours its system colour stays. It is worked out in oklab, since
 * a browser drops the hue of a near-grey colour read in oklch, which would
 * turn a pale blue mark pink.
 */
const stepBackInkClassName =
  '[--mark-keep:calc(1-var(--mark-step,0)*(1-var(--chart-step-back)))] [--mark-ink:color-mix(in_oklab,var(--chart-pale,transparent)_calc(var(--mark-step,0)*var(--chart-rest,0)*100%),oklab(from_var(--mark-color)_l_calc(a*var(--mark-keep))_calc(b*var(--mark-keep))))] not-forced-colors:data-dim:[--mark-step:1]'

/**
 * A layer of many marks that steps back as one while `data-dim`, with a
 * filter the compositor runs, never a colour on each mark (motion.md, rule
 * 7): all the way, or as far as its own `--mark-step` from 0 to 1 says. For
 * a selected series, `contrast(0)` turns every mark the same mid grey, which
 * lands on `--chart-pale` at 1.27 times its strength.
 */
const stepBackLayerClassName =
  'transition-[filter] duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) not-forced-colors:data-dim:[filter:saturate(calc(1-var(--mark-step,1)*(1-var(--chart-step-back))))_contrast(calc(1-var(--mark-step,1)*var(--chart-rest,0)))_opacity(calc(1-var(--mark-step,1)*var(--chart-rest,0)*(1-1.27*var(--chart-selected-dim,0.24))))]'

/**
 * The layer of lit copies over a layer that steps back, above it: it fades
 * on `layout` as the marks come back, and is hidden while `data-off`.
 */
const litLayerClassName =
  'z-11 transition-opacity duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) data-off:opacity-0'

/** The last `value` that wasn't null, so a lit layer keeps its copies while it fades. */
function useHeld<T>(value: T | null): T | null {
  const [held, setHeld] = useState<T | null>(value)
  if (value !== null && value !== held) setHeld(value)
  return value ?? held
}

/**
 * The chart's frame: an optional legend above and below, an axis on each
 * side of the plot, a lane over it all for its events, a row under the axis
 * for a range brush, and the plot. Every part takes its own area, and the
 * plot's layers share one. A row nothing is in has no height, and one in
 * use makes the chart that much taller, so its plot keeps its height. A
 * legend's lines come out of the plot, unless the chart is `h-auto` with a
 * `--chart-plot-height`, which they then add to: for a chart whose series
 * change in place.
 */
const chartFrameClassName = cn(
  'group/chart @container/chart relative isolate grid h-(--chart-height,calc(--spacing(72)+var(--chart-lane-room)+var(--chart-range-room))) min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_auto_auto_minmax(var(--chart-plot-height,0px),1fr)_auto_auto_auto] [grid-template-areas:"top_top_top"_"._lane_."_"._top-axis_."_"start-axis_plot_end-axis"_"._bottom-axis_."_"._range_."_"bottom_bottom_bottom"] text-xs',
  '[--chart-side-room:0px] [--chart-lane-room:0px] [--chart-range-room:0px] has-data-chart-events:[--chart-lane-room:var(--chart-lane,--spacing(9.5))] has-data-[slot=range-brush]:[--chart-range-room:var(--chart-range,--spacing(21))]',
  stepBackScopeClassName,
)

/**
 * Keeps room beside a frame's plot, even with no axis there, for what stands
 * on its first or last stop: a dot 8px across whose live ring breathes out to
 * twice that, or a point of the default size. The layers cut at the plot's
 * sides (`ChartLiveLayer`, `ChartRangeLayer`) show that much past them, and
 * nothing in a frame that keeps none, so they never scroll the page.
 */
const chartSideRoomClassName =
  '[--chart-side-room:0.5rem] grid-cols-[minmax(var(--chart-side-room),auto)_minmax(0,1fr)_minmax(var(--chart-side-room),auto)]'

/** A tooltip row's quieter text, in full colour on the row of the series brought forward. */
const tooltipQuietClassName =
  'text-background/75 transition-colors duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) group-data-lit/row:text-background forced-colors:text-[CanvasText]'

/**
 * Reads `--label-on`: its luminance, `--label-y`, and whether white reads on it best, `--label-white`,
 * 1 or 0. Where its mark has gone pale behind a selected series, it reads the pale colour.
 */
const labelReadClassName =
  'not-forced-colors:data-dim:[--mark-step:1] [--label-ground:color-mix(in_oklab,var(--chart-pale,transparent)_calc(var(--mark-step,0)*var(--chart-rest,0)*100%),var(--label-on))] [--label-y:(0.2126_*_pow((max(0,_r)_+_0.055)_/_1.055,_2.4)_+_0.7152_*_pow((max(0,_g)_+_0.055)_/_1.055,_2.4)_+_0.0722_*_pow((max(0,_b)_+_0.055)_/_1.055,_2.4))] [--label-white:clamp(0,_(0.179_-_var(--label-y))_*_1000,_1)]'

/**
 * Text written on a mark, such as a slice's or a tile's label: white or near
 * black, whichever reads on the mark's colour, `--label-on`, at 4.5:1 or
 * more; in forced colours, the page's text on a box of its own, or on an
 * SVG label, which takes no box, a 3px halo of the page's colour. The choice
 * reads the colour's luminance, `--label-y`, as contrast is measured: a
 * switch on lightness alone fell to 4.2:1 on a blue and 4.4:1 on a red, the
 * two sides of it (2026-11-22, LGL-606: the Sunburst's outer rings in dark
 * mode). The switch sits where white and black read alike, and the black
 * deepens to pure black on the marks just past it.
 */
const labelOnClassName = `${labelReadClassName} [--label-v:calc(var(--label-white)_+_(1_-_var(--label-white))_*_clamp(0,_(var(--label-y)_-_0.179)_*_0.4,_0.044))] text-[color(from_var(--label-ground)_srgb_var(--label-v)_var(--label-v)_var(--label-v))] forced-colors:rounded-(--control-radius-xs) forced-colors:bg-[Canvas] forced-colors:px-1 forced-colors:text-[CanvasText] forced-colors:[paint-order:stroke] forced-colors:stroke-[Canvas] forced-colors:[stroke-width:3px] forced-colors:[stroke-linejoin:round]`

/**
 * A mark whose label, `labelOnClassName`, sits over its pattern: the pattern
 * is drawn away from the label's colour, dark under white and white under
 * black, so it never takes contrast from the words. It reads `--label-on`.
 */
const patternUnderLabelClassName = `${labelReadClassName} [--pattern-ink:color(from_var(--label-ground)_srgb_calc(1_-_var(--label-white))_calc(1_-_var(--label-white))_calc(1_-_var(--label-white))_/_0.42)]`

/** A series' colour beside its name in a tooltip, on its `--swatch` (`swatchStyle`). */
const swatchClassName =
  'size-2 shrink-0 rounded-[calc(var(--control-radius-xs)/4)] bg-(--swatch)'

/**
 * A colour as a key beside the words it names: a series in a tooltip, a
 * step's colour, a tile's label outside its chart. Under forced colours it
 * takes its series' system colour from `slot`, or the text's with none.
 */
function Swatch({
  color,
  pattern = 'solid',
  slot,
  className,
  style,
  ...props
}: Omit<ComponentProps<'span'>, 'children' | 'color' | 'slot'> & {
  /** Its CSS colour, such as `var(--chart-1)`. */
  color: string
  pattern?: ChartPattern
  /** The series' place, which picks its forced colour. */
  slot?: number
}) {
  const image = patternImage(pattern, SWATCH_TILE)
  return (
    <span
      aria-hidden
      className={cn(
        swatchClassName,
        slot === undefined ? 'forced-colors:bg-[CanvasText]' : forcedSeriesColor(slot),
        className,
      )}
      style={
        {
          '--swatch': color,
          background: image ? `${image}, var(--swatch)` : undefined,
          ...style,
        } as CSSProperties
      }
      {...props}
    />
  )
}

/**
 * The size a chart draws at: its plot's, or before the plot is measured, as
 * on the page's first paint from the server, a stand-in that its SVGs fit to
 * the plot with `drawingFrame`, so the marks show from the first frame.
 */
function drawingSize(size: { width: number; height: number }) {
  return isMeasured(size) ? size : UNMEASURED
}

/** Whether the plot has been measured: a size of 0 is one the page hasn't laid out yet. */
function isMeasured(size: { width: number; height: number }) {
  return size.width > 0 && size.height > 0
}

/**
 * An SVG's frame for `drawingSize`: none once the plot is measured, else the
 * stand-in fitted to the plot, stretched (`none`) for marks whose shape follows
 * the plot's, such as lines, or kept square (`xMidYMid meet`), such as a ring.
 */
function drawingFrame(
  size: { width: number; height: number },
  fit: 'none' | 'xMidYMid meet',
) {
  return isMeasured(size)
    ? {}
    : {
        viewBox: `0 0 ${UNMEASURED.width} ${UNMEASURED.height}`,
        preserveAspectRatio: fit,
      }
}

/** About a plot's size, so what a chart draws in pixels, such as a ring's gaps, starts out near it. */
const UNMEASURED = { width: 240, height: 240 }

/** A layer of the plot: the size of the plot, and the box its insets are measured in. */
const plotLayerClassName =
  'pointer-events-none relative min-h-0 min-w-0 [grid-area:plot] [container-type:size]'

/**
 * Marks `root` with `data-resizing` while it changes size after it is
 * first laid out, and for two frames after, which stops every transition in
 * it: a size change moves everything by the same amount at once, rather
 * than easing the bars behind the axes. Only the chart's own size counts: the
 * plot also changes size when new values widen the value axis, and that move
 * eases with the rest. A chart whose height comes from its data, such as a
 * grid of cells growing a row or its legend arriving, counts only a change
 * of width, so its data still arrives as it moves.
 */
function useResizing(root: RefObject<HTMLElement | null>, widthOnly: boolean) {
  useEffect(() => {
    const element = root.current
    if (!element) return
    let width: number | null = null
    const resizing = holdResizing(element)
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const was = width
      width = entry.contentRect.width
      if (was === null || (widthOnly && was === width)) return
      resizing.hold()
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      resizing.stop()
    }
  }, [root, widthOnly])
}

/**
 * A value that rolls to each new one: digit by digit for Intl's options,
 * crossfading for a format of your own, such as a bar list's values or a
 * funnel's rates.
 */
function ChartNumber({
  value,
  format,
  locale,
}: {
  value: number
  format: ChartFormat | undefined
  locale: Intl.LocalesArgument
}) {
  if (typeof format === 'function') {
    return (
      <Swap align='end'>
        <bdi>{format(value)}</bdi>
      </Swap>
    )
  }
  return <AnimatedNumber value={value} locale={locale} format={format} />
}

/** The colours of the lit stop's name, the chart's text and ground swapped, under a plot and on it. */
const litNameClassName =
  'bg-foreground text-background forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none'

/** The formatter of `format`: a function of yours, or Intl's options, once per locale. */
function formatterOf(
  locale: Intl.LocalesArgument,
  format: ChartFormat | undefined,
): (value: number) => string {
  if (typeof format === 'function') return format
  const formatter = numberFormatter(locale, format)
  return (value) => formatter.format(value)
}

/** How a chart writes a change: with its sign, so a rise reads `+120`. */
function signedWriter(locale: Intl.LocalesArgument, format: ChartFormat | undefined) {
  if (typeof format === 'function') {
    return (value: number) => (value > 0 ? `+${format(value)}` : format(value))
  }
  const formatter = numberFormatter(locale, {
    ...format,
    signDisplay: 'exceptZero',
  })
  return (value: number) => formatter.format(value)
}

/**
 * Charts in a group share the category under the pointer by its key, so
 * pointing at a day on one chart lights that day on the others, as the
 * dashboards of a product compare one day across several charts.
 */
const ChartGroupContext = createContext<{
  active: string | null
  setActive: (key: string | null) => void
} | null>(null)

function ChartGroup({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<string | null>(null)
  const value = useMemo(() => ({ active, setActive }), [active])
  return <ChartGroupContext value={value}>{children}</ChartGroupContext>
}

/** The group the chart is in, or null for a chart on its own. */
function useChartGroup() {
  return use(ChartGroupContext)
}

function percent(locale: Intl.LocalesArgument) {
  return numberFormatter(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  })
}

/** A change since the category before, as a share: `▲ 22%`, `▼ 4%`, or `0%` for none. */
function ChangeText({
  change,
  locale,
  format,
  className,
}: {
  change: number | null
  locale: Intl.LocalesArgument
  /** Writes the size of the change; a share by default, such as `12%`. */
  format?: (size: number) => string
  className?: string
}) {
  if (change === null) return null
  const size = format
    ? format(Math.abs(change))
    : percent(locale).format(Math.abs(change))
  // A change too small to write as more than zero takes no arrow, which would say it moved.
  const moved = /[1-9]/.test(size)
  return (
    // Sign and number read left to right in either direction, as a number does.
    <span dir='ltr' className={cn('text-[0.625rem] tabular-nums', className)}>
      {moved && change > 0 ? '▲ ' : moved && change < 0 ? '▼ ' : ''}
      {size}
    </span>
  )
}

/** The part of a chart that scrolls sideways that its marks show in: inside the axes that stay at its sides. */
function inView(frame: HTMLElement): { left: number; right: number } {
  const view = frame.getBoundingClientRect()
  let { left, right } = view
  const middle = (view.left + view.right) / 2
  for (const axis of frame.querySelectorAll(
    ':scope > [data-side=start], :scope > [data-side=end]',
  )) {
    const box = axis.getBoundingClientRect()
    if (box.right <= middle) left = Math.max(left, box.right)
    else right = Math.min(right, box.left)
  }
  return { left, right }
}

/**
 * Measures text in the chart's own font, at medium weight, as its labels
 * are written; measured again once the page's fonts load. Before the chart
 * is drawn, it guesses from the number of characters.
 */
function useTextWidth(root: RefObject<HTMLElement | null>) {
  const [font, setFont] = useState<string | null>(null)
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    let live = true
    const read = () => {
      if (!live) return
      const style = getComputedStyle(element)
      setFont(`500 ${style.fontSize} ${style.fontFamily}`)
    }
    read()
    void document.fonts?.ready.then(read)
    return () => {
      live = false
    }
  }, [root])
  return useMemo(() => textMeasure(font), [font])
}

/** Measures text in `font`, remembering each width; an estimate until the font is known. */
function textMeasure(font: string | null) {
  const context = font ? document.createElement('canvas').getContext('2d') : null
  if (context && font) context.font = font
  const widths = new Map<string, number>()
  return (text: string) => {
    if (!context) return labelLength(text) - 12
    let width = widths.get(text)
    if (width === undefined) {
      width = context.measureText(text).width
      widths.set(text, width)
    }
    return width
  }
}

function useChartId() {
  return useId().replaceAll(':', '')
}

/*
 * Moves. The root owns every move: whatever changes in one commit, such as
 * new data, a series hidden or the entrance, starts one run of the chart's
 * clock, a Web Animation timed by the feel's roles. Marks that move in a
 * straight line in CSS keep their own transitions on the same roles; what
 * redraws each frame, such as a line's path, follows the run's progress;
 * and what leaves is let go when the run ends. Nothing waits on a CSS
 * property by name.
 */

/** The roles a chart's marks move on. */
type MoveRole = 'enter' | 'exit' | 'layout' | 'morph' | 'draw'

const MOVE_ROLES: readonly MoveRole[] = ['enter', 'exit', 'layout', 'morph', 'draw']

/** A role's timing where `element` is, from the feel's variables, or null for one that doesn't run. */
function roleTiming(style: CSSStyleDeclaration, role: MoveRole) {
  const duration = durationOf(style.getPropertyValue(`--motion-${role}-duration`))
  if (duration === null || duration <= 0) return null
  return {
    duration,
    easing: style.getPropertyValue(`--motion-${role}-easing`).trim() || 'linear',
  }
}

/**
 * Every role's timing where `element` is, read before any clock plays: a
 * clock on the figure marks its styles stale, so a read after one restyles
 * the chart again.
 */
function roleTimings(element: Element) {
  const style = getComputedStyle(element)
  return {
    enter: roleTiming(style, 'enter'),
    exit: roleTiming(style, 'exit'),
    layout: roleTiming(style, 'layout'),
    morph: roleTiming(style, 'morph'),
    draw: roleTiming(style, 'draw'),
  } satisfies Record<MoveRole, ReturnType<typeof roleTiming>>
}

/** A clock for the length of a run, which a script that slows the page's animations slows as it does CSS. */
function playClock(target: Element, timing: KeyframeEffectOptions) {
  const clock = new Animation(new KeyframeEffect(target, null, timing), document.timeline)
  clock.id = FOLLOWS_TRANSITION
  clock.play()
  return clock
}

/** How far a clock is through its role, 0 to 1 on its easing. */
function clockProgress(clock: Animation) {
  if (clock.playState === 'finished') return 1
  return clock.effect?.getComputedTiming().progress ?? 0
}

/** A run of the clock that a part follows. */
interface MoveRun {
  /** How far along it is, 0 to 1 on its role's easing. */
  progress: () => number
  /** Whether its role's clock is still running, stopped or not. */
  running: () => boolean
}

type Draw = (progress: number, done: boolean) => void

interface Follower {
  role: MoveRole
  /** The share of its role's duration it runs for: less than 1 when it turns back mid-move. */
  share: number
  draw: Draw
  clock: Animation | null
  stopped: boolean
}

interface PendingRun {
  span: number
  ends: { resolve: () => void; travels: boolean }[]
  followers: Follower[]
}

/**
 * The chart's moves: one run of its clock for each commit in which
 * something moves. A part asks in its layout effect, and the run starts once
 * the commit is done, in the same frame as the CSS transitions it started.
 */
interface ChartMoves {
  /**
   * Moves with this commit, its marks starting one after another over
   * `span` of their role's duration. Resolves once the longest role has
   * run, cascade and all, so everything has arrived or gone. A move that
   * `travels`, such as an entrance, ends at once where motion is reduced,
   * since travel goes; one with something fading out waits for the fade.
   */
  request: (span?: number, travels?: boolean) => Promise<void>
  /**
   * Draws with this commit's run, on `role`'s timing over `share` of its
   * duration: `draw` gets each frame's progress, then 1 and `done`. Where
   * motion is reduced it gets 1 at once, since travel goes. Stopped, it
   * draws no more.
   */
  follow: (
    role: MoveRole,
    draw: Draw,
    share: number,
  ) => { run: MoveRun; stop: () => void }
}

function createChartMoves(figure: RefObject<HTMLElement | null>): ChartMoves {
  let pending: PendingRun | null = null
  const queue = () => {
    if (pending) return pending
    const next: PendingRun = { span: 0, ends: [], followers: [] }
    pending = next
    queueMicrotask(() => {
      pending = null
      start(next)
    })
    return next
  }
  return {
    request: (span = 0, travels = false) => {
      const run = queue()
      run.span = Math.max(run.span, span)
      return new Promise((resolve) => run.ends.push({ resolve, travels }))
    },
    follow: (role, draw, share) => {
      const follower: Follower = {
        role,
        share,
        draw,
        clock: null,
        stopped: false,
      }
      queue().followers.push(follower)
      return {
        run: {
          progress: () => (follower.clock ? clockProgress(follower.clock) : 0),
          running: () =>
            follower.clock !== null && follower.clock.playState !== 'finished',
        },
        stop: () => {
          follower.stopped = true
        },
      }
    },
  }

  function start({ span, ends, followers }: PendingRun) {
    const element = figure.current
    const reduced = element !== null && reducesMotion(element)
    const end = (all: boolean) => {
      for (const { resolve, travels } of ends) if (all || travels) resolve()
    }
    if (!element) {
      end(true)
      for (const follower of followers) if (!follower.stopped) follower.draw(1, true)
      return
    }
    const timings = roleTimings(element)
    const longest = Math.max(0, ...MOVE_ROLES.map((role) => timings[role]?.duration ?? 0))
    const whole = moveTiming(
      longest > 0 ? { duration: longest, easing: 'linear' } : null,
      span,
    )
    if (reduced) end(false)
    if (whole) {
      void playClock(element, {
        duration: whole.duration,
        endDelay: whole.endDelay,
      }).finished.then(
        () => end(true),
        () => undefined,
      )
    } else end(true)
    const clocks = new Map<string, Animation | null>()
    for (const follower of followers) {
      const key = `${follower.role} ${follower.share}`
      if (!clocks.has(key)) {
        const timing = reduced ? null : timings[follower.role]
        clocks.set(
          key,
          timing &&
            playClock(element, {
              ...timing,
              duration: timing.duration * follower.share,
            }),
        )
      }
      follower.clock = clocks.get(key) ?? null
    }
    const frame = () => {
      let moving = false
      for (const follower of followers) {
        if (follower.stopped) continue
        const { clock } = follower
        const done = clock === null || clock.playState === 'finished'
        follower.draw(done ? 1 : travelOf(clockProgress(clock), reduced), done)
        if (done) follower.stopped = true
        else moving = true
      }
      if (moving) requestAnimationFrame(frame)
    }
    frame()
  }
}

/**
 * What has left `items` and is still leaving: kept, with what it last
 * showed, until the move it left in has ended, however often another change
 * turns it round on the way. One that only `fades`, such as an axis's tick, no
 * later change turns round, so it goes once its own move has run: a drag that
 * changes the axis many times a second never piles them up. Items are told
 * apart by `keyOf`.
 */
function useLeaving<T>(
  moves: ChartMoves,
  items: readonly T[],
  keyOf: (item: T) => string,
  { fades = false }: { fades?: boolean } = {},
): readonly T[] {
  const signature = items.map(keyOf).join('\u0000')
  const [state, setState] = useState({
    signature,
    items,
    leaving: [] as readonly { item: T; since: number }[],
    change: 0,
  })
  if (state.signature !== signature) {
    const since = state.change + 1
    const at = (item: T) => ({ item, since })
    setState({
      signature,
      items,
      leaving: leavingAfter(
        state.items.map(at),
        items.map(at),
        state.leaving,
        ({ item }) => keyOf(item),
      ),
      change: since,
    })
  }
  const { change, leaving } = state
  const waiting = leaving.length > 0
  useLayoutEffect(() => {
    if (!waiting) return
    void moves.request().then(() => {
      setState((was) => {
        if (!fades) return was.change === change ? { ...was, leaving: [] } : was
        return {
          ...was,
          leaving: was.leaving.filter(({ since }) => since > change),
        }
      })
    })
  }, [moves, waiting, change, fades])
  return state.signature === signature ? leaving.map(({ item }) => item) : []
}

/** How a set of points moves: what pairs them up, and where they are part way. */
interface PointsMove<Point, Moves> {
  /** Matches the points drawn now, `from`, with those they move to. */
  align: (from: readonly Point[], to: readonly Point[]) => Moves
  /** Where the points are `progress` of the way through `moves`. */
  at: (moves: Moves, progress: number) => readonly Point[]
  /** Draws the points; `moving` while a move is under way. */
  draw: (points: readonly Point[], moving: boolean) => void
}

/**
 * Moves a set of points, such as a line's or a shape's, to `to` whenever
 * they change, `signature` telling one set from the next: from wherever
 * they are drawn, even halfway through a move, with the chart's moves on
 * `role`. The first set, and any before the chart has painted, are drawn
 * where they are; with none drawn yet, a move starts from `start`. A new
 * `redraw` alone, such as a new size, draws again at once, mid-move too.
 */
function usePointsMove<Point, Moves>(
  role: MoveRole,
  to: readonly Point[],
  signature: string,
  start: readonly Point[],
  redraw: string,
  move: PointsMove<Point, Moves>,
) {
  const { moves, root } = useChartRootValue()
  // The move under way, or the last: its points matched up, where it goes, and its run.
  const state = useRef<{
    moves: Moves
    to: readonly Point[]
    signature: string
    /** The points the move left, by their signature, and the share of its role it runs for. */
    from: string
    share: number
    run: MoveRun | null
  } | null>(null)
  const mounting = useRef(true)
  const latest = useRef(move)
  useLayoutEffect(() => {
    latest.current = move
  })
  useLayoutEffect(() => {
    const atMount = mounting.current
    mounting.current = false
    const was = state.current
    // Points not drawn, while the chart loads or is empty, start again from `start`.
    if (to.length === 0) {
      state.current = null
      return
    }
    // From where they are drawn mid-move; at rest from where they went, so the points that came
    // in only to grow or fold a part don't stay and pile up from move to move.
    const shown = !was
      ? []
      : was.run?.running()
        ? latest.current.at(was.moves, was.run.progress())
        : was.to
    const matched = latest.current.align(shown.length > 0 ? shown : start, to)
    // A chart that loads with its data shows its points where they are, with no move, until it
    // has painted: the value axis may still settle on its ticks as the page hydrates.
    // So does one that changes size, whose points may sit by px, as its CSS moves stop then too.
    const chart = root.current
    if (
      atMount ||
      !chart?.closest('[data-mounted]') ||
      chart.matches('[data-resizing]')
    ) {
      state.current = {
        moves: matched,
        to,
        signature,
        from: signature,
        share: 1,
        run: null,
      }
      latest.current.draw(to, false)
      return
    }
    // Turned back to where a move set out from, it takes as long as it has come, as a CSS
    // transition does, so it keeps pace with the marks CSS moves.
    const share =
      was?.run?.running() && was.from === signature
        ? reversedShare(was.run.progress(), was.share)
        : 1
    const { run, stop } = moves.follow(
      role,
      (progress, done) =>
        done
          ? latest.current.draw(to, false)
          : latest.current.draw(latest.current.at(matched, progress), true),
      share,
    )
    state.current = {
      moves: matched,
      to,
      signature,
      from: was?.signature ?? signature,
      share,
      run,
    }
    return stop
    // The points are compared by their signature, so a new array of the same points moves nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])
  // A new `redraw` with no new points draws where they are: on their way, mid-move.
  useLayoutEffect(() => {
    const under = state.current?.run?.running() ? state.current : null
    if (under?.run)
      latest.current.draw(latest.current.at(under.moves, under.run.progress()), true)
    else latest.current.draw(to, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [redraw])
}

/**
 * The share of its role's duration a move turned back to where it set out
 * runs for, as CSS shortens a reversed transition: how far the move it turns
 * from had come, on its easing, with that move's own share.
 */
function reversedShare(progress: number, share: number) {
  return Math.min(1, Math.max(0, Math.abs(progress * share + 1 - share)))
}

/**
 * `value` as it was before the last change to `key`, so what arrives can
 * start where the old value put it, such as a tick from where the old range
 * had it.
 */
function useBefore<T>(value: T, key: string): T {
  const [state, setState] = useState({ key, value, before: value })
  if (state.key !== key) setState({ key, value, before: state.value })
  return state.key === key ? state.before : state.value
}

/**
 * Whether what is lit now was lit from rest, for a frame: what marks it then
 * appears in place, since after a rest there is no move to explain, and
 * glides from there on. A rest begins once the last lit mark has finished
 * leaving, at the end of the move it left in, so a pointer that comes back
 * while it still fades glides on from where it is.
 */
function useFromRest(spotlit: unknown) {
  const moves = useChartMoves()
  const [fromRest, setFromRest] = useState(false)
  const previous = useRef(spotlit)
  const rested = useRef(true)
  const lit = spotlit !== null
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = spotlit
    if (spotlit === null) {
      if (before === null) return
      rested.current = false
      let live = true
      void moves.request().then(() => {
        if (live) rested.current = true
      })
      return () => {
        live = false
      }
    }
    setFromRest(before === null && rested.current)
    return undefined
    // Only lighting and letting go count, not a move from one mark to the next.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lit, moves])
  useEffect(() => {
    if (!fromRest) return
    const frame = requestAnimationFrame(() => setFromRest(false))
    return () => cancelAnimationFrame(frame)
  }, [fromRest])
  return fromRest
}

/** The props every chart takes on its root, whatever its shape. */
interface ChartRootProps {
  config: ChartConfig
  /** What the chart shows, for screen readers: a short title, such as "Visitors by month". */
  label: string
  /** How values are written in the tooltip, the labels and the table. */
  format?: ChartFormat
  /** The locale numbers are written in. Give one, so the server and the browser agree. */
  locale?: Intl.LocalesArgument
  /** Gives each series after the first a pattern over its colour, so series differ by more than colour. */
  patterns?: boolean
  /** The series hidden, for a legend you control. */
  hiddenSeries?: string[]
  defaultHiddenSeries?: string[]
  onHiddenSeriesChange?: (hidden: string[]) => void
  /** The series that stays lit while nothing else is, such as the row picked in a table beside the chart. */
  selectedSeries?: string | null
  /** The data couldn't load: `true` for the chart's own words, or what to say. */
  error?: ReactNode
  /** Shows a button that tries again, with `error`. */
  onRetry?: () => void
  /** Every word the chart says or reads out, for a chart in another language. */
  messages?: Partial<ChartMessages>
}

/** What a root keeps whatever the chart's shape, before its family adds its reader. */
interface ChartRootState {
  id: string
  label: string
  config: ChartConfig
  /** Every series key, in the order written in the config. */
  series: readonly string[]
  hidden: readonly string[]
  setHidden: (keys: string[]) => void
  /** The series brought forward: `liveEmphasis`, or else `restEmphasis` while nothing has the focus. */
  emphasis: string | null
  /** The series the legend, the pointer or the keys bring forward, which is the one read out alone. */
  liveEmphasis: string | null
  /** The series lit while nothing else is: `selectedSeries`, while the chart shows it. */
  restEmphasis: string | null
  /** Whether `restEmphasis` is what is lit, so the others step back further. */
  resting: boolean
  setEmphasis: (key: string | null) => void
  /** Told which stop is lit while there is a `restEmphasis`: a focus holds it back, a picked one only keeps the others from going pale. */
  setLitStop: (lit: 'focus' | 'picked' | null) => void
  direction: ReadingDirection
  locale: Intl.LocalesArgument
  format: ChartFormat | undefined
  /** A value as the chart's `format` writes it. */
  valueText: (value: number) => string
  messages: ChartMessages
  error: ReactNode
  onRetry: (() => void) | null
  patternOf: (key: string) => ChartPattern
  /** The figure. */
  root: RefObject<HTMLElement | null>
  /** The plot's box: the layer that takes the pointer, as large as the plot. */
  plot: RefObject<HTMLElement | null>
  /** The plot's size in px, once measured. */
  plotSize: { width: number; height: number }
  /** How wide `text` is in px, in the chart's medium-weight text. */
  textWidth: (text: string) => number
  /** Whether the chart has come into view, or doesn't wait to. */
  seen: boolean
  tooltip: TooltipController<undefined>
  moves: ChartMoves
}

/**
 * Everything a chart keeps whatever its shape: its series and what is hidden
 * and brought forward, its words and how it writes values, its figure and
 * plot and their size, its tooltip and its moves. `entrance` waits for the
 * chart to come into view; `heightFromData` counts only a change of width as
 * a resize, for a chart whose height comes from its data.
 */
function useChartRoot(
  props: ChartRootProps,
  { entrance, heightFromData }: { entrance: boolean; heightFromData: boolean },
): ChartRootState {
  const {
    config,
    label,
    format,
    locale,
    patterns = false,
    hiddenSeries,
    defaultHiddenSeries = [],
    onHiddenSeriesChange,
    selectedSeries = null,
    error,
    onRetry,
    messages,
  } = props
  const id = useChartId()
  // The figure, which the moves read once each run starts, never while rendering.
  const [root] = useState<RefObject<HTMLElement | null>>(() => ({
    current: null,
  }))
  const direction = useReadingDirection(root)
  const plot = useRef<HTMLElement | null>(null)
  const plotSize = useSize(plot)
  const [tooltip] = useState(() => createTooltipController<undefined>())
  const [moves] = useState(() => createChartMoves(root))
  const series = Object.keys(config)
  const [hidden, setHidden] = useControllable(
    hiddenSeries,
    defaultHiddenSeries,
    onHiddenSeriesChange,
  )
  const [liveEmphasis, setEmphasis] = useState<string | null>(null)
  const [litStop, setLitStop] = useState<'focus' | 'picked' | null>(null)
  const restEmphasis =
    selectedSeries !== null &&
    series.includes(selectedSeries) &&
    !hidden.includes(selectedSeries)
      ? selectedSeries
      : null
  useResizing(root, heightFromData)
  const textWidth = useTextWidth(root)
  const seen = useEntered(root, !entrance)
  return {
    id,
    label,
    config,
    series,
    hidden,
    setHidden,
    emphasis: liveEmphasis ?? (litStop === 'focus' ? null : restEmphasis),
    liveEmphasis,
    restEmphasis,
    resting: restEmphasis !== null && liveEmphasis === null && litStop === null,
    setEmphasis,
    setLitStop,
    direction,
    locale,
    format,
    valueText: formatterOf(locale, format),
    messages: { ...defaultMessages, ...messages },
    error,
    onRetry: onRetry ?? null,
    patternOf: (key) =>
      config[key]?.pattern ??
      (patterns
        ? (patternOrder[series.indexOf(key) % patternOrder.length] ?? 'solid')
        : 'solid'),
    root,
    plot,
    plotSize,
    textWidth,
    seen,
    tooltip,
    moves,
  }
}

/** Everything the root shows from: what it keeps, and what the chart's family adds. */
interface ChartRootValue extends ChartRootState {
  status: ChartStatus
  reader: ChartReader
  /** The shape a series' marks take, such as a scatter's points, which its legend swatch takes; null for a plain swatch. */
  markerOf: (key: string) => string | null
  /** Whether a press, Enter or Space on `target` picks it. */
  selectable: (target: ChartTarget) => boolean
  picked: ChartTarget | null
  /** Picks `target`, or lets it go if it was picked. */
  togglePicked: (target: ChartTarget) => void
}

const ChartRootContext = createContext<ChartRootValue | null>(null)

function useChartRootValue() {
  const value = use(ChartRootContext)
  if (!value) throw new Error('Chart parts go inside a chart, such as a `BarChart`.')
  return value
}

function useChartMoves() {
  return useChartRootValue().moves
}

/**
 * What the pointer, the focus or the keys are on, kept apart from the rest
 * of the chart, so a hover re-renders only the parts that show it.
 */
interface ChartFocusValue {
  focus: ChartTarget | null
  setFocus: (target: ChartTarget | null) => void
  /** What stays bright: what the focus is on, or else what is picked. */
  spotlit: ChartTarget | null
}

const ChartFocusContext = createContext<ChartFocusValue | null>(null)

function useChartFocus() {
  const value = use(ChartFocusContext)
  if (!value) throw new Error('Chart parts go inside a chart, such as a `BarChart`.')
  return value
}

/** The focus for a chart you control: yours, and what to tell when it moves. */
interface ChartFocusProps {
  /** Yours, or undefined for the chart's own. */
  focus: ChartTarget | null | undefined
  defaultFocus: ChartTarget | null
  onFocusChange: (target: ChartTarget | null) => void
}

/**
 * Keeps the focus: yours, or the group's by its key, or the chart's own,
 * held by key so new data keeps it, and let go when its key leaves the
 * chart. What the focus is on brings its series forward.
 */
function ChartFocus({
  root,
  focus: yours,
  defaultFocus,
  onFocusChange,
  children,
}: ChartFocusProps & { root: ChartRootValue; children: ReactNode }) {
  const { reader, picked, restEmphasis, setEmphasis, setLitStop } = root
  const group = use(ChartGroupContext)
  const grouped = group !== null && yours === undefined
  const [own, setOwn] = useState(defaultFocus)
  // The focus last set, ahead of the render that shows it.
  const ownSet = useRef(own)
  const resolved = resolveFocus(own, yours, grouped ? group.active : undefined)
  const focus = resolved !== null && reader.holds(resolved) ? resolved : null
  const set = (next: ChartTarget | null) => {
    setEmphasis(next === null ? null : reader.lights(next))
    const kept = next !== null && reader.holds(next) ? next : null
    if (sameTarget(kept, focus)) return
    if (grouped) group.setActive(kept === null || kept.kind === 'node' ? null : kept.key)
    ownSet.current = kept
    setOwn(kept)
    onFocusChange(kept)
  }
  // Yours to keep, when you pass it; the group's is held by key already.
  const gone = own !== null && !reader.holds(own)
  useLayoutEffect(() => {
    // A part's effect may have set a new focus since, as the keys do once a zoom renders: that one stays.
    if (!gone || yours !== undefined || grouped || ownSet.current !== own) return
    ownSet.current = null
    setOwn(null)
    onFocusChange(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone, yours, grouped])
  // One function for the chart's life, so parts that take it redraw only when what they
  // show changes, without the React Compiler.
  const latest = useRef(set)
  useLayoutEffect(() => {
    latest.current = set
  })
  const setFocus = useCallback((next: ChartTarget | null) => latest.current(next), [])
  const spotlit = focus ?? (picked !== null && reader.holds(picked) ? picked : null)
  // The root is told only while a series rests lit, so any other hover redraws no more than it did.
  const litStop =
    restEmphasis === null || spotlit === null ? null : focus ? 'focus' : 'picked'
  useLayoutEffect(() => setLitStop(litStop), [litStop, setLitStop])
  const focusKey = focus === null ? null : JSON.stringify(focus)
  const spotlitKey = spotlit === null ? null : JSON.stringify(spotlit)
  const value = useMemo(
    () => ({ focus, setFocus, spotlit }),
    // Compared by what they are on, so a new object for the same target renders nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focusKey, setFocus, spotlitKey],
  )
  return <ChartFocusContext value={value}>{children}</ChartFocusContext>
}

/** Half the width the keys bring into view around a mark of a chart that scrolls, in px. */
const REVEAL_HALF = 8

/** Where the pointer is on the plot: in px from its top left, with its size. */
function plotPointOf(event: {
  clientX: number
  clientY: number
  currentTarget: HTMLElement
}) {
  const box = event.currentTarget.getBoundingClientRect()
  return {
    x: event.clientX - box.left,
    y: event.clientY - box.top,
    width: box.width,
    height: box.height,
  }
}

/**
 * The layer that takes the pointer and the keys. By keyboard the plot is one
 * stop, a slider over what the reader reaches, as the WAI-ARIA slider
 * pattern has it: the reader says where each key goes, and a screen reader
 * hears what each stop holds as the slider's value. With things to pick, a
 * press, Enter or Space picks the one reached. The tooltip's one trigger
 * fills it.
 */
function ChartBrowse({
  reader,
  agentRef,
}: {
  reader: ChartBrowseReader
  /** Where the browse stop's moves go for the chart's agent primitive, as the keys run them. */
  agentRef: RefObject<ChartAgentMoves | null>
}) {
  const {
    reader: { holds, items },
    status,
    messages,
    plot,
    selectable,
    picked,
    togglePicked,
    tooltip,
  } = useChartRootValue()
  const { focus, setFocus } = useChartFocus()
  // Where the keys start from when focus comes back: the last stop they reached.
  const [last, setLast] = useState<ChartTarget | null>(null)
  // Whether the keys opened something, so they start again from its first stop once it shows.
  const [restart, setRestart] = useState(false)
  const ready = status === 'ready'
  const held = (target: ChartTarget | null) =>
    target !== null && holds(target) ? target : null
  const resting = held(last) ?? held(picked) ?? reader.start
  const reached = focus ?? resting
  useLayoutEffect(() => {
    if (!restart) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first stop is the new view's, known once the zoom has rendered
    setRestart(false)
    setLast(null)
    setFocus(reader.start)
  }, [restart, reader, setFocus])

  // The moves the keys and an agent share.
  const reach = (next: ChartTarget) => {
    setLast(next)
    setFocus(next)
  }
  /** Opens `target`, as Enter does, and starts the keys again from the new view's first stop; false when it doesn't open. */
  const openAt = (target: ChartTarget) => {
    const zoom = reader.open(target)
    if (!zoom) return false
    zoom()
    setRestart(true)
    return true
  }
  /** Goes back out, as Escape does once nothing is lit; false when there is nowhere to go. */
  const goBack = () => {
    if (!reader.back) return false
    reader.back()
    setLast(null)
    return true
  }
  // An agent's focus brings its stop into view, as the keys do, though the plot doesn't hold focus.
  const agentReveal = useRef(false)
  useLayoutEffect(() => {
    // A row by its key, and the name an agent knows it by.
    const rowOf = (key: string) => {
      const name = reader.table.rows.find((row) => row.key === key)?.name ?? key
      const target = items.find((each) => targetKey(each) === key && holds(each))
      if (!target) throw new Error(`No row "${name}" in the chart now.`)
      return { target, name }
    }
    agentRef.current = {
      focus: (key) => {
        agentReveal.current = true
        reach(rowOf(key).target)
      },
      // As Enter: what opens opens, and on a chart with things to pick, the row is picked or let go.
      open: (key) => {
        const { target, name } = rowOf(key)
        if (openAt(target)) return
        if (!selectable(target)) throw new Error(`"${name}" doesn't open.`)
        togglePicked(target)
      },
      // As Escape: the tooltip closes first, and only then does what was opened close.
      back: () => {
        if (focus !== null) {
          setFocus(null)
          return
        }
        if (!goBack()) throw new Error('Nothing is focused or opened.')
      },
    }
  })
  useLayoutEffect(
    () => () => {
      agentRef.current = null
    },
    [agentRef],
  )
  // In a chart that scrolls sideways, the keys bring the mark they reach into view, clear of
  // the axes that stay at its sides; the pointer only lights what is already in view.
  const anchor = focus === null ? null : reader.anchor(focus)
  const anchorX = anchor && anchor.x + anchor.width / 2
  const focusKey = focus === null ? null : targetKey(focus)
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (focusKey === revealed.current) return
    revealed.current = focusKey
    const byAgent = agentReveal.current
    agentReveal.current = false
    const element = plot.current
    const frame = element?.parentElement
    if (
      anchorX === null ||
      !element ||
      !frame ||
      !(byAgent || element.matches(':focus-visible'))
    )
      return
    if (frame.scrollWidth <= frame.clientWidth) return
    const box = element.getBoundingClientRect()
    const x = box.left + anchorX * box.width
    frame.scrollTo({
      // From where it is now, so a glide still running for the last key is replaced.
      left:
        frame.scrollLeft +
        revealBy(inView(frame), {
          left: x - REVEAL_HALF,
          right: x + REVEAL_HALF,
        }),
      behavior: revealBehavior(frame),
    })
  }, [focusKey, anchorX, plot])

  const point = (event: {
    clientX: number
    clientY: number
    currentTarget: HTMLElement
  }) => {
    if (!ready) return
    const target = reader.targetAt(plotPointOf(event))
    setFocus(target)
    // The keys come back to where the pointer was, without the series it was over.
    const rest =
      target?.kind === 'datum' ? { kind: 'x' as const, key: target.key } : target
    if (held(rest)) setLast(rest)
  }

  const className = cn(
    'focus-visible:ring-ring/50 relative z-30 min-h-0 min-w-0 rounded-(--control-radius-capped) focus-visible:outline-hidden [grid-area:plot] focus-visible:ring-3 group-data-scrolls/chart:focus-visible:ring-inset group-data-scrolls/chart:forced-colors:focus-visible:-outline-offset-2',
    reader.orientation === 'horizontal' ? 'touch-pan-y' : 'touch-pan-x',
  )
  // The slider only while there is something to step through, so a screen reader doesn't
  // find a disabled one beside the note that says why.
  if (!ready) {
    return (
      <div
        ref={plot as Ref<HTMLDivElement>}
        tabIndex={-1}
        data-slot='chart-columns'
        data-chart-plot=''
        className={className}
      />
    )
  }

  return (
    <div
      ref={plot as Ref<HTMLDivElement>}
      role='slider'
      tabIndex={0}
      aria-label={messages.browse}
      aria-orientation={reader.orientation}
      aria-valuemin={1}
      aria-valuemax={Math.max(1, reader.stops)}
      aria-valuenow={reached === null ? 1 : reader.rank(reached)}
      aria-valuetext={reached === null ? '' : reader.describe(reached)}
      data-slot='chart-columns'
      data-chart-plot=''
      className={className}
      onPointerMove={point}
      onPointerDown={point}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setFocus(null)
      }}
      onClick={(event) => {
        if (!ready) return
        const target = reader.targetAt(plotPointOf(event))
        const zoom = target === null ? null : reader.open(target)
        if (zoom) {
          zoom()
          return
        }
        const pressed = held(target)
        if (pressed && selectable(pressed)) togglePicked(pressed)
      }}
      onFocus={(event) => {
        if (ready && event.currentTarget.matches(':focus-visible')) setFocus(resting)
      }}
      onBlur={() => setFocus(null)}
      onKeyDown={(event) => {
        if (!ready || reached === null) return
        if (event.key === 'Escape' && focus !== null) {
          // Only the tooltip closes, not a dialog or popover the chart sits in.
          event.preventDefault()
          event.stopPropagation()
          setFocus(null)
          return
        }
        if (event.key === 'Escape' && reader.back) {
          event.preventDefault()
          event.stopPropagation()
          goBack()
          return
        }
        if ((event.key === 'Enter' || event.key === ' ') && openAt(reached)) {
          event.preventDefault()
          return
        }
        const next = reader.step(reached, event.key)
        if (next !== null) {
          event.preventDefault()
          reach(next)
          return
        }
        if ((event.key === 'Enter' || event.key === ' ') && selectable(reached)) {
          event.preventDefault()
          togglePicked(reached)
          setFocus(reached)
        }
      }}
    >
      <TooltipTriggerPrimitive
        controller={tooltip}
        render={
          <span
            aria-hidden
            className='pointer-events-none absolute inset-0 rounded-(--control-radius-capped)'
          />
        }
      />
    </div>
  )
}

/** The data as a table for screen readers, which the chart's picture doesn't reach. */
function ChartDataTable({ table }: { table: ChartTable }) {
  const { status, messages } = useChartRootValue()
  if (status !== 'ready') return null
  // The table sits in a hidden box: a table grows to fit its cells past `sr-only`'s 1px.
  return (
    <div className='sr-only'>
      <table aria-label={messages.table}>
        <thead>
          <tr>
            <th scope='col'>{table.header}</th>
            {table.columns.map((column, at) => (
              // oxlint-disable-next-line react/no-array-index-key -- the columns are fixed
              <th key={at} scope='col'>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.key}>
              <th scope='row'>{row.name}</th>
              {row.cells.map((cell, at) => (
                // oxlint-disable-next-line react/no-array-index-key -- the columns are fixed
                <td key={at}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {table.footer.length > 0 && (
          <tfoot>
            <tr>
              <th scope='row'>{messages.total}</th>
              {table.footer.map((cell, at) => (
                // oxlint-disable-next-line react/no-array-index-key -- the columns are fixed
                <td key={at}>{cell}</td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

/** What stands over the plot where its marks would be. */
const plotNoteClassName =
  'relative z-40 flex min-h-0 flex-col items-center justify-center gap-2 p-4 text-center [grid-area:plot]'

/** What a chart with no data says: `empty`, or its message. */
function ChartEmptyNote({ empty }: { empty?: ReactNode }) {
  const { messages } = useChartRootValue()
  return empty ?? <p className='text-muted-foreground text-sm'>{messages.empty}</p>
}

/**
 * What shows over the plot while there is nothing to draw, and what a
 * screen reader hears as that changes: a loading note (the chart draws its
 * own placeholder), the error and a way to try again, `empty` when there's
 * no data, or a way back when every series is hidden.
 */
function ChartStatusOverlay({ empty }: { empty?: ReactNode }) {
  const { status, series, setHidden, label, messages, error, onRetry } =
    useChartRootValue()
  const overlay = useRef<HTMLDivElement>(null)
  const was = useRef(status)
  useEffect(() => {
    if (was.current === status) return
    if (status === 'loading') announce(messages.loading)
    else if (status === 'error') announce(messages.error)
    else if (was.current === 'loading' || was.current === 'error')
      announce(status === 'empty' ? messages.empty : messages.loaded(label))
    was.current = status
  })
  const focusPlot = (run: () => void) => {
    // The button goes once the chart shows or loads again, so focus moves to the legend, or
    // to the plot (`data-chart-plot`), which keeps it while the chart loads.
    const figure = overlay.current?.closest('figure')
    flushSync(run)
    figure
      ?.querySelector<HTMLElement>('[data-slot=chart-legend] button, [data-chart-plot]')
      ?.focus()
  }
  return (
    <>
      {(status === 'empty' || status === 'hidden' || status === 'error') && (
        <div ref={overlay} data-slot='chart-status' className={plotNoteClassName}>
          {status === 'empty' && <ChartEmptyNote empty={empty} />}
          {status === 'error' && (
            <>
              {typeof error === 'string' || error === true ? (
                <p className='text-muted-foreground text-sm'>
                  {error === true ? messages.error : error}
                </p>
              ) : (
                error
              )}
              {onRetry && (
                <Button size='xs' variant='outline' onClick={() => focusPlot(onRetry)}>
                  {messages.retry}
                </Button>
              )}
            </>
          )}
          {status === 'hidden' && (
            <>
              <p className='text-muted-foreground text-sm'>{messages.allHidden}</p>
              <Button
                size='xs'
                variant='outline'
                onClick={() => focusPlot(() => setHidden([]))}
              >
                {messages.showAll(series.length)}
              </Button>
            </>
          )}
        </div>
      )}
    </>
  )
}

/**
 * The chart's `<figure>`, named by its `label`: the series' colours, the
 * parts written inside it, then, on a chart the pointer and the keys browse
 * (`reader.browse`), the layer that takes them, the status, and the data
 * table. A chart whose marks are read and reached as they are, such as a bar
 * list's rows, each a link or a button of its own, gives `plot` to the
 * element that holds them.
 */
function ChartFrame({
  root,
  focus,
  slot,
  description,
  empty,
  measuring,
  inset,
  className,
  children,
  ref,
  style,
  ...props
}: Omit<ComponentProps<'figure'>, 'ref'> & {
  root: ChartRootValue
  focus: ChartFocusProps
  slot: string
  description?: string
  empty?: ReactNode
  /**
   * Whether its scales wait for the plot's size, as labels past the bars
   * do: until the plot is measured, everything but the legend holds its
   * place unseen rather than show a range that then shifts.
   */
  measuring: boolean
  /** The px kept clear inside each edge of the plot, as `--chart-inset`, for marks drawn round a point. */
  inset: number
  ref?: Ref<HTMLElement>
}) {
  const figure = root.root
  const figureRef = useMemo(() => mergeRefs(figure, ref, markMounted), [figure, ref])
  const descriptionId = `${root.id}-description`
  const { browse } = root.reader
  const agent = useChartAgent(root.status, browse)
  const text = usePart(
    agent.handle,
    'description',
    {},
    { id: descriptionId, className: 'sr-only', children: description },
    'p',
  )
  const frame = usePart(
    agent.handle,
    'root',
    {},
    {
      render: <figure ref={figureRef} />,
      // ui-sdk names the figure `data-slot='chart'`; the chart's own name is an attribute of its own.
      [`data-${slot}`]: '',
      'data-chart': root.id,
      'data-measuring': measuring ? '' : undefined,
      'data-resting': root.resting ? '' : undefined,
      'aria-label': root.label,
      // Yours, as you pass them, come after the chart's own, as on any element.
      ...props,
      // Your description, beside the chart's own.
      'aria-describedby':
        [props['aria-describedby'], description ? descriptionId : null]
          .filter(Boolean)
          .join(' ') || undefined,
      className: cn(
        chartFrameClassName,
        // Waiting for the plot's size, everything but the legend holds its place unseen.
        'data-measuring:*:not-data-[slot=chart-legend]:invisible',
        // The server draws left to right, so a page in right to left shows it only once it has read its direction.
        'rtl:not-data-mounted:*:invisible',
        className,
      ),
      style: inset
        ? ({ '--chart-inset': `${inset}px`, ...style } as CSSProperties)
        : style,
      children: (
        <>
          <ChartStyle id={root.id} config={root.config} series={root.series} />
          {description && text}
          {children}
          {browse && <ChartBrowse reader={browse} agentRef={agent.moves} />}
          <ChartStatusOverlay empty={empty} />
          {browse && <ChartDataTable table={browse.table} />}
        </>
      ),
    } as PartProps<'figure'>,
    'figure',
  )
  return (
    <ChartRootContext value={root}>
      <ChartFocus root={root} {...focus}>
        {frame}
      </ChartFocus>
    </ChartRootContext>
  )
}

/**
 * The chart's agent primitive (`registry/lib/chart-agent.ts`): its status
 * and data table, and, on a chart the keys browse, the browse stop's moves,
 * which `ChartBrowse` hands in as it renders.
 */
function useChartAgent(status: ChartStatus, browse: ChartBrowseReader | null) {
  const [moves] = useState<RefObject<ChartAgentMoves | null>>(() => ({
    current: null,
  }))
  const [delegate] = useState<ChartAgentMoves>(() => {
    const current = () => {
      if (!moves.current) throw new Error('The chart has nothing to browse now.')
      return moves.current
    }
    return {
      focus: (key) => current().focus(key),
      open: (key) => current().open(key),
      back: () => current().back(),
    }
  })
  // Whether a chart browses is fixed for its life, so it keeps one primitive.
  const handle = usePrimitive(browse ? chartPrimitive : stillChart, {
    status,
    table: browse?.table ?? null,
    moves: browse ? delegate : null,
  })
  return { handle, moves }
}

/** The px between a mark and its tooltip. */
const TOOLTIP_OFFSET = 8

/** Whether neither end of a mark, from `left` to `right` px across a page `page` px wide, holds a tooltip `width` px wide. */
function noRoomBeside(
  { left, right }: { left: number; right: number },
  width: number,
  page: number,
) {
  const needed = width + TOOLTIP_OFFSET + POPUP_COLLISION_PADDING
  return left < needed && page - right < needed
}

/**
 * A tooltip's lines, one under another, at least `--tooltip-lines` wide where the
 * screen has the room. On a phone the column shrinks with the box, so a long row
 * wraps or truncates inside it instead of running past its edge.
 */
const tooltipStackClassName =
  // `--spacing(5)` is the box's own padding, at both sides.
  'grid min-w-[min(var(--tooltip-lines,--spacing(36)),calc(var(--popup-available-width,100vw)_-_--spacing(5)))] grid-cols-1 gap-1'

/** A tooltip's first line, such as its date, in its own order whatever the page's direction. */
function TooltipTitle({ children }: { children: ReactNode }) {
  return (
    <div className='font-medium'>
      <bdi>{children}</bdi>
    </div>
  )
}

/**
 * The tooltip's box, for a chart's `Tooltip`, which holds it against
 * `anchor`, where the marks it shows are; inside a `GlideGroupMemory`, it
 * slides as the anchor moves. The Tooltip component draws the same box.
 */
function ChartTooltipBox({
  className,
  children,
  side = 'top',
  align = 'center',
  sideOffset = 6,
  ...props
}: Omit<ComponentProps<typeof TooltipContentPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
}) {
  return (
    <TooltipContentPrimitive
      side={side}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={POPUP_COLLISION_PADDING}
      arrowPadding={0}
      // Never under the pointer: the plot beneath keeps it, so the tooltip never closes itself.
      // ui-sdk keeps the room on screen to the popup itself, so it is handed on to the content.
      className={cn(
        tooltipBoxClassName,
        'pointer-events-none [--popup-available-width:var(--available-width)]',
      )}
      {...props}
    >
      <TooltipSurface />
      <GlideContent>
        <div className={cn(tooltipLabelClassName, className)}>{children}</div>
      </GlideContent>
    </TooltipContentPrimitive>
  )
}

/**
 * The reading direction around `root`'s element, read once it is on the page
 * and again whenever a `dir` on the page changes, so a chart in a box of its
 * own direction follows that box. It reads the element's parent unless the
 * element has a `dir` of its own: a chart that scrolls sideways sets the
 * opposite direction on its element, and reading that would flip it. A new direction
 * mirrors the chart at once, so a right-to-left page never sees it slide
 * across on load.
 */
function useReadingDirection(root: RefObject<HTMLElement | null>): ReadingDirection {
  const [direction, setDirection] = useState<ReadingDirection>('ltr')
  const shown = useRef(direction)
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const resizing = holdResizing(element)
    const read = (commit: (apply: () => void) => void) => {
      const next = isRTL(
        element.hasAttribute('dir') ? element : (element.parentElement ?? element),
      )
        ? 'rtl'
        : 'ltr'
      if (next === shown.current) return
      shown.current = next
      resizing.hold()
      commit(() => setDirection(next))
    }
    // Here React commits before paint; a `dir` that changes later commits at
    // once, so the hold is still on when the browser restyles.
    read((apply) => apply())
    const observer = new MutationObserver(() => read(flushSync))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['dir'],
      subtree: true,
    })
    return () => {
      observer.disconnect()
      resizing.stop()
    }
  }, [root])
  return direction
}

export {
  SeriesKey,
  tooltipStackClassName,
  TooltipTitle,
  ChartTooltipBox,
  noRoomBeside,
  TOOLTIP_OFFSET,
  type ChartBrowseReader,
  type ChartItem,
  type ChartFocusProps,
  type ChartFocusValue,
  ChartEmptyNote,
  ChartFrame,
  type ChartFormat,
  ChartGroup,
  ChartLegendToggles,
  type ChartMessages,
  type ChartMoves,
  type ChartAnchor,
  type ChartReader,
  type ChartRootProps,
  type ChartRootState,
  type ChartRootValue,
  ChartStyle,
  ChartSvgPattern,
  ChangeText,
  ChartNumber,
  chartFrameClassName,
  chartSideRoomClassName,
  defaultMessages,
  drawingFrame,
  drawingSize,
  forcedSeriesColor,
  forcedSeriesColors,
  forcedSeriesTextColor,
  isMeasured,
  formatterOf,
  labelOnClassName,
  litLayerClassName,
  litNameClassName,
  useHeld,
  type MoveRole,
  type MoveRun,
  patternImage,
  patternStyle,
  patternUnderLabelClassName,
  percent,
  plotLayerClassName,
  plotNoteClassName,
  type PlotPoint,
  type PointsMove,
  seriesColor,
  signedWriter,
  isPale,
  keyColor,
  keyFadeClassName,
  stepBackInkClassName,
  stepBackLayerClassName,
  stepBackScopeClassName,
  Swatch,
  swatchClassName,
  swatchStyle,
  tooltipQuietClassName,
  reversedShare,
  useBefore,
  useChartFocus,
  useChartGroup,
  useChartMoves,
  useChartRoot,
  useChartRootValue,
  useFromRest,
  useLeaving,
  usePointsMove,
}
