'use client'

import { AnimatedNumber } from '@/components/kino/animated-number'
import { Button } from '@/components/kino/button'
import {
  type CategoryChartProps,
  figureProps,
  IndexActive,
  rootPick,
  useChartActive,
  useChartLife,
  useChartLoad,
  useChartPick,
  useIndexFocus,
} from '@/lib/chart-base'
import {
  allWhole,
  cascadeAt,
  type ChartDatum,
  numberOf,
  type ReadingDirection,
} from '@/lib/chart-math'
import {
  ChartFrame,
  type ChartFormat,
  type ChartItem,
  type ChartMessages,
  ChartNumber,
  type ChartReader,
  type ChartRootValue,
  formatterOf,
  seriesColor,
  signedWriter,
  stepBackInkClassName,
  useChartRoot,
  useChartRootValue,
} from '@/lib/chart-root'
import { linearScale } from '@/lib/chart-scale'
import type { ChartTarget } from '@/lib/chart-state'
import { useControllable } from '@/lib/controllable'
import { CutTooltip } from '@/lib/cut'
import { flowItemClassName, useFlow } from '@/lib/flow'
import {
  placeholderBreatheClassName,
  placeholderFillClassName,
} from '@/lib/placeholder'
import { markMounted, mergeRefs } from '@/lib/refs'
import { sameOrder } from '@/lib/sort'
import { mergeProps, renderElement } from '@ui-sdk/react/primitive'
import { Toggle as TogglePrimitive } from '@ui-sdk/react/toggle'
import {
  type ComponentProps,
  type CSSProperties,
  type FocusEvent,
  memo,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * The Bar list: a ranked list with a bar behind each row, as long as its
 * value against the largest, such as a site's top pages. Each row writes its
 * value, so there is no tooltip: the row under the pointer or the focus stays
 * bright while the rest step back. A row can be a link or a pick. New values
 * swap the rows into their new order where they are, roll each value and
 * slide each bar to its new length; rows past `limit` wait behind Show more.
 * With `previous`, the row writes its change after its value, and a line
 * along its foot runs as far as it stood before, unless `previousLine` is off.
 */

/** Every word the list says, the chart's and its Show more button's. */
interface BarListMessages extends ChartMessages {
  /** The button that shows the rows past `limit`, with how many there are. */
  showMore: (count: number) => string
  /** The same button once they show. */
  showLess: string
  /** What a row's change is read with, after it: the value it changed from, written. */
  changedFrom: (value: string) => string
}

/** How the rows are ordered: largest first, smallest first, or as the data has them. */
type BarListSort = 'descending' | 'ascending' | 'none'

interface BarListProps extends Omit<
  CategoryChartProps,
  | 'ordered'
  | 'tickCount'
  | 'tickValues'
  | 'allowDecimals'
  | 'patterns'
  | 'hiddenSeries'
  | 'defaultHiddenSeries'
  | 'onHiddenSeriesChange'
  | 'selectedSeries'
  | 'messages'
  | 'color'
> {
  /** How the rows are ordered; largest first by default. */
  sort?: BarListSort
  /** A picture before each row's name, such as a site's icon or a flag, sized by the row. */
  icon?: (row: ChartDatum) => ReactNode
  /** Where each row leads: with one, the row is a link. */
  href?: (row: ChartDatum) => string | undefined
  /** The element a row's link renders, such as your router's `Link`, which takes the row's `href`. */
  linkRender?: ReactElement
  /** A row's own bar colour, in place of the config's. */
  color?: (row: ChartDatum, index: number) => string | undefined
  /** Writes each row's share of the total after its value. */
  share?: boolean
  /**
   * The key of each row's earlier value, such as the month before: a line
   * along the foot of the row runs as far as it, and the row writes its
   * change after its value.
   */
  previous?: string
  /** Whether the line along a row's foot shows its earlier value, with `previous`: on by default, and off for a list that only writes the change. */
  previousLine?: boolean
  /** How a row's change is written, with `previous`: as `format` by default, or a rate's in points. */
  changeFormat?: ChartFormat
  /** How many rows show until Show more is pressed; every row by default. */
  limit?: number
  /** Whether the rows past `limit` show, for a list you control. */
  expanded?: boolean
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  /**
   * How the bars arrive the first time the list comes into view: growing
   * from the start one after another, or simply there, the default, since a
   * page that loads doesn't animate into place.
   */
  entrance?: 'draw' | 'none'
  /** Every word the list says or reads out, for a list in another language. */
  messages?: Partial<BarListMessages>
}

const barListKeys = [
  'sort',
  'icon',
  'href',
  'linkRender',
  'color',
  'share',
  'previous',
  'previousLine',
  'changeFormat',
  'limit',
  'expanded',
  'defaultExpanded',
  'onExpandedChange',
  'entrance',
]

/** How long the placeholder's bars are, as fractions of the row: a typical ranking, knowing nothing of the data. */
const PLACEHOLDER_LENGTHS = [0.92, 0.7, 0.54, 0.4, 0.3] as const

/** A row of the data, as the list keeps it. */
type BarListItem = ChartItem & { datum: ChartDatum }

/** What a row shows, worked out once by the root. */
interface BarListRowData {
  item: BarListItem
  /** Its place in the list, from the top. */
  rank: number
  value: number | null
  /** Its share of the total, from 0 to 1. */
  share: number
  clip: string
  from: string
  color: string
  /** Whether the list writes changes, with `previous`: then every row holds the change's column. */
  compared: boolean
  /** Its earlier value, with `previous`. */
  before: number | null
  /** How far the line that marks its earlier value runs, as a `transform`, or null with none. */
  previousLine: string | null
  icon: ReactNode
  href: string | undefined
  delay: string | undefined
}

/** The rows of a list that loads or failed: one array, so what compares rows sees no change. */
const NO_ROWS: readonly ChartDatum[] = []

/**
 * The list's root: it orders the rows, scales the bars to the largest value
 * (or the end of `domain`), and lays out the frame its rows draw in. It sits
 * on the chart root with no browse layer: each row is a link or a button of
 * its own, which the pointer and the keys reach as they are.
 */
function BarList(props: BarListProps) {
  const {
    data,
    index,
    config,
    domain,
    categoryFormat = String,
    sort = 'descending',
    icon,
    href,
    linkRender,
    color,
    share = false,
    previous,
    previousLine: drawPrevious = true,
    changeFormat,
    limit,
    expanded: expandedProp,
    defaultExpanded = false,
    onExpandedChange,
    entrance = 'none',
    messages,
    activeIndex,
    defaultActiveIndex = null,
    onActiveIndexChange,
    description,
    empty,
    className,
    ref,
  } = props
  const dataKey = Object.keys(config)[0] ?? ''
  const { showMore, showLess, changedFrom, ...chartMessages } = messages ?? {}
  const state = useChartRoot(
    { ...props, messages: { empty: 'No data yet', ...chartMessages } },
    { entrance: entrance !== 'none', heightFromData: true },
  )
  const load = useChartLoad(props)
  const drawn = load.placeholder || load.failed ? NO_ROWS : data
  const shownSeries = state.series.filter((key) => !state.hidden.includes(key))
  const { status, fromPlaceholder, phase } = useChartLife(
    props,
    state,
    load,
    { rows: drawn.length, shown: shownSeries.length, drawn: drawn.length },
    {
      entrance: entrance !== 'none',
      cascade: { variable: '--bar-list-cascade', fallback: 0.8 },
    },
  )
  const current: BarListItem[] = drawn.map((datum, at) => ({
    key: String(datum[index]),
    value: datum[index],
    datum,
    index: at,
  }))
  const keys = current.map((item) => item.key)
  const pick = useChartPick(props, keys)
  const scale = linearScale(
    [0, barListReach(drawn, previous && drawPrevious ? [dataKey, previous] : [dataKey])],
    {
      domain,
      tickCount: 5,
      nice: false,
      allowDecimals: !allWhole(drawn, shownSeries),
    },
  )
  const reader = barListReader(current)
  const root: ChartRootValue = {
    ...state,
    status,
    reader,
    markerOf: noMarker,
    ...rootPick(pick, 'x', reader.holds),
  }
  const active = { activeIndex, defaultActiveIndex, onActiveIndexChange }
  const { focusProps, toldRef } = useIndexFocus(reader.items, active)
  const [expanded, setExpanded] = useControllable(
    expandedProp,
    defaultExpanded,
    onExpandedChange,
  )
  const listId = `${useId()}-rows`

  const values = current.map((item) => numberOf(item.datum[dataKey]))
  const order = barListOrder(values, sort)
  const shares = barListShares(values)
  const most = limit === undefined ? order.length : Math.max(0, Math.floor(limit))
  const shownCount = expanded ? order.length : Math.min(order.length, most)
  const waiting = phase === 'waiting'
  const drawing = phase === 'entering'
  const rows: BarListRowData[] = order.slice(0, shownCount).map((at, rank) => {
    const item = current[at]!
    const value = values[at] ?? null
    const fraction = value === null || value <= 0 ? 0 : scale.place(value)
    const before = previous === undefined ? null : numberOf(item.datum[previous])
    const zero = barListClip(0, state.direction)
    const startAt = PLACEHOLDER_LENGTHS[Math.min(rank, PLACEHOLDER_LENGTHS.length - 1)]!
    return {
      item,
      rank,
      value,
      share: shares[at] ?? 0,
      clip: waiting ? zero : barListClip(fraction, state.direction),
      // A bar that arrives grows out of the placeholder in its place, or from the start.
      from: fromPlaceholder ? barListClip(startAt, state.direction) : zero,
      color: color?.(item.datum, at) ?? seriesColor(dataKey),
      before,
      // The earlier value's line waits at the start while the bars do, and grows with them.
      compared: previous !== undefined,
      previousLine:
        before === null || !drawPrevious
          ? null
          : barListPreviousLine(waiting || before <= 0 ? 0 : scale.place(before)),
      icon: icon?.(item.datum),
      href: href?.(item.datum),
      delay: drawing
        ? `calc(var(--motion-draw-duration) * var(--bar-list-cascade, 0.8) * ${cascadeAt(rank, shownCount)})`
        : undefined,
    }
  })
  const hiddenCount = order.length - Math.min(order.length, most)

  // Rows that swap places move in the DOM, and a moved element is styled
  // afresh, so its bar's slide would be lost. New values first land on the
  // rows where they are, so each bar's slide is running, then the rows move,
  // taking their slides with them.
  const rowKeys = rows.map((row) => row.item.key)
  const [placed, setPlaced] = useState(rowKeys)
  const shown = barListPlacing(placed, rowKeys)
  const settled = sameOrder(shown, rowKeys)
  if (settled && !sameOrder(placed, rowKeys)) setPlaced(rowKeys)
  const keysKey = rowKeys.join('\u0000')
  useEffect(() => {
    if (settled) return
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setPlaced(keysKey.split('\u0000')))
    })
    return () => cancelAnimationFrame(frame)
  }, [settled, keysKey])
  const byKey = new Map(rows.map((row) => [row.item.key, row]))
  const placedRows = settled ? rows : shown.map((key) => byKey.get(key)!)
  const valueLabel = config[dataKey]?.label

  return (
    <ChartFrame
      root={root}
      focus={focusProps}
      ref={ref}
      slot='bar-list'
      description={description}
      empty={empty}
      measuring={false}
      inset={0}
      data-orientation='horizontal'
      className={cn('h-auto min-h-(--control-height) text-sm', className)}
      {...figureProps({ ...props, color: undefined }, barListKeys)}
    >
      <IndexActive items={reader.items} active={active} toldRef={toldRef}>
        <BarListRows
          id={listId}
          rows={placedRows}
          nameOf={(item) => categoryFormat(item.value)}
          valueLabel={typeof valueLabel === 'string' ? valueLabel : undefined}
          share={share}
          linkRender={linkRender}
          entering={drawing}
          changedFrom={changedFrom ?? changedFromDefault}
          changeFormat={changeFormat}
        />
        {status === 'ready' && hiddenCount > 0 && (
          <Button
            size='sm'
            variant='ghost'
            aria-expanded={expanded}
            aria-controls={listId}
            className='mt-1 justify-self-start [grid-area:bottom]'
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? (showLess ?? 'Show fewer')
              : (showMore?.(hiddenCount) ?? `Show ${hiddenCount} more`)}
          </Button>
        )}
        {load.placeholder && (
          <BarListPlaceholder
            count={Math.min(
              limit ?? PLACEHOLDER_LENGTHS.length,
              PLACEHOLDER_LENGTHS.length,
            )}
          />
        )}
      </IndexActive>
    </ChartFrame>
  )
}

