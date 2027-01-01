'use client'

import {
  focusControl,
  InputInvalidIcon,
  inputBoxVariants,
  type InputBoxSize,
  inputControlClassName,
} from '@/components/kino/input'
import { selectTriggerVariants } from '@/components/kino/select'
import { IconPlaceholder } from '@/components/icon-placeholder'
import {
  menuLabelClassName,
  menuNoticeClassName,
  menuRowHighlightClassName,
  menuRowVariants,
  menuSeparatorClassName,
} from '@/lib/list-rows'
import {
  PanelHandle,
  panelSheetBackdropClassName,
  popupSheetClassName,
  popupSheetPanelClassName,
} from '@/lib/panel'
import {
  popupGrowBoxClassName,
  popupPlacedContentClassName,
  popupPlacedClassName,
  popupSurfaceClassName,
  watchPopupClose,
} from '@/lib/popup'
import { followHeight } from '@/lib/resize'
import { cssLengthPx, useVirtualRows } from '@/lib/virtual'
import { createVirtualizer, type ListData, type ListItem } from '@ui-sdk/core'
import { matchRanges, matchSegments } from '@ui-sdk/core/text-match'
import { type PartProps, renderElement } from '@ui-sdk/react/primitive'
import {
  type ComponentType,
  type ComponentProps,
  createContext,
  type CSSProperties,
  Fragment,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * The look the lists with an input share: the Combobox, the Autocomplete and
 * what sits on them. ui-sdk filters, highlights and picks; this is the field,
 * the box that grows out of it and moves to the height of what still
 * matches, and its rows.
 */

/**
 * The field: the input and the buttons beside it, in the box every text
 * control has. The list opens under it and is as wide as it.
 */
function FilterListInputGroup({
  className,
  children,
  render,
  size,
  ...props
}: Omit<PartProps<'div'>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
  size?: InputBoxSize
}) {
  return renderElement(
    'div',
    {
      onPointerDown: focusControl,
      className: cn(
        inputBoxVariants({ size }),
        // The buttons sit at the end, after the invalid mark, 4px from the edge.
        'cursor-text gap-0.5 has-[>button]:pe-1',
        className,
      ),
      ...props,
      children: (
        <>
          {children}
          <InputInvalidIcon className='group-has-[>button]/input:pe-1' />
        </>
      ),
    },
    render,
  )
}

/**
 * The text you type. In a field it fills the room left; inside the list's
 * box, at its top or in a sheet's header, it is the box's search line.
 */
const filterListInputClassName = cn(
  inputControlClassName,
  'in-data-filter-list-content:h-(--control-height-lg) in-data-filter-list-content:flex-none in-data-filter-list-content:border-b in-data-filter-list-content:border-line in-data-filter-list-content:px-[calc(var(--control-padding)+0.25rem)] in-data-filter-list-content:focus-visible:border-ring',
)

/** A small icon button at the end of the field. */
const filterListButtonClassName = 'order-last'

function FilterListClearIcon() {
  return (
    <IconPlaceholder
      lucide='XIcon'
      tabler='IconX'
      hugeicons='Cancel01Icon'
      phosphor='XIcon'
      remixicon='RiCloseLine'
      aria-hidden
    />
  )
}

function FilterListChevron() {
  return (
    <IconPlaceholder
      lucide='ChevronDownIcon'
      tabler='IconChevronDown'
      hugeicons='ArrowDown01Icon'
      phosphor='CaretDownIcon'
      remixicon='RiArrowDownSLine'
      aria-hidden
    />
  )
}

/** A trigger with the value inside, for a list whose search sits at its top: it looks like a select. */
const filterListValueTriggerClassName = (size?: InputBoxSize) =>
  selectTriggerVariants({ size })

