'use client'

import {
  type CategoryChartProps,
  type EntrancePhase,
  figureProps,
  IndexActive,
  pickedName,
  rootPick,
  seriesName,
  ShareTooltipContent,
  useChartActive,
  useChartLife,
  useChartLoad,
  useChartPick,
  useIndexFocus,
  useLeavingItems,
} from '@/lib/chart-base'
import type { ChartConfig, ChartDatum, ChartPattern } from '@/lib/chart-math'
import {
  ChartFrame,
  type ChartRootValue,
  drawingSize,
  forcedSeriesColor,
  isMeasured,
  labelOnClassName,
  patternStyle,
  patternUnderLabelClassName,
  plotLayerClassName,
  type PlotPoint,
  stepBackInkClassName,
  Swatch,
  useChartRootValue,
} from '@/lib/chart-root'
import {
  centreOf,
  headerFit,
  LABEL_PADDING,
  labelFit,
  type LaidTile,
  tileAt,
  type TileBox,
  type TileLayout,
  tileLayout,
  tileMoves,
  type TileNode,
  tileTree,
  topColor,
  viewShape,
  viewTiles,
} from '@/lib/chart-tiles'
import {
  TreeZoomContext,
  TreeZoomPath,
  useTreeZoomRoot,
} from '@/lib/chart-tree-path'
import { treeItem, type TreeStop, treeReader } from '@/lib/chart-tree-reader'
import { numberFormatter } from '@/lib/number-format'
import {
  placeholderBreatheClassName,
  placeholderFillClassName,
} from '@/lib/placeholder'
import { type ComponentProps, type CSSProperties, memo, useState } from 'react'

import { cn } from '@/lib/utils'

/*
 * The Treemap chart: a whole as nested tiles, each as large as its value. A
 * row's `children` are its tiles, so the chart shows the groups of the part
 * in view, each with a header and its tiles inside, coloured by the top of
 * the tree they are under. A press on a group zooms into it until it fills
 * the chart, and the way back out, Escape, or the path above the chart zoom
 * out again. The tile under the pointer or the keys stays bright while the
 * rest step back, and new data moves every tile from where it is. Each tile
 * is a layer as large as the plot, cut to its box, so moving and resizing
 * it is one property that turns back from wherever it is.
 */

interface TreemapChartProps extends Omit<
  CategoryChartProps,
  | 'domain'
  | 'tickCount'
  | 'tickValues'
  | 'allowDecimals'
  | 'ordered'
  | 'selected'
  | 'defaultSelected'
  | 'onSelectedChange'
  | 'color'
> {
  /** The key of each row's value in the data. A row with `children` is worth them added up. */
  dataKey: string
  /** What the values are, such as "Cost": the tooltip's and the data table's word for them. */
  valueLabel?: string
  /** The part zoomed into, as the `index` values from the top down to it; `[]`, the whole, by default. */
  zoom?: string[]
  defaultZoom?: string[]
  onZoomChange?: (zoom: string[]) => void
  /** What each tile writes on itself, where it has the room: its name and value, its name, or nothing. */
  labels?: 'value' | 'name' | 'none'
  /** A tile's own colour, such as one for its value, in place of its group's; `undefined` keeps the group's. */
  color?: (row: ChartDatum, index: number) => string | undefined
  /**
   * How the tiles arrive the first time the chart comes into view: growing
   * from their centres, or simply there, the default, since a page that
   * loads doesn't animate into place.
   */
  entrance?: 'draw' | 'none'
}

const treemapChartKeys = [
  'dataKey',
  'valueLabel',
  'zoom',
  'defaultZoom',
  'onZoomChange',
  'labels',
  'color',
  'entrance',
]

/** The room between two groups, on top of the room between two tiles, in px. */
const GROUP_GAP = 4

/** How far from a tile, in px, the pointer still lights it: across the room between groups. */
const NEAR_TILE = 8

/** A tile the chart draws: a stop in view, or one leaving, which keeps its last place. */
type TreemapStop = TreeStop & { leaving: boolean }

/**
 * The chart's root: the tree from the rows, the part of it in view, and its
 * tiles laid out in the plot, with the frame its path, legend and tooltip
 * draw in.
 */