/** The list draws no legend, so its series take no marker. */
function noMarker() {
  return null
}

/** What a row's change is read with by default, after it. */
function changedFromDefault(value: string) {
  return `from ${value}`
}

/** How far the bars reach: the largest value above zero under any of `keys`, such as a row's value and its earlier one, or zero. */
function barListReach(rows: readonly ChartDatum[], keys: readonly string[]) {
  return Math.max(
    0,
    ...rows.flatMap((row) => keys.map((key) => Math.max(0, numberOf(row[key]) ?? 0))),
  )
}

/**
 * The list's reader: each row still in the data is held by its key, as an
 * `x` target, and brings no series forward. It has no browse layer, since
 * its rows are links and buttons of their own.
 */
function barListReader(current: readonly ChartItem[]): ChartReader {
  const keys = current.map((item) => item.key)
  const at = (target: { kind: string; key?: string }) =>
    target.kind === 'x' && target.key !== undefined ? keys.indexOf(target.key) : -1
  return {
    holds: (target) => at(target) !== -1,
    lights: () => null,
    item: (target) => current[at(target)] ?? null,
    items: keys.map((key) => ({ kind: 'x', key })),
    browse: null,
  }
}

/**
 * The rows, in a box that moves to their height as rows come and go, and
 * each row gliding to its new place when the order changes.
 */