/** What a trigger with the value inside shows, before its invalid mark and chevron. */
function FilterListValue({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <>
      {/* A bare label truncates; an icon and a label sit in a row, the label in a span that truncates. */}
      <span
        id={id}
        data-slot='filter-list-value'
        data-cut
        className='flex min-w-0 flex-1 items-center gap-2 truncate in-data-placeholder:text-muted-foreground [&>span:not([data-slot])]:min-w-0 [&>span:not([data-slot])]:truncate'
      >
        {children}
      </span>
      <InputInvalidIcon className='-me-1 pe-0' />
      <FilterListChevron />
    </>
  )
}

/** The scroller around a list's rows: thin, its own scroll only. */
const filterListScrollerClassName =
  'scrollbar-thin relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain'

/**
 * A list's rows, lit where ui-sdk highlights. Its parent is the scroller, inside a box marked
 * `data-filter-list-content`.
 */
function FilterListRows({
  className,
  children,
}: {
  className?: string
  children?: ReactNode
}) {
  return (
    <div
      data-slot='filter-list-rows'
      className={cn(
        // The 4px around the rows is the rows' margin, not a surface's
        // padding, so it stays the same at every density. With no rows, it
        // takes no room, so the notice sits alone.
        'group/menu relative flex flex-col p-1 [&:not(:has([data-menu-row]))]:p-0',
        className,
      )}
    >
      {children}
    </div>
  )
}

/**
 * A row: the menus' own. Rows out of view skip style, layout and paint, so a
 * list of every country opens at once. A skipped row keeps its own height:
 * the intrinsic size is its content's, inside its `py-1`, or the list opens a
 * row too tall, shrinks, and a long one flips to the other side as it does.
 * A row with a photo (`RowPicture`) is the photo's height.
 */
const filterListItemClassName = cn(
  menuRowVariants(),
  menuRowHighlightClassName,
  'group/menu-row [contain-intrinsic-size:auto_calc(var(--control-height-sm)-0.5rem)] [content-visibility:auto] has-[>[data-row-lines]]:[contain-intrinsic-size:auto_2.25rem] has-[>[data-row-picture]]:[contain-intrinsic-size:auto_2.75rem]',
)

/** The marked part of a row's text, the part that matched what was typed. */
const filterListMatchClassName =
  'min-w-0 [&_mark]:bg-transparent [&_mark]:font-medium [&_mark]:text-current'

/** How a query matches a row's text: from the start of a word, anywhere, or as ui-sdk's matchRanges reads it. */
type MatchMode = Parameters<typeof matchRanges>[2]

/**
 * `children` with the parts that match `query` in bold, so the eye finds why
 * a row matched: for a list that filters rows of its own, as ui-sdk's lists
 * mark theirs. With no query or no `mode`, the text as it is. `ranges` marks
 * parts found some other way, such as each word of a question.
 */
function MatchText({
  query = '',
  mode = 'contains',
  ranges,
  className,
  children,
  ...props
}: Omit<ComponentProps<'span'>, 'children'> & {
  children: string
  query?: string
  mode?: MatchMode | null
  /** The parts to mark, in place of `query`'s matches. */
  ranges?: readonly { start: number; end: number }[]
}) {
  const found = ranges ?? (query && mode ? matchRanges(children, query, mode) : [])
  const segments = found.length > 0 ? matchSegments(children, [...found]) : []
  return (
    <span className={cn(filterListMatchClassName, className)} {...props}>
      {segments.length > 0
        ? segments.map((segment, at) =>
            segment.match ? <mark key={at}>{segment.text}</mark> : segment.text,
          )
        : children}
    </span>
  )
}

/** What a list searches for, and how, for the words of a row `MatchText` marks. */
type ListSearch = { query: string; mode: MatchMode | null }

/** The search a list's `filter` makes of `query`: a filter of the buyer's own marks nothing, as in ui-sdk. */
function listSearch(query: string, filter: unknown): ListSearch {
  const known = filter === 'contains' || filter === 'startsWith' || filter === 'fuzzy'
  return { query, mode: known ? filter : null }
}

const filterListGroupLabelClassName = menuLabelClassName
const filterListSeparatorClassName = menuSeparatorClassName
const filterListNoticeClassName = menuNoticeClassName