function TreemapChart(props: TreemapChartProps) {
  const {
    data,
    index,
    dataKey,
    config,
    valueLabel,
    labels = 'value',
    color,
    entrance = 'none',
    description,
    empty,
    className,
    ref,
  } = props
  const tree = tileTree(data, index, dataKey)
  const { state, groups, hidden, view, nameOf, valueOf, zoomTo } = useTreeZoomRoot(
    props,
    tree,
    { entrance: entrance !== 'none' },
  )
  const { messages: words, valueText, locale, direction, moves } = state
  /** A tile's name as the table and a screen reader give it: its group's label for a top. */
  const stopName = (name: unknown) => {
    if (props.categoryFormat) return props.categoryFormat(name)
    return seriesName(groups, String(name))
  }

  // The tiles in view, in the order the keys step through them, but those of a hidden group.
  const load = useChartLoad(props)
  const inView = load.placeholder || load.failed ? [] : viewTiles(view)
  const stops: TreeStop[] = inView
    .filter(({ node }) => !hidden.includes(node.path[0] ?? ''))
    .map(({ node }, at) => ({
      id: node.key,
      name: stopName(node.name),
      value: node.value,
      datum: node.datum,
      index: at,
    }))
  const life = useChartLife(
    props,
    state,
    load,
    {
      rows: inView.length,
      shown: state.series.filter((key) => !hidden.includes(key)).length,
      drawn: stops.length,
    },
    { entrance: entrance !== 'none', cascade: null },
  )
  const { status, phase, entered } = life
  // Its props leave out `selected`, so nothing is picked; a press opens or does nothing.
  const pick = useChartPick({}, stops.map(stopId))
  // Every tile that arrives or leaves fades, in full and reduced motion alike, so the chart
  // waits on that before letting one go.
  const tiles = useLeavingItems(moves, stops, stopId)

  const size = drawingSize(state.plotSize)
  const layoutOptions = {
    width: size.width,
    height: size.height,
    groupGap: GROUP_GAP,
    tileGap: 0,
    direction,
    hidden,
  }
  // Zoomed in, the tiles keep the arrangement they had in their group, only bigger.
  const layout = tileLayout(view, {
    ...layoutOptions,
    shape: viewShape(tree, view.path, layoutOptions),
  })
  // The layout shown before this one, kept while what left it finishes leaving.
  const signature = layoutSignature(layout)
  const [held, setHeld] = useState<{
    signature: string
    now: TileLayout
    was: TileLayout | null
  }>({ signature, now: layout, was: null })
  if (held.signature !== signature) setHeld({ signature, now: layout, was: held.now })
  const was = held.signature === signature ? held.was : held.now

  const tileOf = (key: string) =>
    layout.tiles.find((tile) => tile.key === key) ??
    was?.tiles.find((tile) => tile.key === key) ??
    null
  const shownTiles = stops.map((stop) => tileOf(stop.id))
  const viewTotal = layout.tiles.reduce((sum, tile) => sum + tile.node.value, 0)
  const percent = numberFormatter(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  })
  const shareOf = (tile: LaidTile | null) =>
    !tile || viewTotal === 0 ? 0 : tile.node.value / viewTotal
  const label = valueLabel ?? words.value
  const groupText = (tile: LaidTile | null) => (tile?.group ? nameOf(tile.group) : '')
  const tileText = (tile: LaidTile | null) => (tile ? nameOf(tile.node) : '')
  const anyGroup = layout.tiles.some((tile) => tile.group)
  const colorOf = (stop: TreeStop, top: string) =>
    tileColor(state.series, config, top, stop, color)

  /** The tile at a point of the plot, or the nearest one in reach, or the header of a group there. */
  const under = (point: PlotPoint) =>
    tileAt(point, {
      width: point.width,
      height: point.height,
      groups: layout.groups,
      tiles: shownTiles,
      reach: NEAR_TILE,
    })
  const zoomInto = (group: TileNode | null | undefined) =>
    group && group.children.length > 0 ? () => zoomTo(group.path) : null

  const reader = treeReader({
    stops,
    direction,
    hit: (point) => {
      const found = under(point)
      if (!found) return null
      return 'tile' in found
        ? { kind: 'stop', index: found.tile }
        : { kind: 'group', key: found.group.key }
    },
    openAt: (point) => {
      const found = under(point)
      if (!found) return null
      return 'group' in found
        ? zoomInto(found.group.node)
        : zoomInto(shownTiles[found.tile]?.group)
    },
    open: (stop) => zoomInto(shownTiles[stop.index]?.group),
    back: view.path.length > 0 ? () => zoomTo(view.path.slice(0, -1)) : null,
    // The tooltip sits above the middle of its tile's top edge.
    anchor: (stop) => {
      const tile = shownTiles[stop.index]
      if (!tile) return null
      return {
        x: tile.box.x0,
        y: tile.box.y0,
        width: tile.box.x1 - tile.box.x0,
        height: tile.box.y1 - tile.box.y0,
        side: 'top',
      }
    },
    words: {
      describe: (stop) => {
        const tile = shownTiles[stop.index] ?? null
        const name = pickedName(stop.name, pick.picked === stop.id, words)
        if (!tile) return `${name}: `
        const value = `${label} ${valueOf(tile.node)}, ${percent.format(shareOf(tile))}`
        return `${name}: ${tile.group ? `${groupText(tile)}, ${value}` : value}`
      },
      table: {
        header: words.category,
        columns: [...(anyGroup ? [words.group] : []), label, words.share],
        rows: stops.map((stop) => {
          const tile = shownTiles[stop.index] ?? null
          return {
            key: stop.id,
            name: stop.name,
            cells: [
              ...(anyGroup ? [groupText(tile)] : []),
              tile ? valueOf(tile.node) : words.noValue,
              percent.format(shareOf(tile)),
            ],
          }
        }),
        footer: [
          ...(anyGroup ? [''] : []),
          valueText(viewTotal),
          percent.format(viewTotal === 0 ? 0 : 1),
        ],
      },
      tooltip: (stop) => {
        const tile = shownTiles[stop.index]
        if (!tile) return null
        const slot = state.series.indexOf(tile.top)
        return (
          <ShareTooltipContent
            chart={state}
            category={treeItem(stop)}
            name={tile.group ? `${groupText(tile)} / ${tileText(tile)}` : tileText(tile)}
            rows={[
              {
                label: null,
                value: valueOf(tile.node),
                share: percent.format(shareOf(tile)),
              },
            ]}
            swatch={
              <Swatch color={colorOf(stop, tile.top)} slot={slot === -1 ? 0 : slot} />
            }
          />
        )
      },
    },
  })
  const root: ChartRootValue = {
    ...state,
    status,
    reader,
    markerOf: () => null,
    ...rootPick(pick, 'node', reader.holds),
  }
  const { focusProps, toldRef } = useIndexFocus(reader.items, props)

  const moved = tileMoves(was, layout)
  return (
    <TreeZoomContext value={{ tree, view, zoomTo, nameOf }}>
      <ChartFrame
        root={root}
        focus={focusProps}
        ref={ref}
        slot='treemap-chart'
        description={description}
        empty={empty}
        measuring={false}
        inset={0}
        data-orientation='vertical'
        className={className}
        {...figureProps(props, treemapChartKeys)}
      >
        <IndexActive items={reader.items} active={props} toldRef={toldRef}>
          <TreemapTiles
            layout={layout}
            was={was}
            moves={moved}
            tiles={tiles}
            stops={stops}
            shownTiles={shownTiles}
            labels={labels}
            phase={phase}
            entered={entered}
            colorOf={colorOf}
            nameOf={nameOf}
          />
          {props.children}
          {load.placeholder && <TreemapPlaceholder />}
        </IndexActive>
      </ChartFrame>
    </TreeZoomContext>
  )
}