function BarListRows({
  id,
  rows,
  nameOf,
  valueLabel,
  share,
  linkRender,
  entering,
  changedFrom,
  changeFormat,
}: {
  id: string
  rows: readonly BarListRowData[]
  nameOf: (item: BarListItem) => string
  /** What the values are, read after each one; none when the config's label isn't text. */
  valueLabel: string | undefined
  share: boolean
  linkRender: ReactElement | undefined
  entering: boolean
  changedFrom: (value: string) => string
  changeFormat: ChartFormat | undefined
}) {
  const { plot, status, picked, selectable, togglePicked, format, locale, messages } =
    useChartRootValue()
  const writeChange = signedWriter(locale, changeFormat ?? format)
  const { spotlit, setActive } = useChartActive()
  const { frame, row: list } = useFlow<HTMLDivElement, HTMLOListElement>(
    '[data-slot=bar-list-row]',
  )
  const own = useRef<HTMLOListElement>(null)
  const listRef = useMemo(() => mergeRefs(list, plot, own, markMounted), [list, plot])
  const ready = status === 'ready'
  // A focused row that goes, past the limit or out of the data, hands the
  // focus to the list rather than to the page, and lets its light go.
  useEffect(() => {
    const element = own.current
    if (!element) return
    const release = (event: globalThis.FocusEvent) => {
      const target = event.target as Node
      // A row taken out of the page blurs as it goes, while still in it:
      // told apart once React has finished, by being gone. Only then, and
      // never on a render between a blur and the next focus, which would pull
      // a Tab back to the list.
      queueMicrotask(() => {
        if (target.isConnected || !element.isConnected) return
        if (document.activeElement && document.activeElement !== document.body) return
        setActive(null)
        element.focus({ preventScroll: true })
      })
    }
    element.addEventListener('focusout', release)
    return () => element.removeEventListener('focusout', release)
  }, [setActive])
  return (
    <div
      ref={frame}
      className='relative overflow-clip transition-[height] duration-(--motion-layout-duration) ease-(--motion-layout-easing) [grid-area:plot] motion-reduce:transition-none'
    >
      <ol
        ref={listRef}
        id={id}
        tabIndex={-1}
        data-chart-plot=''
        data-slot='bar-list-rows'
        className='group/flow focus-visible:ring-ring/50 relative isolate flex min-w-0 flex-col gap-1 rounded-(--item-radius) focus-visible:ring-3 focus-visible:outline-hidden focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2'
      >
        {ready &&
          rows.map((row) => (
            <BarListRow
              key={row.item.key}
              index={row.item.index}
              itemKey={row.item.key}
              name={nameOf(row.item)}
              value={row.value}
              share={share ? (row.value === null ? 'none' : row.share) : null}
              valueLabel={valueLabel}
              clip={row.clip}
              from={row.from}
              color={row.color}
              compared={row.compared}
              before={row.before}
              previousLine={row.previousLine}
              changedFrom={changedFrom}
              writeChange={writeChange}
              icon={row.icon}
              href={row.href}
              linkRender={linkRender}
              delay={row.delay}
              entering={entering}
              dim={spotlit !== null && spotlit !== row.item.index}
              picked={picked?.kind === 'x' && picked.key === row.item.key}
              selectable={selectable({ kind: 'x', key: row.item.key })}
              setActive={setActive}
              togglePicked={togglePicked}
              format={format}
              locale={locale}
              noValue={messages.noValue}
            />
          ))}
      </ol>
    </div>
  )
}