/**
 * The popup's own element, placed by ui-sdk, as wide as what is in it. As a
 * sheet, it is the panel, as wide as the screen up to 40rem, and the input
 * sits in its header.
 */
function filterListContentClassName({
  presentation,
}: {
  presentation: 'popover' | 'sheet'
}) {
  return cn(
    popupPlacedClassName,
    panelSheetBackdropClassName,
    popupSheetClassName,
    'flex max-w-(--available-width) flex-col text-sm',
    // ui-sdk puts the input in a header of its own inside the content, so the content is the panel.
    presentation === 'sheet' && popupSheetPanelClassName,
  )
}

/**
 * What goes in the popup: in a box that grows out of the field and moves to
 * the height of what it holds, or under a sheet's handle.
 */
function FilterListBody({
  presentation,
  className,
  children,
}: {
  presentation: 'popover' | 'sheet'
  className?: string
  children: ReactNode
}) {
  if (presentation === 'sheet') {
    return (
      <>
        {/* Above the header ui-sdk puts the input in. */}
        <PanelHandle className='-order-1' />
        {/* A sheet spans the screen: a width the popover takes isn't its. */}
        <div className={cn('flex min-h-0 flex-1 flex-col', className, 'w-auto min-w-0')}>
          {children}
        </div>
      </>
    )
  }
  return (
    <div
      className={cn(
        'relative rounded-(--list-radius)',
        popupSurfaceClassName,
        popupGrowBoxClassName,
      )}
    >
      <FilterListFrame className={className}>{children}</FilterListFrame>
    </div>
  )
}

/*
 * The frame moves to the content's height, and the box grows with it. Inside
 * the popup, so its refs are set: ui-sdk renders it only while it is open.
 */
function FilterListFrame({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!frameRef.current || !innerRef.current) return
    const popup = frameRef.current.closest<HTMLElement>('[data-presentation]')
    const stops = [
      holdRowsAsItCloses(frameRef.current, innerRef.current),
      keepHighlightInView(innerRef.current),
      ...(popup ? [watchPopupClose(popup)] : []),
    ]
    return () => {
      for (const stop of stops) stop()
    }
  }, [])
  return (
    <div
      ref={frameRef}
      className='overflow-clip rounded-[inherit] transition-[height] duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:transition-none'
    >
      <div
        ref={innerRef}
        className={cn(
          // As wide as what it opens from, never narrower than a name and its
          // tick; a long list stops at 24rem, so it never fills a tall screen.
          'flex max-h-[min(var(--popup-available-height),24rem)] w-(--anchor-width) max-w-(--popup-available-width) min-w-56 flex-col',
          // As it closes, only the rows it showed (`holdRowsAsItCloses`).
          'data-holding:[&_[role=group]:not([data-held])]:hidden data-holding:[&_[role=option]:not([data-held])]:hidden data-holding:[&_[data-slot$=-separator]:not([data-held])]:hidden',
          popupPlacedContentClassName,
          className,
        )}
      >
        {children}
      </div>
    </div>
  )
}

/*
 * The frame follows the rows' height while the list is open. As it closes,
 * ui-sdk empties the filter, which would bring every row back while the box
 * fades, or filters on the value just picked, which would hide the others:
 * the rows it showed stay, and no other shows, until it has gone or opens
 * again, and so does the line saying nothing matches. Each row is
 * marked while it shows with the list open, since ui-sdk shows the rows
 * again in the same task that closes it. Kept outside the
 * component: the React Compiler can drop side effects written inside one.
 */