function stopId(stop: TreeStop) {
  return stop.id
}

/** What tells one layout from another: the view, and every box, to a tenth of a px at 1000px. */
function layoutSignature(layout: TileLayout) {
  const boxes = [...layout.groups, ...layout.tiles]
    .map(({ key, box }) =>
      [key, box.x0, box.y0, box.x1, box.y1].map((part) =>
        typeof part === 'number' ? part.toFixed(4) : part,
      ),
    )
    .join('|')
  return `${layout.view.key}#${boxes}`
}

/** A tile's colour: its own from `color`, or its top's. */
function tileColor(
  series: readonly string[],
  config: ChartConfig,
  top: string,
  stop: TreeStop,
  color: TreemapChartProps['color'],
) {
  return color?.(stop.datum, stop.index) || topColor(series, config, top)
}

/** The largest corner a tile takes on its own, in px, past which it would cut the label `LABEL_PADDING` in from it. */
const MOST_RADIUS = 20

/**
 * A box as the `clip-path` of a layer as large as the plot, which must be a
 * size container: inset by half the room between tiles on each side, its
 * corners rounded by `--treemap-chart-radius`, never past a quarter of its
 * smaller side and never quite square, so a move between boxes stays one
 * transition (as a bar's, `barClipPath`).
 */
function tileClip(box: TileBox): string {
  const half = 'var(--treemap-chart-gap, 2px) / 2'
  // A quarter of the smaller side at most, so a small tile stays a tile, never a pill.
  const across = round((box.x1 - box.x0) * 25)
  const down = round((box.y1 - box.y0) * 25)
  const radius = `max(0.01px, min(var(--treemap-chart-radius, min(var(--control-radius-xs), ${MOST_RADIUS}px)), ${across}cqw - ${half}, ${down}cqh - ${half}))`
  return `inset(calc(${round(box.y0 * 100)}cqh + ${half}) calc(${round((1 - box.x1) * 100)}cqw + ${half}) calc(${round((1 - box.y1) * 100)}cqh + ${half}) calc(${round(box.x0 * 100)}cqw + ${half}) round ${radius})`
}