/**
 * One row: its bar, its icon, its name, its value and its share. A link
 * with an `href`, a toggle on a list whose rows can be picked, or else
 * text. Memoised, so a pointer moving between rows redraws only the rows it
 * lights or dims.
 */
const BarListRow = memo(function BarListRow({
  index,
  itemKey,
  name,
  value,
  share,
  valueLabel,
  clip,
  from,
  color,
  compared,
  before,
  previousLine,
  changedFrom,
  writeChange,
  icon,
  href,
  linkRender,
  delay,
  entering,
  dim,
  picked,
  selectable,
  setActive,
  togglePicked,
  format,
  locale,
  noValue,
}: {
  index: number
  itemKey: string
  name: string
  value: number | null
  /** Its share of the total, `none` for a missing value, or null when shares aren't written. */
  share: number | 'none' | null
  valueLabel: string | undefined
  clip: string
  from: string
  color: string
  compared: boolean
  before: number | null
  previousLine: string | null
  changedFrom: (value: string) => string
  /** A row's change, written with its sign. */
  writeChange: (difference: number) => string
  icon: ReactNode
  href: string | undefined
  linkRender: ReactElement | undefined
  delay: string | undefined
  entering: boolean
  dim: boolean
  picked: boolean
  selectable: boolean
  setActive: (index: number | null) => void
  togglePicked: (target: ChartTarget) => void
  format: ChartFormat | undefined
  locale: Intl.LocalesArgument
  noValue: string
}) {
  const link = href !== undefined
  const pressable = !link && selectable
  const interactive = link || pressable
  const events = {
    // Only a mouse lights a row: a tap has no way to leave it.
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setActive(index)
    },
    onPointerLeave: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setActive(null)
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.currentTarget.matches(':focus-visible')) setActive(index)
    },
    onBlur: () => setActive(null),
  }
  /**
   * The row's words. Over its picked bar they are drawn again, `over`: a
   * copy for the eye only, in a colour that reads on the bar's full colour.
   */
  const words = (over: boolean) => (
    <>
      {icon !== undefined && icon !== null && (
        <span
          aria-hidden
          data-slot={over ? undefined : 'bar-list-icon'}
          className='flex size-4 shrink-0 items-center justify-center [&_img]:size-4 [&_img]:object-contain [&_svg]:size-4'
        >
          {icon}
        </span>
      )}
      {interactive || over ? (
        <span
          data-cut={over ? undefined : ''}
          data-slot={over ? undefined : 'bar-list-name'}
          className={cn(nameClassName, 'truncate')}
        >
          <bdi>{name}</bdi>
        </span>
      ) : (
        <CutTooltip
          labels={NAME}
          render={
            <span
              data-cut
              data-slot='bar-list-name'
              className={cn(nameClassName, 'truncate')}
            >
              <bdi>{name}</bdi>
            </span>
          }
        />
      )}
      <span className={over ? 'hidden' : 'sr-only'}>, </span>
      <span data-slot={over ? undefined : 'bar-list-value'} className={valueClassName}>
        {value === null ? (
          <span className='text-muted-foreground'>{noValue}</span>
        ) : (
          <ChartNumber value={value} format={format} locale={locale} />
        )}
        {/* A value written its own way says what it is; a missing one has nothing to name. */}
        {valueLabel && value !== null && typeof format !== 'function' && (
          <span className={over ? 'hidden' : 'sr-only'}> {valueLabel}</span>
        )}
      </span>
      {compared && (
        <>
          {value !== null && before !== null && (
            <span className={over ? 'hidden' : 'sr-only'}>, </span>
          )}
          {/* In the text colour, as the share: a muted colour over a bar falls below 4.5:1. */}
          <span
            data-slot={over ? undefined : 'bar-list-change'}
            className='min-w-12 shrink-0 text-end tabular-nums forced-colors:text-[CanvasText]!'
          >
            {value !== null && before !== null && (
              <>
                <bdi>{writeChange(value - before)}</bdi>
                <span className={over ? 'hidden' : 'sr-only'}>
                  {' '}
                  {changedFrom(formatterOf(locale, format)(before))}
                </span>
              </>
            )}
          </span>
        </>
      )}
      {share !== null && (
        <>
          {share !== 'none' && <span className={over ? 'hidden' : 'sr-only'}>, </span>}
          {/* In the text colour, lighter than the value: a muted colour over a bar falls below 4.5:1. */}
          <span
            data-slot={over ? undefined : 'bar-list-share'}
            className='min-w-12 shrink-0 text-end tabular-nums forced-colors:text-[CanvasText]!'
          >
            {share !== 'none' && (
              <AnimatedNumber value={share} locale={locale} format={SHARE_FORMAT} />
            )}
          </span>
        </>
      )}
    </>
  )
  const content = (
    <>
      <span
        aria-hidden
        data-slot='bar-list-bar'
        data-dim={dim ? '' : undefined}
        data-entering={entering ? '' : undefined}
        className={cn(barClassName, stepBackInkClassName)}
        style={
          {
            '--mark-color': color,
            '--bar-from': from,
            // A variable, not `clipPath`, so the class's starting shape isn't overruled by an inline style.
            '--bar-clip': clip,
            transitionDelay: delay,
          } as CSSProperties
        }
      />
      {previousLine !== null && (
        // The row's corners clip the line: a clip on the line itself would scale with it.
        <span
          aria-hidden
          className='pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-(--item-radius)'
        >
          <span
            data-slot='bar-list-previous'
            data-dim={dim ? '' : undefined}
            data-entering={entering ? '' : undefined}
            className={previousLineClassName}
            style={
              {
                // A variable, not `transform`, so the class's starting scale isn't overruled by an inline style.
                '--bar-list-previous': previousLine,
                transitionDelay: delay,
              } as CSSProperties
            }
          />
        </span>
      )}
      {words(false)}
      {pressable && (
        <span
          aria-hidden
          data-slot='bar-list-over'
          data-picked={picked ? '' : undefined}
          data-entering={entering ? '' : undefined}
          className={overClassName}
          style={
            {
              '--mark-color': color,
              '--bar-from': from,
              '--bar-clip': clip,
              transitionDelay: delay,
            } as CSSProperties
          }
        >
          {previousLine !== null && (
            <span
              className={overPreviousClassName}
              style={{ '--bar-list-previous': previousLine } as CSSProperties}
            />
          )}
          {words(true)}
        </span>
      )}
    </>
  )
  const rowClassName = cn(
    'relative isolate flex h-(--control-height) w-full min-w-0 items-center gap-2 text-start rounded-(--item-radius) px-(--control-padding) select-none',
    interactive &&
      'focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:outline-hidden focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2',
    pressable &&
      'aria-pressed:font-medium forced-colors:aria-pressed:outline-2 forced-colors:aria-pressed:outline-[Highlight] forced-colors:aria-pressed:outline-solid',
  )
  return (
    <li
      data-slot='bar-list-row'
      data-dim={dim ? '' : undefined}
      className={cn(flowItemClassName, 'min-w-0')}
    >
      {link ? (
        <BarListLink
          href={href}
          linkRender={linkRender}
          className={rowClassName}
          {...events}
        >
          {content}
        </BarListLink>
      ) : pressable ? (
        <CutTooltip
          labels={NAME}
          render={
            <TogglePrimitive
              pressed={picked}
              onPressedChange={() => togglePicked({ kind: 'x', key: itemKey })}
              className={rowClassName}
              {...events}
            >
              {content}
            </TogglePrimitive>
          }
        />
      ) : (
        <div className={rowClassName} {...events}>
          {content}
        </div>
      )}
    </li>
  )
})