function holdRowsAsItCloses(frame: HTMLElement, rows: HTMLElement) {
  const content = frame.closest<HTMLElement>('[data-presentation]')
  // ui-sdk writes the line saying nothing matches just after the list opens.
  // That height lands at once: growing to it, the list would look short enough
  // for a side with no room, and be placed there with the line cut off.
  let opening = true
  let frames = requestAnimationFrame(() => {
    frames = requestAnimationFrame(() => {
      opening = false
    })
  })
  const follow = () => followHeight(frame, rows, { instant: () => opening })
  let stop: (() => void) | null = follow()
  if (!content) {
    return () => {
      cancelAnimationFrame(frames)
      stop?.()
    }
  }
  // What the line saying nothing matches said while the list was open.
  let said: Node[] = []
  const notice = () => rows.querySelector<HTMLElement>('[data-slot$="-empty"]')
  const mark = () => {
    const closed = content.hasAttribute('data-closed')
    rows.toggleAttribute('data-holding', closed)
    if (closed) {
      stop?.()
      stop = null
      // A pick fills the field, and ui-sdk filters the rows on it as it
      // closes: the rows it hides then show on until it has gone. `hidden`
      // stays ui-sdk's, and the browser's `[hidden]` rule is `!important`
      // in the base layer, so only an `!important` style on the row
      // outranks it; the row's own display is read with `hidden` off for a
      // moment, which ui-sdk never sees.
      for (const row of rows.querySelectorAll<HTMLElement>(
        '[data-held][hidden]:not([data-held-shown])',
      )) {
        row.hidden = false
        const display = getComputedStyle(row).display
        row.hidden = true
        row.style.setProperty('display', display, 'important')
        row.dataset.heldShown = ''
      }
      watch?.takeRecords()
      // ui-sdk empties the line too: a copy of what it said stays, unread.
      const empty = notice()
      if (
        empty &&
        said.length > 0 &&
        !empty.textContent?.trim() &&
        !empty.querySelector('[data-held-copy]')
      ) {
        const copy = document.createElement('span')
        copy.dataset.heldCopy = ''
        copy.setAttribute('aria-hidden', 'true')
        copy.className = 'contents'
        copy.append(...said.map((node) => node.cloneNode(true)))
        empty.append(copy)
      }
      return
    }
    for (const copy of rows.querySelectorAll('[data-held-copy]')) copy.remove()
    for (const row of rows.querySelectorAll<HTMLElement>('[data-held-shown]')) {
      row.style.removeProperty('display')
      delete row.dataset.heldShown
    }
    const empty = notice()
    said = empty?.textContent?.trim()
      ? [...empty.childNodes].map((node) => node.cloneNode(true))
      : []
    for (const row of rows.querySelectorAll<HTMLElement>(
      '[role=group], [role=option], [data-slot$=-separator]',
    )) {
      row.toggleAttribute('data-held', !row.hidden)
    }
    stop ??= follow()
  }
  let watch: MutationObserver | null = null
  mark()
  watch = new MutationObserver(mark)
  watch.observe(content, {
    attributes: true,
    attributeFilter: ['data-closed', 'hidden'],
    characterData: true,
    childList: true,
    subtree: true,
  })
  return () => {
    cancelAnimationFrame(frames)
    watch.disconnect()
    stop?.()
  }
}

/*
 * ui-sdk scrolls the highlighted row into view as the list opens, but rows
 * out of view take their real height only once drawn
 * (`filterListItemClassName`), so a long list, such as every country, moves
 * its picked row on as it settles. Until the person scrolls or a moment has
 * passed, the row is kept in view.
 */
function keepHighlightInView(rows: HTMLElement) {
  const scroller = rows.querySelector<HTMLElement>('[role=listbox]')?.parentElement
  if (!scroller) return () => {}
  const keep = () =>
    rows
      .querySelector<HTMLElement>('[role=option][data-highlighted]')
      ?.scrollIntoView({ block: 'nearest' })
  const sizes = new ResizeObserver(keep)
  for (const list of rows.querySelectorAll('[role=listbox] > *')) sizes.observe(list)
  const stop = () => {
    sizes.disconnect()
    clearTimeout(timer)
    for (const type of ['wheel', 'touchstart', 'pointerdown'] as const)
      scroller.removeEventListener(type, stop)
  }
  const timer = setTimeout(stop, 1000)
  for (const type of ['wheel', 'touchstart', 'pointerdown'] as const)
    scroller.addEventListener(type, stop, { passive: true })
  return stop
}