/** Where a box's label sits: its reading start corner, from the plot's start. */
function labelAt(box: TileBox, direction: 'ltr' | 'rtl') {
  const x = direction === 'rtl' ? box.x1 - 1 : box.x0
  return `${round(x * 100)}cqw ${round(box.y0 * 100)}cqh`
}

/** A fraction written to four decimals, enough for a plot thousands of px long. */
function round(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

/**
 * Every tile, in its group's colour, stepping back while another is lit or
 * another group is brought forward, with its label written on it where it
 * fits. A tile that arrives grows from where the move says, and one that
 * leaves goes to where it says, then fades.
 */
function TreemapTiles({
  layout,
  was,
  moves,
  tiles,
  stops,
  shownTiles,
  labels,
  phase,
  entered,
  colorOf,
  nameOf,
}: {
  layout: TileLayout
  was: TileLayout | null
  moves: ReturnType<typeof tileMoves>
  /** Every tile to draw, the leaving ones too. */
  tiles: readonly TreemapStop[]
  /** The tiles in view, in the order the keys step through them. */
  stops: readonly TreeStop[]
  shownTiles: readonly (LaidTile | null)[]
  labels: 'value' | 'name' | 'none'
  phase: EntrancePhase
  entered: boolean
  colorOf: (stop: TreeStop, top: string) => string
  nameOf: (node: TileNode) => string
}) {
  const chart = useChartRootValue()
  const { spotlit } = useChartActive()
  // Squarify follows the plot's shape, so until it is measured there is no layout to draw:
  // a guess would rearrange itself once the page is running.
  if (chart.status === 'empty' || !isMeasured(chart.plotSize)) return null
  const size = drawingSize(chart.plotSize)
  const lit = spotlit === null ? null : (stops[spotlit]?.id ?? null)
  const stack = stackOrder(layout, was)
  return (
    <div
      data-slot='treemap-chart-tiles'
      aria-hidden
      className={cn(plotLayerClassName, 'z-10')}
    >
      <TreemapHeaders
        layout={layout}
        was={was}
        moves={moves}
        nameOf={nameOf}
        stack={stack}
        stops={stops}
        shownTiles={shownTiles}
        entered={entered}
      />
      {tiles.map((stop) => {
        const key = stop.id
        const tile =
          (stop.leaving ? null : shownTiles[stop.index]) ??
          layout.tiles.find((one) => one.key === key) ??
          was?.tiles.find((one) => one.key === key)
        if (!tile) return null
        const top = tile.top
        const to = stop.leaving ? (moves.to.get(key) ?? centreOf(tile.box)) : tile.box
        const shown = phase === 'waiting' ? centreOf(tile.box) : to
        // A label drawn for the first time on a tile that stays starts where the tile was.
        const from =
          moves.from.get(key) ??
          was?.tiles.find((one) => one.key === key)?.box ??
          tile.box
        const width = (tile.box.x1 - tile.box.x0) * size.width
        const height = (tile.box.y1 - tile.box.y0) * size.height
        const name = nameOf(tile.node)
        const value = chart.valueText(tile.node.value)
        const fit = labelFit(
          width,
          height,
          chart.textWidth(name),
          chart.textWidth(value),
          labels,
        )
        const dim =
          (lit !== null && lit !== key) ||
          (chart.emphasis !== null &&
            chart.emphasis !== top &&
            chart.emphasis !== tile.group?.key)
        const slot = chart.series.indexOf(top)
        return (
          <TreemapTile
            key={key}
            layer={stack(tile.group?.key ?? tile.key)}
            clip={tileClip(shown)}
            from={tileClip(from)}
            labelAt={labelAt(shown, chart.direction)}
            labelFrom={labelAt(from, chart.direction)}
            color={colorOf(stop, top)}
            pattern={slot === -1 ? 'solid' : chart.patternOf(top)}
            forced={forcedSeriesColor(slot === -1 ? 0 : slot)}
            dim={dim}
            leaving={stop.leaving}
            waiting={phase === 'waiting'}
            entering={phase === 'entering'}
            name={fit === 'none' ? null : name}
            value={fit === 'value' ? value : null}
          />
        )
      })}
    </div>
  )
}

/**
 * One tile, and its label. Memoised, so a pointer moving between tiles
 * redraws only the ones it lights or dims.
 */
const TreemapTile = memo(function TreemapTile({
  layer,
  clip,
  from,
  labelAt: at,
  labelFrom,
  color,
  pattern,
  forced,
  dim,
  leaving,
  waiting,
  entering,
  name,
  value,
}: {
  /** Where it stacks: above every group before its own, below its header. */
  layer: number
  clip: string
  from: string
  labelAt: string
  labelFrom: string
  color: string
  pattern: ChartPattern
  forced: string | undefined
  dim: boolean
  leaving: boolean
  /** Before the entrance, out of sight at its centre. */
  waiting: boolean
  entering: boolean
  /** The name written on the tile, or none where it doesn't fit. */
  name: string | null
  value: string | null
}) {
  // A tile that has never had room for its words draws no label at all, so a
  // chart of hundreds of small tiles styles only the elements it shows.
  const [labelled, setLabelled] = useState(name !== null)
  if (name !== null && !labelled) setLabelled(true)
  return (
    <div
      data-slot='treemap-chart-tile'
      data-dim={dim ? '' : undefined}
      data-leaving={leaving ? '' : undefined}
      data-waiting={waiting ? '' : undefined}
      data-entering={entering ? '' : undefined}
      className={cn(
        'absolute inset-0 [clip-path:var(--tile-clip)] bg-(--mark-ink) transition-none duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing),var(--motion-layout-fade-easing)] group-data-mounted/chart:transition-[background-color,clip-path,opacity] group-data-mounted/chart:starting:[clip-path:var(--tile-from)] group-data-mounted/chart:starting:opacity-0 data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing),var(--motion-draw-fade-easing)] data-waiting:opacity-0 data-leaving:opacity-0 data-leaving:duration-(--motion-exit-duration) data-leaving:ease-[var(--motion-exit-fade-easing),var(--motion-exit-easing),var(--motion-exit-fade-easing)] motion-reduce:group-data-mounted/chart:transition-[background-color,opacity] motion-reduce:ease-(--motion-layout-fade-easing) motion-reduce:data-entering:ease-(--motion-draw-fade-easing) motion-reduce:data-leaving:ease-(--motion-exit-fade-easing)',
        stepBackInkClassName,
        patternUnderLabelClassName,
        forced,
      )}
      style={
        {
          zIndex: layer,
          '--mark-color': color,
          '--label-on': color,
          // Variables, not `clipPath`, so the class's starting shape isn't overruled by an inline style.
          '--tile-clip': clip,
          '--tile-from': from,
          ...patternStyle(pattern),
        } as CSSProperties
      }
    >
      {labelled && (
        <span
          className='absolute top-0 start-0 size-0 [translate:var(--label-at)] transition-none duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-mounted/chart:transition-[translate] group-data-mounted/chart:starting:[translate:var(--label-from)] in-data-entering:duration-(--motion-draw-duration) in-data-entering:ease-(--motion-draw-easing) in-data-leaving:duration-(--motion-exit-duration) in-data-leaving:ease-(--motion-exit-easing) motion-reduce:group-data-mounted/chart:transition-none'
          style={{ '--label-at': at, '--label-from': labelFrom } as CSSProperties}
        >
          <span
            data-off={name === null ? '' : undefined}
            className={cn(
              'absolute top-0 start-0 flex flex-col items-start leading-4 whitespace-nowrap transition-none group-data-mounted/chart:transition-opacity duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) data-off:opacity-0',
              labelOnClassName,
            )}
            style={
              {
                // Inside the room between tiles, so the words line up with their group's header.
                margin: `calc(var(--treemap-chart-gap, 2px) / 2 + ${LABEL_PADDING}px)`,
              } as CSSProperties
            }
          >
            {/* A label that no longer fits keeps its words while it fades. */}
            <HeldText className='font-medium'>{name}</HeldText>
            <HeldText className='tabular-nums'>{value}</HeldText>
          </span>
        </span>
      )}
    </div>
  )
})

/** Text that keeps what it last said while it goes, so a label fading out keeps its words. */
function HeldText({
  className,
  children,
}: {
  className: string
  children: string | null
}) {
  const [last, setLast] = useState(children)
  if (children !== null && children !== last) setLast(children)
  if (last === null) return null
  return (
    // A value with a unit reads in its own order whatever the page's direction.
    <span
      dir='auto'
      data-off={children === null ? '' : undefined}
      className={cn(
        className,
        'transition-none group-data-mounted/chart:transition-opacity duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) data-off:opacity-0',
      )}
    >
      {last}
    </span>
  )
}

/**
 * Each group's header above its tiles: its name and its worth, where they
 * fit, cut to the group's box as it moves, so a group that leaves takes its
 * header with it.
 */
function TreemapHeaders({
  layout,
  was,
  moves,
  nameOf,
  stack,
  stops,
  shownTiles,
  entered,
}: {
  layout: TileLayout
  was: TileLayout | null
  moves: ReturnType<typeof tileMoves>
  nameOf: (node: TileNode) => string
  stack: (key: string) => number
  stops: readonly TreeStop[]
  shownTiles: readonly (LaidTile | null)[]
  entered: boolean
}) {
  const chart = useChartRootValue()
  const { spotlit } = useChartActive()
  // Until the tiles arrive, their headers wait with them.
  if (chart.status !== 'ready' || !entered) return null
  const size = drawingSize(chart.plotSize)
  const now = new Set(layout.groups.map((group) => group.key))
  const leaving = (was?.groups ?? []).filter((group) => !now.has(group.key))
  const litGroup =
    spotlit !== null && stops[spotlit] ? (shownTiles[spotlit]?.group?.key ?? null) : null
  return (
    <>
      {[...layout.groups, ...leaving].map((group) => {
        const gone = !now.has(group.key)
        const box = gone ? (moves.to.get(group.key) ?? group.box) : group.box
        const from = moves.from.get(group.key) ?? group.box
        const name = nameOf(group.node)
        const value = chart.valueText(group.node.value)
        const fit = group.header
          ? headerFit(
              (group.box.x1 - group.box.x0) * size.width,
              chart.textWidth(name),
              chart.textWidth(value),
            )
          : 'none'
        const quiet =
          (litGroup !== null && litGroup !== group.key) ||
          (chart.emphasis !== null &&
            chart.emphasis !== group.key &&
            chart.emphasis !== group.top)
        return (
          <TreemapHeader
            key={group.key}
            layer={stack(group.key) + 1}
            clip={headerClip(box)}
            from={headerClip(from)}
            at={labelAt(box, chart.direction)}
            labelFrom={labelAt(from, chart.direction)}
            leaving={gone}
            quiet={quiet}
            name={fit === 'none' ? null : name}
            value={fit === 'value' ? value : null}
          />
        )
      })}
    </>
  )
}

/**
 * Where each group stacks among the tiles, by its key, so the order never
 * changes as groups come and go: a group's header just above its own tiles,
 * and the next group's tiles above both, so a header moving with its group
 * never shows over another's tiles. Even numbers; a header takes the odd one
 * above.
 */
function stackOrder(layout: TileLayout, was: TileLayout | null) {
  const keys = new Set<string>()
  for (const shown of [layout, was]) {
    for (const group of shown?.groups ?? []) keys.add(group.key)
    for (const tile of shown?.tiles ?? []) if (!tile.group) keys.add(tile.key)
  }
  const order = new Map([...keys].sort().map((key, at) => [key, at * 2]))
  return (key: string) => order.get(key) ?? 0
}

/** A group's whole box, as a header's `clip-path`, square, so its words are cut where the group's tiles are. */
function headerClip(box: TileBox) {
  return tileClip(box).replace(/ round .*\)$/, ' round 0.01px)')
}