/** A share is written to a tenth of a percent. */
const SHARE_FORMAT: Intl.NumberFormatOptions = {
  style: 'percent',
  maximumFractionDigits: 1,
}

/** A row as a link: the list's own `linkRender`, such as a router's, or an `<a>`, with the row's name shown whole while it is cut. */
function BarListLink({
  linkRender,
  ...props
}: ComponentProps<'a'> & { linkRender: ReactElement | undefined }) {
  const element = renderElement(
    'a',
    mergeProps({ 'data-slot': 'bar-list-link' }, props),
    linkRender,
  )
  return <CutTooltip labels={NAME} render={element} />
}

/** A row's name, the one label in it that can be cut short: its value and share never are. */
const NAME = '[data-slot=bar-list-name]'

/** What waits in the rows' place while the data loads: bars of a typical ranking, breathing. */
function BarListPlaceholder({ count }: { count: number }) {
  return (
    <div
      aria-hidden
      data-slot='bar-list-placeholder'
      className='pointer-events-none flex min-w-0 flex-col gap-1 [grid-area:plot]'
    >
      {PLACEHOLDER_LENGTHS.slice(0, Math.max(1, count)).map((length) => (
        <span
          key={length}
          className={cn(
            'block h-(--control-height) rounded-(--item-radius)',
            placeholderFillClassName,
            placeholderBreatheClassName,
          )}
          style={{ width: `${length * 100}%` }}
        />
      ))}
    </div>
  )
}