/** How many items a list holds before it draws only the rows in view. */
const VIRTUAL_FROM = 100

/** One line of a list: a group's heading, a separator or an item, with the group it sits in (-1 for none). */
type ListRow =
  | { type: 'label'; key: string; group: number; label: string }
  | { type: 'separator'; key: string; group: -1 }
  | {
      type: 'item'
      key: string
      group: number
      item: ListItem<unknown>
      index: number
    }

const toListItem = (entry: unknown): ListItem<unknown> =>
  typeof entry === 'string'
    ? { value: entry, label: entry }
    : (entry as ListItem<unknown>)

const isEntryOf =
  <Type extends string>(type: Type) =>
  (entry: unknown): entry is { type: Type } =>
    typeof entry === 'object' && entry !== null && 'type' in entry && entry.type === type

const isGroup = isEntryOf('group') as (
  entry: unknown,
) => entry is { type: 'group'; label?: string; items: unknown[] }
const isSeparator = isEntryOf('separator')

/** A value's key, as ui-sdk reads it without `itemToValue`: a string as it is, an object by its `value` or `id`. */
function valueKey(value: unknown): string {
  if (typeof value !== 'object' || value === null) return String(value)
  if ('value' in value) return String(value.value)
  if ('id' in value) return String(value.id)
  return JSON.stringify(value)
}

/** How many items `data` holds, its groups' included. */
function listItemCount(data: ListData<unknown>) {
  let count = 0
  for (const entry of data)
    count += isGroup(entry) ? entry.items.length : isSeparator(entry) ? 0 : 1
  return count
}

/**
 * `data` as the lines it draws, in order: each group's heading, its items
 * and the separators, an item's `index` its place among the items, as
 * ui-sdk's `onHighlight` counts it.
 */
function listRows(data: ListData<unknown>, toKey: (value: unknown) => string = valueKey) {
  const rows: ListRow[] = []
  let index = 0
  const pushItem = (entry: unknown, group: number) => {
    const item = toListItem(entry)
    rows.push({
      type: 'item',
      key: `item:${toKey(item.value)}`,
      group,
      item,
      index,
    })
    index += 1
  }
  data.forEach((entry, at) => {
    if (isSeparator(entry))
      rows.push({ type: 'separator', key: `separator:${at}`, group: -1 })
    else if (isGroup(entry)) {
      if (entry.label)
        rows.push({
          type: 'label',
          key: `label:${at}`,
          group: at,
          label: entry.label,
        })
      for (const item of entry.items) pushItem(item, at)
    } else pushItem(entry, -1)
  })
  return rows
}

/** Each item's row, by the item's index. */
function rowsOfItems(rows: readonly ListRow[]) {
  const found: number[] = []
  rows.forEach((row, at) => {
    if (row.type === 'item') found[row.index] = at
  })
  return found
}

/**
 * The rows drawn wherever the list is scrolled: every group's heading, so
 * each group drawn is named, and the highlighted item's row, which
 * `aria-activedescendant` points at.
 */
function keptRows(
  rows: readonly ListRow[],
  rowOfItem: readonly number[],
  highlighted: number,
) {
  const kept: number[] = []
  rows.forEach((row, at) => {
    if (row.type === 'label') kept.push(at)
  })
  const row = rowOfItem[highlighted]
  if (row !== undefined && !kept.includes(row)) kept.push(row)
  return kept.sort((a, b) => a - b)
}

/** A row's height before it is drawn and measured: a heading's and a separator's are the menus', an item's the density's small control. */
function rowEstimate(row: ListRow | undefined, itemSize: number) {
  if (row?.type === 'label') return 28
  if (row?.type === 'separator') return 9
  return itemSize
}

/**
 * Where the root tells its list which item is highlighted, from its
 * `onHighlight`, so a list that draws only the rows in view scrolls to it.
 */