const TreemapHeader = memo(function TreemapHeader({
  layer,
  clip,
  from,
  at,
  labelFrom,
  leaving,
  quiet,
  name,
  value,
}: {
  layer: number
  clip: string
  from: string
  at: string
  labelFrom: string
  leaving: boolean
  quiet: boolean
  name: string | null
  value: string | null
}) {
  return (
    <div
      data-leaving={leaving ? '' : undefined}
      className='absolute inset-0 [clip-path:var(--header-clip)] transition-none duration-(--motion-layout-duration) ease-[var(--motion-layout-easing),var(--motion-layout-fade-easing)] group-data-mounted/chart:transition-[clip-path,opacity] group-data-mounted/chart:starting:[clip-path:var(--header-from)] group-data-mounted/chart:starting:opacity-0 data-leaving:opacity-0 data-leaving:duration-(--motion-exit-duration) data-leaving:ease-[var(--motion-exit-easing),var(--motion-exit-fade-easing)] motion-reduce:group-data-mounted/chart:transition-opacity motion-reduce:ease-(--motion-layout-fade-easing)'
      style={
        {
          zIndex: layer,
          '--header-clip': clip,
          '--header-from': from,
        } as CSSProperties
      }
    >
      <span
        className='absolute top-0 start-0 size-0 [translate:var(--label-at)] transition-none duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-mounted/chart:transition-[translate] group-data-mounted/chart:starting:[translate:var(--label-from)] in-data-leaving:duration-(--motion-exit-duration) in-data-leaving:ease-(--motion-exit-easing) motion-reduce:group-data-mounted/chart:transition-none'
        style={{ '--label-at': at, '--label-from': labelFrom } as CSSProperties}
      >
        <span
          data-quiet={quiet ? '' : undefined}
          // In line with the labels of the tiles below it.
          style={{
            paddingInline: `calc(var(--treemap-chart-gap, 2px) / 2 + ${LABEL_PADDING}px)`,
          }}
          className='text-foreground data-quiet:text-muted-foreground absolute top-0 start-0 flex h-5 items-center gap-2 leading-4 whitespace-nowrap transition-colors duration-(--motion-layout-duration) ease-(--motion-layout-fade-easing) forced-colors:text-[CanvasText]'
        >
          <HeldText className='font-medium'>{name}</HeldText>
          <HeldText className='text-muted-foreground tabular-nums'>{value}</HeldText>
        </span>
      </span>
    </div>
  )
})