/**
 * A bar: a tint of its colour behind the row, as long as `--bar-clip` lets
 * it be, stepping back to a greyer tint while another row is lit. In forced
 * colours, a line under the row's text.
 */
const barClassName =
  'pointer-events-none absolute inset-0 -z-10 rounded-(--item-radius) bg-[color-mix(in_oklab,var(--mark-ink)_var(--bar-list-tint,22%),transparent)] [clip-path:var(--bar-clip)] transition-none group-data-mounted/chart:transition-[background-color,clip-path] duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] group-data-mounted/chart:starting:[clip-path:var(--bar-from)] data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing)] motion-reduce:group-data-mounted/chart:transition-[background-color] motion-reduce:ease-(--motion-layout-fade-easing) forced-colors:top-auto forced-colors:h-1 forced-colors:bg-[CanvasText]! forced-colors:data-dim:bg-[GrayText]!'

/**
 * Over a picked row, its bar in its colour's full strength and its words
 * drawn again on it, cut to the bar's length (`--bar-clip`, on the bar's own
 * transition), in white or black, whichever reads on that colour. It fades
 * in and out on `layout`'s fade as the pick lands and leaves, and forced
 * colours keep the outline the row already takes.
 */
const overClassName =
  'pointer-events-none absolute inset-0 flex items-center gap-2 rounded-(--item-radius) px-(--control-padding) bg-(--mark-color) [color:oklch(from_var(--mark-color)_clamp(0,(0.565_-_l)*999,1)_0_0)] [clip-path:var(--bar-clip)] opacity-0 data-picked:opacity-100 transition-none group-data-mounted/chart:transition-[opacity,clip-path] duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] group-data-mounted/chart:starting:[clip-path:var(--bar-from)] data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing)] motion-reduce:group-data-mounted/chart:transition-[opacity] motion-reduce:ease-(--motion-layout-fade-easing) forced-colors:hidden [&_*]:text-inherit!'