function createRowReveal() {
  let last = -1
  let show: ((index: number) => void) | null = null
  return {
    highlight(index: number) {
      last = index
      show?.(index)
    },
    connect(next: (index: number) => void) {
      show = next
      return () => {
        if (show === next) show = null
      }
    },
    last: () => last,
  }
}

type RowReveal = ReturnType<typeof createRowReveal>

/** Where a drawn row sits, for the item that draws itself there. */
const FilterListRowContext = createContext<{
  index: number
  start: number
  measure: (element: HTMLElement | null) => (() => void) | undefined
} | null>(null)

/** An item's `style`, with where `FilterListData` places it. */
function placedRowStyle<State>(
  style: CSSProperties | ((state: State) => CSSProperties | undefined) | undefined,
  start: number,
) {
  const at = { '--filter-list-row-start': `${start}px` } as CSSProperties
  if (typeof style === 'function') return (state: State) => ({ ...style(state), ...at })
  return { ...style, ...at }
}

/** A row placed by `FilterListData`: out of the flow, at its own start. */
const filterListPlacedRowClassName =
  'absolute inset-x-0 top-0 translate-y-(--filter-list-row-start) [content-visibility:visible]'

/** The parts a list draws its groups and separators with. */
type FilterListParts = {
  Group: ComponentType<{ children?: ReactNode }>
  GroupLabel: ComponentType<{ children?: ReactNode }>
  Separator: ComponentType
}

/**
 * A list's `items` as Kino's rows: each item through `renderItem`, in its
 * group under its heading, with the separators. With `virtual`, from a root
 * that reports its highlight's index, a list of `VIRTUAL_FROM` items or
 * more (`count`, the whole list's, so it never changes as you type) draws
 * only the rows in view, and a few past each edge. While it closes, it
 * keeps the rows it showed open.
 */
function FilterListData({
  items,
  open,
  virtual,
  toKey,
  parts,
  renderItem,
}: {
  items: ListData<unknown>
  open: boolean
  /** The root's highlight and how many items it takes. Without it, every row is drawn. */
  virtual?: { reveal: RowReveal; count: number }
  toKey?: (value: unknown) => string
  parts: FilterListParts
  renderItem: (item: ListItem<unknown>) => ReactNode
}) {
  const [shown, setShown] = useState(items)
  if (open && shown !== items) setShown(items)
  const data = open ? items : shown
  const rows = useMemo(() => listRows(data, toKey), [data, toKey])
  if (virtual && virtual.count >= VIRTUAL_FROM) {
    return (
      <FilterListWindow
        rows={rows}
        reveal={virtual.reveal}
        parts={parts}
        renderItem={renderItem}
      />
    )
  }
  return (
    <FilterListBlocks
      rows={rows}
      parts={parts}
      renderRow={(row) =>
        row.type === 'item' ? (
          renderItem(row.item)
        ) : row.type === 'label' ? (
          <parts.GroupLabel>{row.label}</parts.GroupLabel>
        ) : (
          <parts.Separator />
        )
      }
    />
  )
}

/** `rows` in order, each run of a group's rows in its group. */
function FilterListBlocks<Row extends { key: string; group: number }>({
  rows,
  parts,
  renderRow,
}: {
  rows: readonly Row[]
  parts: FilterListParts
  renderRow: (row: Row) => ReactNode
}) {
  const blocks: ReactNode[] = []
  let at = 0
  while (at < rows.length) {
    const first = rows[at]!
    if (first.group < 0) {
      blocks.push(<Fragment key={first.key}>{renderRow(first)}</Fragment>)
      at += 1
      continue
    }
    const run: ReactNode[] = []
    while (at < rows.length && rows[at]!.group === first.group) {
      const row = rows[at]!
      run.push(<Fragment key={row.key}>{renderRow(row)}</Fragment>)
      at += 1
    }
    blocks.push(<parts.Group key={`group:${first.group}`}>{run}</parts.Group>)
  }
  return blocks
}