/** The tiles in the placeholder's tint, breathing slowly, while the data loads. */
function TreemapPlaceholder() {
  const chart = useChartRootValue()
  if (!isMeasured(chart.plotSize)) return null
  const size = drawingSize(chart.plotSize)
  const layout = tileLayout(PLACEHOLDER_TREE, {
    width: size.width,
    height: size.height,
    groupGap: GROUP_GAP,
    tileGap: 0,
    direction: chart.direction,
  })
  return (
    <div
      data-slot='treemap-chart-placeholder'
      aria-hidden
      className={cn(plotLayerClassName, 'z-10', placeholderBreatheClassName)}
    >
      {layout.tiles.map((tile) => (
        <div
          key={tile.key}
          className={cn('absolute inset-0', placeholderFillClassName)}
          style={{ clipPath: tileClip(tile.box) }}
        />
      ))}
    </div>
  )
}

/** The shape the placeholder's tiles take: a few of falling size, as most treemaps have. */
const PLACEHOLDER_TREE = tileTree(
  [34, 22, 16, 11, 8, 5, 4].map((value, at) => ({ name: String(at), value })),
  'name',
  'value',
)

/**
 * The way back out: the path of the parts above the one in view, the whole
 * first, each a button that zooms out to it, above the plot.
 */
function TreemapPath(props: ComponentProps<'nav'>) {
  return <TreeZoomPath slot='treemap-chart-path' {...props} />
}

export { labelAt, TreemapChart, type TreemapChartProps, TreemapPath, tileClip }