/** The row's earlier value over its picked bar: the same line, in the words' colour. */
const overPreviousClassName =
  'absolute inset-x-0 bottom-0 h-0.5 origin-[calc(50%-50%*var(--dir))] bg-current/60 [transform:var(--bar-list-previous)] transition-transform duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:transition-none'

/**
 * The line at a row's earlier value: along the foot of the row, under its
 * words, from the reading start, in the muted grey a chart's previous period
 * takes, so the comparison stays the quieter mark. It is as wide as the row
 * and scales (`transform`, from `--bar-list-previous`, so a row that arrives
 * grows it from nothing as its bar grows) to the value on `layout`, and the
 * row's corners clip it. In forced colours, where the bar is a line at the
 * foot, it runs along the top in the text colour.
 */
const previousLineClassName =
  'absolute inset-x-0 bottom-0 h-0.5 origin-[calc(50%-50%*var(--dir))] bg-muted-foreground [transform:var(--bar-list-previous)] group-data-mounted/chart:starting:[transform:scaleX(0)] transition-none group-data-mounted/chart:transition-[background-color,transform] duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] data-entering:duration-(--motion-draw-duration) data-entering:ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing)] motion-reduce:group-data-mounted/chart:transition-[background-color] motion-reduce:ease-(--motion-layout-fade-easing) forced-colors:top-0 forced-colors:bottom-auto forced-colors:bg-[CanvasText]! forced-colors:data-dim:bg-[GrayText]!'