/*
 * Only the rows in view, placed in a box as tall as every row together, so
 * the scrollbar is the whole list's. ui-sdk keeps the highlight and the
 * keys on every item, drawn or not.
 */
function FilterListWindow({
  rows,
  reveal,
  parts,
  renderItem,
}: {
  rows: readonly ListRow[]
  reveal: RowReveal
  parts: FilterListParts
  renderItem: (item: ListItem<unknown>) => ReactNode
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const rowOfItem = useMemo(() => rowsOfItems(rows), [rows])
  const latest = useRef({ rows, rowOfItem, itemSize: 32 })
  const { virtual, items: drawn } = useVirtualRows(
    () => {
      const box = boxRef.current
      const scroller = box?.closest<HTMLElement>('[role=listbox]')
      if (!box || !scroller) return null
      latest.current.itemSize = cssLengthPx(box, '--control-height-sm', 32)
      const virtualizer = createVirtualizer({
        count: () => latest.current.rows.length,
        key: (at) => latest.current.rows[at]?.key ?? String(at),
        estimate: (at) => rowEstimate(latest.current.rows[at], latest.current.itemSize),
        keep: () =>
          keptRows(latest.current.rows, latest.current.rowOfItem, reveal.last()),
        scrollMargin:
          box.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop,
      })
      const reach = (index: number) => {
        const row = latest.current.rowOfItem[index]
        if (row !== undefined) virtualizer.scrollToIndex(row)
      }
      return {
        virtualizer,
        scroller,
        connected: () => {
          const stop = reveal.connect(reach)
          reach(reveal.last())
          return stop
        },
      }
    },
    [reveal],
    rows.length,
  )
  useLayoutEffect(() => {
    latest.current.rows = rows
    latest.current.rowOfItem = rowOfItem
    virtual?.refresh()
  }, [rows, rowOfItem, virtual])
  const placed = drawn.map((item) => ({
    ...rows[item.index]!,
    at: item.index,
    start: item.start,
  }))
  return (
    <div ref={boxRef} className='relative' style={{ height: virtual?.size() ?? 0 }}>
      <FilterListBlocks
        rows={placed}
        parts={parts}
        renderRow={(row) => {
          const measure = (element: HTMLElement | null) =>
            element ? virtual?.measure(row.at, element) : undefined
          if (row.type === 'item') {
            return (
              <FilterListRowContext
                value={{ index: row.index, start: row.start, measure }}
              >
                {renderItem(row.item)}
              </FilterListRowContext>
            )
          }
          return (
            // A wrapper of its own, so a separator's margins count in its height.
            <div
              ref={measure}
              className={cn(filterListPlacedRowClassName, 'flow-root')}
              style={{ '--filter-list-row-start': `${row.start}px` } as CSSProperties}
            >
              {row.type === 'label' ? (
                <parts.GroupLabel>{row.label}</parts.GroupLabel>
              ) : (
                <parts.Separator />
              )}
            </div>
          )
        }}
      />
    </div>
  )
}

export {
  createRowReveal,
  FilterListBody,
  FilterListData,
  FilterListRowContext,
  FilterListChevron,
  FilterListClearIcon,
  FilterListInputGroup,
  FilterListRows,
  FilterListValue,
  MatchText,
  filterListButtonClassName,
  filterListContentClassName,
  filterListGroupLabelClassName,
  filterListInputClassName,
  filterListItemClassName,
  filterListMatchClassName,
  filterListNoticeClassName,
  filterListPlacedRowClassName,
  placedRowStyle,
  filterListScrollerClassName,
  filterListSeparatorClassName,
  filterListValueTriggerClassName,
  holdRowsAsItCloses,
  keptRows,
  listItemCount,
  listRows,
  listSearch,
  rowEstimate,
  rowsOfItems,
  VIRTUAL_FROM,
}
export type { FilterListParts, ListRow, ListSearch, MatchMode, RowReveal }