/**
 * A row's name: cut short (`truncate`) with the rest of it in a tooltip. It
 * keeps its full colour while another row is lit, as the value does: only the
 * bar steps back, since muted text over a bar falls below 4.5:1.
 */
const nameClassName = 'min-w-0 flex-1 forced-colors:text-[CanvasText]!'

/** A row's value, after its name. */
const valueClassName =
  'shrink-0 font-medium whitespace-nowrap tabular-nums forced-colors:text-[CanvasText]!'

/**
 * The order the rows show in, as places in `values`: largest first,
 * smallest first, or as given. A missing value goes last either way, and
 * rows with the same value keep the data's order, so a tie never swaps.
 */
function barListOrder(values: readonly (number | null)[], sort: BarListSort): number[] {
  const places = values.map((_, at) => at)
  if (sort === 'none') return places
  const sign = sort === 'descending' ? -1 : 1
  return [...places].sort((a, b) => {
    const left = values[a] ?? null
    const right = values[b] ?? null
    if (left === null || right === null) {
      if (left === right) return a - b
      return left === null ? 1 : -1
    }
    return (left - right) * sign || a - b
  })
}

/**
 * The rows to draw, by key, while they move from `placed` to `next`: `next`
 * itself when the rows that stay keep their order, or else only those rows,
 * still in `placed`'s order, until they have taken their new values.
 */
function barListPlacing(
  placed: readonly string[],
  next: readonly string[],
): readonly string[] {
  const now = new Set(next)
  const was = new Set(placed)
  const staying = placed.filter((key) => now.has(key))
  return sameOrder(
    staying,
    next.filter((key) => was.has(key)),
  )
    ? next
    : staying
}

/** Each value's share of the total of every value above zero, from 0 to 1; none when there is nothing to share. */
function barListShares(values: readonly (number | null)[]): number[] {
  const total = values.reduce<number>((sum, value) => sum + Math.max(0, value ?? 0), 0)
  return values.map((value) => (total === 0 ? 0 : Math.max(0, value ?? 0) / total))
}

/**
 * How far the line at a row's earlier value runs, `fraction` of the row from
 * the reading start, as the `transform` of a line as wide as the row: never
 * past either end.
 */
function barListPreviousLine(fraction: number): string {
  return `scaleX(${Math.round(Math.min(1, Math.max(0, fraction)) * 1e4) / 1e4})`
}

/**
 * The `clip-path` that shows a bar `fraction` of its row long from the
 * reading start, with its corners rounded. Above nothing, a bar is never
 * shorter than `--bar-list-least`, so the smallest value still shows; at
 * nothing, it shows none.
 */
function barListClip(fraction: number, direction: ReadingDirection): string {
  const share = Math.round(Math.min(1, Math.max(0, fraction)) * 1e6) / 1e4
  const cut =
    share === 0 ? '100%' : `calc(100% - max(var(--bar-list-least, 0.375rem), ${share}%))`
  return direction === 'rtl'
    ? `inset(0 0 0 ${cut} round var(--item-radius))`
    : `inset(0 ${cut} 0 0 round var(--item-radius))`
}

export {
  BarList,
  barListReader,
  type BarListMessages,
  type BarListProps,
  type BarListSort,
  barListClip,
  barListPreviousLine,
  barListReach,
  barListOrder,
  barListPlacing,
  barListShares,
}
