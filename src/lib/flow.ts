import { translateOf } from '@/lib/highlight'
import { commitStyles, markMounted } from '@/lib/refs'
import {
  borderBoxOf,
  columnWidths,
  followHeight,
  inertCopy,
  runningTransitions,
  spanWidths,
  startRun,
  transitionsSettled,
  withoutTransition,
} from '@/lib/resize'
import { useEffect, useRef } from 'react'

/**
 * Where an item sits, in px from the start edge and top of the row's offset
 * parent, without any `translate`: a row that moves, such as an avatar
 * stack whose neighbours make room for a face that joins, carries its items
 * with it, and they glide from where they were seen.
 */
export interface Spot {
  x: number
  y: number
}

/** A spot, with what a copy of the item needs once it is gone: its size, its direction, and its place in the row and the row's in its parent. */
interface Placed extends Spot {
  left: number
  top: number
  width: number
  height: number
  direction: string
  /** `x` from the other edge, for an item that changed direction since. */
  across: number
  rowLeft: number
  rowTop: number
}

/**
 * How an item that moved to another line goes there: `glide` carries it
 * across, and `fade` fades it out where it was and in where it now is, so
 * words in running prose never cross the lines between.
 */
export type FlowAcross = 'glide' | 'fade'

/**
 * Whether an item that moved by `start`, `height` px tall, glides there or
 * fades: with `across: 'fade'`, one whose top moved more than half its
 * height has changed line and fades; one that stays on its line glides.
 */
export function flowMoveOf(
  start: readonly [number, number],
  height: number,
  across: FlowAcross,
): FlowAcross {
  return across === 'fade' && Math.abs(start[1]) > height / 2 ? 'fade' : 'glide'
}

/** An element, HTML or SVG, whose inline style can be set. */
type Styled = HTMLElement | SVGElement

/** A property put on an element's inline style, to take off once it may move again. */
export type Taken = readonly [Styled, string]

/**
 * A transition an item, or something inside it, was running, to pick up on
 * its copy from where it had got to.
 */
interface Running {
  /** Where it ran: the child indexes from the item down, empty for the item itself. */
  path: number[]
  transition: CSSTransition
  keyframes: Keyframe[]
  timing: EffectTiming
  /** Its time, in ms, when it was read. */
  at: number
  /** When it was read, on `performance.now()`. */
  read: number
}

/**
 * The `translate` that shows an item where it was seen a moment ago, now
 * that it sits at `now`: its old spot plus the `translate` it was moving
 * off, so a glide cut short goes on from where it is. Null when it hasn't
 * moved by half a pixel.
 */
export function flowStart(
  was: Spot,
  moving: readonly [number, number],
  now: Spot,
): readonly [number, number] | null {
  const x = was.x + moving[0] - now.x
  const y = was.y + moving[1] - now.y
  return Math.abs(x) < 0.5 && Math.abs(y) < 0.5 ? null : [x, y]
}

/**
 * The items whose place in the order changed, from the order they were in
 * (`before`) to the one they are in now (`after`): the fewest that, taken
 * out, leave the rest in the same order. The others only make room. An item
 * in only one of the two came or went and is neither.
 */
export function reordered<T>(before: readonly T[], after: readonly T[]): Set<T> {
  const was = new Map(before.map((item, index) => [item, index]))
  const kept = after.filter((item) => was.has(item))
  const ranks = kept.map((item) => was.get(item)!)
  // The longest run of ranks that rises: the items that kept their order.
  const tails: number[] = []
  const previous: number[] = []
  for (const [index, rank] of ranks.entries()) {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (ranks[tails[middle]!]! < rank) low = middle + 1
      else high = middle
    }
    previous[index] = low > 0 ? tails[low - 1]! : -1
    tails[low] = index
  }
  const stayed = new Set<number>()
  for (let at = tails.at(-1) ?? -1; at !== -1; at = previous[at]!) stayed.add(at)
  return new Set(kept.filter((_, index) => !stayed.has(index)))
}

/**
 * Whether an item that was resized moves the others to new places they
 * glide to. Items that wrap move whenever one changes size, items stacked
 * one under another (a table's rows) only when one changes height. An item
 * that grows or shrinks on a width or height transition of its own
 * (`sizing`, see `sizesItself`), such as an accordion's panel opening or a button's label
 * swapping, carries what is after it as it goes, a frame at a time: a glide
 * would hold them back where they were, then play a second `layout` after it.
 */
export function sizeMoves({
  stacked,
  heightChanged,
  sizing,
}: {
  stacked: boolean
  heightChanged: boolean
  sizing: boolean
}): boolean {
  return !sizing && (!stacked || heightChanged)
}

/**
 * Whether a transition on `property`, running inside an item, is what changed
 * its size: a width's move explains a new width and never a new height, such
 * as a day's row that lost a line while its total's box still follows the
 * shorter number.
 */
export function sizesItself(
  property: string,
  changed: { width: boolean; height: boolean },
): boolean {
  return (
    (property === 'width' && changed.width) || (property === 'height' && changed.height)
  )
}

/**
 * Whether a change to a row was only leaving copies going once they had
 * faded: nothing came, and every node that went was a copy (`data-leaving`).
 */
export function onlyCopiesWent(
  records: readonly Pick<MutationRecord, 'addedNodes' | 'removedNodes'>[],
): boolean {
  return records.every(
    (record) =>
      record.addedNodes.length === 0 &&
      [...record.removedNodes].every(
        (node) => node instanceof HTMLElement && node.hasAttribute('data-leaving'),
      ),
  )
}

/**
 * Whether items that changed size glide to their new places, or are only
 * measured where they now are. They glide when they moved because of
 * something inside the row: an item that came, went or changed (`inside`).
 * When the row, or what holds it, changed width with nothing changed inside
 * (the window or a canvas resized), they wrap again where they are, with no
 * glide from where they were.
 */
export function resizeGlides({
  moved,
  narrowed,
  inside,
}: {
  /** An item changed size in a way that moves the others. */
  moved: boolean
  /** The row or what holds it changed width. */
  narrowed: boolean
  /** Something inside the row changed since the last look. */
  inside: boolean
}): boolean {
  return moved && (inside || !narrowed)
}

/**
 * The styles and marks the flow lib puts on its items as they glide, and
 * `data-resizing`, the mark a part such as a chart puts on itself while its
 * own box changes size: a mark about layout, which a narrowed row causes.
 */
const layoutAttributes = new Set([
  'style',
  'data-flow',
  'data-flowing',
  'data-flow-over',
  'data-leaving',
  'data-resizing',
])

/** Whether a change inside a row changes what an item holds, rather than only marking its layout (every item glided on each resize of the page). */
export function changesContent(record: Pick<MutationRecord, 'type' | 'attributeName'>) {
  return record.type !== 'attributes' || !layoutAttributes.has(record.attributeName ?? '')
}

/**
 * Whether what holds the row takes its new height at once rather than
 * animating to it: the row changed width from outside (the window or a canvas
 * resized), so its items rewrap in place and there is no change to show.
 */
export function resizeJumps(change: Parameters<typeof resizeGlides>[0]): boolean {
  return change.narrowed && !resizeGlides(change)
}

/**
 * The item's spot, from its centre and its layout size, so a scale on its
 * way in or out doesn't move it. `x` runs from the item's own start edge,
 * so an item whose end moves (an input that fills the rest of a line, a word
 * of a run in the other direction whose width changes) keeps its place in
 * right to left as it does in left to right.
 */
function spotOf(item: HTMLElement, row: HTMLElement, box: DOMRect): Placed {
  const itemBox = item.getBoundingClientRect()
  const style = getComputedStyle(item)
  const [width, height] = borderBoxOf(item, style)
  const [x, y] = translateOf(style.translate)
  const left = (itemBox.left + itemBox.right) / 2 - x - box.left - width / 2
  const top = (itemBox.top + itemBox.bottom) / 2 - y - box.top - height / 2
  const parentWidth = row.offsetParent?.clientWidth ?? box.width
  const fromLeft = row.offsetLeft + left
  const fromRight = parentWidth - row.offsetLeft - left - width
  const rtl = style.direction === 'rtl'
  return {
    x: rtl ? fromRight : fromLeft,
    across: rtl ? fromLeft : fromRight,
    y: row.offsetTop + top,
    left,
    top,
    width,
    height,
    direction: style.direction,
    rowLeft: row.offsetLeft,
    rowTop: row.offsetTop,
  }
}

/** The child indexes from `root` down to `node`, which sits inside it. */
function pathTo(root: Element, node: Element): number[] {
  const path: number[] = []
  for (let at = node; at !== root && at.parentElement; at = at.parentElement)
    path.unshift([...at.parentElement.children].indexOf(at))
  return path
}

/** The element at `path` inside `root`, if it has one. */
function atPath(root: Element, path: readonly number[]): Element | undefined {
  let at: Element | undefined = root
  for (const index of path) at = at?.children[index]
  return at
}

/** The CSS transitions `item` and everything in it are running, as they stand now. */
function runningOn(
  item: HTMLElement,
  transitions: readonly CSSTransition[] = runningTransitions(item, {
    subtree: true,
  }),
): Running[] {
  const read = performance.now()
  return transitions.flatMap((transition) => {
    const effect = transition.effect as KeyframeEffect | null
    // One on a pseudo-element can't be put on an inline style.
    if (!effect?.target || effect.pseudoElement) return []
    return [
      {
        path: pathTo(item, effect.target),
        transition,
        keyframes: effect.getKeyframes(),
        timing: effect.getTiming(),
        at: Number(transition.currentTime ?? 0),
        read,
      },
    ]
  })
}

/**
 * Puts on `ghost`, and on each part of it, the values the item's transitions
 * had reached: a chip removed while it glides or scales in leaves from where
 * it was seen, and a timeline's event removed while its line draws leaves
 * with the line as far as it got.
 */
function takeOver(ghost: HTMLElement, running: readonly Running[]): Taken[] {
  const now = performance.now()
  const values: [Styled, string, string][] = []
  for (const { path, transition, keyframes, timing, at, read } of running) {
    const target = atPath(ghost, path)
    if (!(target instanceof HTMLElement || target instanceof SVGElement)) continue
    const replay = target.animate(keyframes, { ...timing, fill: 'both' })
    replay.pause()
    // Its own time while it still has one; else worked out at its rate,
    // which the page may have slowed since it was read.
    replay.currentTime =
      transition.currentTime === null
        ? at + (now - read) * transition.playbackRate
        : Number(transition.currentTime)
    // The transition's own name for it: keyframes name it in camelCase,
    // which `getPropertyValue` doesn't read.
    const property = transition.transitionProperty
    values.push([target, property, getComputedStyle(target).getPropertyValue(property)])
    replay.cancel()
  }
  for (const [target, property, value] of values)
    target.style.setProperty(property, value)
  return values.map(([target, property]) => [target, property] as const)
}

/**
 * Shows each item where it was seen a moment ago, `was`, a spot in the
 * viewport, and lets its own `translate` transition, on `layout`, carry it
 * to where it now rests: elements whose place changed, such as a chat's box
 * that leaves the middle of an empty thread for its foot, or spans put
 * somewhere new. An axis `was` leaves out doesn't glide, and a glide cut
 * short goes on from where it had got to. Every box is read before any is
 * written, so many glide for one layout. Nothing moves under half a pixel.
 */
export function glideFrom(moves: readonly (readonly [HTMLElement, Partial<Spot>])[]) {
  const starts = moves.flatMap(([item, was]) => {
    const box = item.getBoundingClientRect()
    const moving = translateOf(getComputedStyle(item).translate)
    const x = was.x === undefined ? 0 : was.x - box.left + moving[0]
    const y = was.y === undefined ? 0 : was.y - box.top + moving[1]
    return Math.abs(x) < 0.5 && Math.abs(y) < 0.5 ? [] : [[item, x, y] as const]
  })
  if (!starts.length) return
  const items = starts.map(([item]) => item)
  withoutTransition(
    items,
    () => {
      for (const [item, x, y] of starts) item.style.translate = `${x}px ${y}px`
    },
    { properties: ['translate'] },
  )
  for (const item of items) item.style.removeProperty('translate')
}

/**
 * Reads where `item`'s transitions have got to, before it goes, and gives
 * the `from` for its `leaveAsCopy`: the copy leaves from there, not from
 * where `item` rests (a chip removed while it still scales in).
 */
export function fromWhereItIs(item: HTMLElement) {
  const running = runningOn(item)
  return (copy: HTMLElement) => takeOver(copy, running)
}

/**
 * Takes `item` back from the copy of it that is leaving, such as a chip
 * brought back by an undo while it still fades: the copy goes, and `item`
 * turns back to where it rests from where the copy had got to, with no jump.
 */
export function returnFromCopy(item: HTMLElement, copy: HTMLElement) {
  const running = runningOn(copy)
  copy.remove()
  let taken: readonly Taken[] = []
  withoutTransition(
    item,
    () => {
      taken = takeOver(item, running)
    },
    { subtree: true },
  )
  for (const [part, property] of taken) part.style.removeProperty(property)
}

/** One item to leave as a copy: see `leaveAsCopy`. */
interface Leaving {
  item: HTMLElement
  parent: HTMLElement
  next?: Node | null
  style: Partial<CSSStyleDeclaration>
  from: (copy: HTMLElement) => readonly Taken[]
}

/**
 * Leaves a copy of `item` in `parent`, before `next`: ui-sdk unmounts what
 * goes the moment it goes, so the copy plays its leaving styles in its
 * place. The copy can't be reached or read, and takes `style` (where it
 * was seen). `from` puts on the copy, once it is in, the values it and
 * its parts start from and returns what it set; the copy holds them for one
 * style with no transition, then is marked `data-leaving` and transitions
 * from there, and goes once those transitions have played.
 */
export function leaveAsCopy(item: HTMLElement, options: Omit<Leaving, 'item'>) {
  return leaveAsCopies([{ item, ...options }])[0]!
}

/**
 * Leaves a copy of each item at once, as `leaveAsCopy` does one: every copy
 * goes in and is styled in one pass, so many rows leaving together, such as
 * a long list cut back to a few, cost one style rather than one each.
 */
export function leaveAsCopies(leaving: readonly Leaving[]): HTMLElement[] {
  const copies = leaving.map(({ item, style }) => inertCopy(item, style))
  // An entrance's starting style, on the copy or on anything in it (a
  // timeline's marker scaling in, its line drawing), would play it again
  // first: nothing in the copy transitions until it has been styled once.
  const taken: Taken[] = []
  withoutTransition(
    copies,
    () => {
      // A neighbour taken out in the same batch of changes, such as the text
      // between two words, is no place to go back before: the copy goes last.
      leaving.forEach(({ parent, next = null }, at) =>
        parent.insertBefore(copies[at]!, next?.parentNode === parent ? next : null),
      )
      leaving.forEach(({ from }, at) => taken.push(...from(copies[at]!)))
    },
    { subtree: true },
  )
  for (const [part, property] of taken) part.style.removeProperty(property)
  for (const copy of copies) {
    // Marked only now, with its transition back, so its leaving styles
    // transition from where it was seen rather than apply at once.
    copy.dataset.leaving = ''
    void transitionsSettled(copy).then(() => copy.remove())
  }
  return copies
}

/**
 * What a copy of an item needs to fade where it was, back in `parent` (the
 * row, or its group) before `next`, then go. Everything it reads from the
 * row is read now, before any copy goes in, so copies made together lay the
 * row out once.
 */
function leaving(
  item: HTMLElement,
  spot: Placed,
  running: readonly Running[],
  row: HTMLElement,
  parent: HTMLElement,
  next: Node | null,
): Leaving {
  const table = row.closest('table')
  // A row taken out of the table's layout has no columns: its cells take
  // the widths the columns have now.
  const columns =
    table && item instanceof HTMLTableRowElement ? columnWidths(table) : null
  // A group that is positioned, such as a grid that clips its cells' rules,
  // places the copy from its own padding box, not the row's.
  const group =
    parent !== row && getComputedStyle(parent).position !== 'static'
      ? {
          left: parent.offsetLeft + parent.clientLeft,
          top: parent.offsetTop + parent.clientTop,
        }
      : { left: 0, top: 0 }
  return {
    item,
    parent,
    next,
    style: {
      // Its run's direction, which it no longer sits in once that has gone.
      direction: spot.direction,
      // Where it was seen, though the row may have moved since.
      left: `${spot.left + spot.rowLeft - row.offsetLeft - group.left}px`,
      top: `${spot.top + spot.rowTop - row.offsetTop - group.top}px`,
      // Measured while it was there: a removed node has no size.
      boxSizing: 'border-box',
      width: `${spot.width}px`,
      height: `${spot.height}px`,
    },
    from: (copy) => {
      if (columns && copy instanceof HTMLTableRowElement) {
        const cells = [...copy.cells]
        const widths = spanWidths(
          columns,
          cells.map((cell) => cell.colSpan),
        )
        // Laid out as a table of its own, so its cells keep their vertical
        // alignment; the spacing between the table's rows is not inside it.
        Object.assign(copy.style, {
          display: 'table',
          tableLayout: 'fixed',
          borderSpacing: '0',
        })
        cells.forEach((cell, index) => {
          Object.assign(cell.style, {
            boxSizing: 'border-box',
            width: `${widths[index]}px`,
          })
        })
      }
      return takeOver(copy, running)
    },
  }
}

/**
 * Follows `row`'s direct children that match `items`, and its groups' (above): each one that moves,
 * because another came or went or because it changed size, glides there
 * from where it was seen, and each one removed leaves as a copy where it
 * was. `row` must be positioned and isolated (`relative isolate`). An item is marked `data-flowing` while it glides. Returns a
 * function that stops following.
 */
export function followFlow(
  row: HTMLElement,
  items: string,
  {
    resized,
    holding,
    key,
    across = 'glide',
  }: {
    /**
     * The attribute that says which thing an item is, such as
     * `data-notification-id`. An item put back while the copy of the same
     * thing still leaves (an undo right after an archive) turns back from
     * where the copy had got to, rather than playing its entrance over it.
     */
    key?: string
    /** Called after each change of size, with whether the row's new height should be taken at once (see `resizeJumps`). */
    resized?: (jumps: boolean) => void
    /**
     * Called before the items that moved are measured where they now are,
     * and may return what to run once they have been: a frame that follows
     * the row's height holds its old one meanwhile (`useFlow`), so a box
     * that centres it doesn't move the row while it is measured.
     */
    holding?: () => (() => void) | undefined
    /** How an item that changed line goes there: see `flowMoveOf`. */
    across?: FlowAcross
  } = {},
): () => void {
  const own = `:is(${items}):not([data-leaving])`
  const matching = () =>
    row.querySelectorAll<HTMLElement>(
      `:scope > ${own}, :scope > [data-flow-group] > ${own}`,
    )
  // Those that are laid out: one under `display: none`, such as a row folded
  // away, has no place, so once shown it comes in where it lands rather than
  // gliding from the row's corner.
  const placed = () => [...matching()].filter((item) => item.checkVisibility())
  const isGroup = (node: Node): node is HTMLElement =>
    node instanceof HTMLElement && node.hasAttribute('data-flow-group')
  // The items a node taken out or put in brings: itself, or a group's.
  const itemsIn = (node: Node): HTMLElement[] =>
    isGroup(node)
      ? [...node.querySelectorAll<HTMLElement>(`:scope > ${own}`)]
      : node instanceof HTMLElement
        ? [node]
        : []
  // The copy of `item` still leaving, found by its key.
  const copyOf = (item: HTMLElement) => {
    const id = key ? item.getAttribute(key) : null
    if (!key || id === null) return null
    const copy = `[data-leaving][${key}="${CSS.escape(id)}"]`
    return row.querySelector<HTMLElement>(
      `:scope > ${copy}, :scope > [data-flow-group] > ${copy}`,
    )
  }
  let seen = new Map<Element, { spot: Placed; running: Running[] }>()
  // The inline `position` and `z-index` each item lifted over the others had.
  const lifted = new Map<HTMLElement, { position: string; zIndex: string }>()
  // A row that isn't drawn, under `display: none` or skipped by
  // `content-visibility`, has no places: what is seen there is forgotten, so
  // a row drawn again starts where it is, with nothing gliding or fading in.
  const drawn = () => row.checkVisibility({ contentVisibilityAuto: true })
  const measure = () => {
    if (!drawn()) {
      seen = new Map()
      return
    }
    const box = row.getBoundingClientRect()
    const all = placed()
    // Every item's transitions in one read, not one read each: a whole rewrite has hundreds of words.
    const mine = new Map<Element, CSSTransition[]>(all.map((item) => [item, []]))
    for (const transition of runningTransitions(row, { subtree: true })) {
      let at = (transition.effect as KeyframeEffect | null)?.target ?? null
      while (at && at !== row && !mine.has(at)) at = at.parentElement
      if (at && at !== row) mine.get(at)!.push(transition)
    }
    seen = new Map()
    for (const item of all) {
      seen.set(item, {
        spot: spotOf(item, row, box),
        running: runningOn(item, mine.get(item)),
      })
    }
  }

  /** Every item that moved glides there from where it was seen. Reads first, then writes, so the row is laid out once. */
  const glide = (over: ReadonlySet<Element> = new Set()) => {
    if (!drawn()) {
      measure()
      return
    }
    const held = holding?.()
    const box = row.getBoundingClientRect()
    const starts: [HTMLElement, readonly [number, number]][] = []
    const fades: [HTMLElement, { spot: Placed; running: Running[] }][] = []
    for (const item of placed()) {
      const was = seen.get(item)
      if (!was || item.hasAttribute('data-flow-held')) continue
      const [x, y] = translateOf(getComputedStyle(item).translate)
      const now = spotOf(item, row, box)
      const right = now.direction === 'rtl'
      const from =
        was.spot.direction === now.direction
          ? was.spot
          : { ...was.spot, x: was.spot.across }
      const start = flowStart(from, [right ? -x : x, y], now)
      if (!start) continue
      if (flowMoveOf(start, now.height, across) === 'fade') fades.push([item, was])
      else starts.push([item, right ? [-start[0], start[1]] : start])
    }
    if (fades.length > 0) {
      // One fading back to where its copy still fades out, as on an undo,
      // turns back from that copy rather than fading in from nothing.
      const back = new Map<HTMLElement, HTMLElement>()
      for (const [item] of fades) {
        const copy = copyOf(item)
        if (!copy) continue
        const box = item.getBoundingClientRect()
        const at = copy.getBoundingClientRect()
        if (
          Math.abs(box.top - at.top) < box.height / 2 &&
          Math.abs(box.left - at.left) < box.width
        )
          back.set(item, copy)
      }
      // Out where it was seen, as a copy, and in where it now is, from no glide of before.
      leaveAsCopies(
        fades.map(([item, was]) =>
          leaving(item, was.spot, was.running, row, item.parentElement ?? row, item),
        ),
      )
      const faded = fades.map(([item]) => item)
      for (const item of faded)
        for (const transition of runningTransitions(item, {
          property: 'translate',
        }))
          transition.cancel()
      for (const [item, copy] of back) returnFromCopy(item, copy)
      const fresh = faded.filter((item) => !back.has(item))
      withoutTransition(fresh, () => {
        for (const item of fresh) item.style.opacity = '0'
      })
      for (const item of fresh) item.style.removeProperty('opacity')
    }
    for (const [item, [x, y]] of starts) {
      item.dataset.flow = 'start'
      item.style.translate = `${x}px ${y}px`
      if (over.has(item) && !item.hasAttribute('data-flow-over')) {
        item.dataset.flowOver = ''
        const { position, zIndex } = item.style
        if (getComputedStyle(item).position === 'static') item.style.position = 'relative'
        item.style.zIndex = '1'
        lifted.set(item, { position, zIndex })
      }
    }
    // Each item's own style: reading the row's commits only what the row
    // needs, so in Firefox the items would never take their start and land
    // at once.
    for (const [item] of starts) commitStyles(item)
    for (const [item] of starts) {
      delete item.dataset.flow
      item.style.translate = ''
      item.dataset.flowing = ''
      const latest = startRun(item)
      void transitionsSettled(item, { property: 'translate' }).then(() => {
        if (!latest()) return
        delete item.dataset.flowing
        const was = lifted.get(item)
        if (!was) return
        lifted.delete(item)
        delete item.dataset.flowOver
        Object.assign(item.style, was)
      })
    }
    measure()
    held?.()
  }

  // An item that changes size glides to where that puts it. The row, its
  // parent, what sits beside it and its offset parent can move the row when
  // they are resized (the window, a longer label beside it): that moves
  // things with no glide, and they are measured again where they now are.
  // Items stacked one under another (a table's rows) move only when one
  // changes height, so a change of width, such as columns that glide, needs
  // no glide.
  const around = new Set<Element>(
    [
      row,
      row.offsetParent,
      row.parentElement,
      ...(row.parentElement?.children ?? []),
    ].filter((element): element is Element => element !== null),
  )
  const stacked =
    row instanceof HTMLTableElement || row instanceof HTMLTableSectionElement
  const heights = new WeakMap<Element, number>()
  const widths = new WeakMap<Element, number>()
  const aroundOnly = (entries: readonly ResizeObserverEntry[]) =>
    entries.every((entry) => around.has(entry.target))
  const resizes = new ResizeObserver((entries) => {
    let moves = false
    let narrowed = false
    // The row's height moves in one read for every entry: one read each
    // walked every running animation on the page once per word.
    let sizing: readonly CSSTransition[] | undefined
    for (const entry of entries) {
      if (around.has(entry.target)) {
        const width = entry.borderBoxSize[0]?.inlineSize ?? 0
        const was = widths.get(entry.target)
        if (was !== undefined && Math.abs(was - width) >= 0.5) narrowed = true
        widths.set(entry.target, width)
        continue
      }
      const height = entry.borderBoxSize[0]?.blockSize ?? 0
      const width = entry.borderBoxSize[0]?.inlineSize ?? 0
      const changed = {
        width: widths.get(entry.target) !== width,
        height: heights.get(entry.target) !== height,
      }
      if (
        sizeMoves({
          stacked,
          heightChanged: changed.height,
          sizing: (sizing ??= runningTransitions(row, {
            property: ['width', 'height'],
            subtree: true,
          })).some((transition) => {
            if (!sizesItself(transition.transitionProperty, changed)) return false
            const target = (transition.effect as KeyframeEffect | null)?.target
            return target ? entry.target.contains(target) : false
          }),
        })
      )
        moves = true
      heights.set(entry.target, height)
      widths.set(entry.target, width)
    }
    const inside = changedInside
    changedInside = false
    const change = { moved: moves, narrowed, inside }
    if (resizeGlides(change)) glide()
    // What sits around the row only grew or shrank in height, such as the
    // frame that follows it while it moves: nothing in the row moved
    // against it, so what was seen still holds. Measuring every item on
    // every frame of that move held the main thread (LGL-654: a Text
    // diff's words, about 330 reads a frame).
    else if (!aroundOnly(entries) || narrowed || inside) measure()
    resized?.(resizeJumps(change))
  })

  // What changes inside the row since the last look.
  let changedInside = false
  let changeCount = 0
  const changes = new MutationObserver((records) => {
    if (records.some(changesContent)) {
      // Only for the frame it lands in: a resize it causes reaches the
      // observer in that frame, and a later one comes from outside.
      changedInside = true
      const change = ++changeCount
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (change === changeCount) changedInside = false
        }),
      )
    }
  })

  const mutations = new MutationObserver((all) => {
    // Only the row's own children and its groups': what changes inside an item is the item's.
    const records = all.filter(
      (record) =>
        record.target === row ||
        (record.target.parentNode === row && isGroup(record.target)),
    )
    if (records.length === 0) return
    // An item mounted again under the same key, such as a word whose run of
    // one direction merged into the one before it, is the item it replaces.
    const replaced = new Map<HTMLElement, { spot: Placed; running: Running[] }>()
    const taken = new Set<Element>()
    if (key) {
      const goneByKey = new Map<string, Element>()
      for (const record of records)
        for (const node of record.removedNodes)
          for (const item of itemsIn(node)) {
            const id = item.getAttribute(key)
            if (id !== null && seen.has(item) && !row.contains(item))
              goneByKey.set(id, item)
          }
      for (const record of records)
        for (const node of record.addedNodes)
          for (const item of itemsIn(node)) {
            const id = item.getAttribute(key)
            const was = id === null ? undefined : goneByKey.get(id)
            if (was === undefined || seen.has(item) || item.hasAttribute('data-leaving'))
              continue
            replaced.set(item, seen.get(was)!)
            taken.add(was)
            goneByKey.delete(id!)
          }
    }
    // A copy that has finished leaving sits out of the flow, so going moves
    // nothing. What was seen may be stale by then, as when the frame around
    // the row moved it while it followed the row's height, and gliding from
    // there would move every item a second time.
    if (onlyCopiesWent(records)) {
      measure()
      return
    }
    // Transitions that started this frame are read before an item leaves with them.
    if (readFrame) {
      cancelAnimationFrame(readFrame)
      readStarted()
    }
    const moved: Taken[] = []
    const gone: Leaving[] = []
    let box: DOMRect | undefined
    const inView = (spot: Placed) => {
      box ??= row.getBoundingClientRect()
      const top = box.top + spot.top + spot.rowTop - row.offsetTop
      const left = box.left + spot.left + spot.rowLeft - row.offsetLeft
      return (
        top < innerHeight &&
        top + spot.height > 0 &&
        left < innerWidth &&
        left + spot.width > 0
      )
    }
    for (const record of records) {
      for (const node of [...record.addedNodes].flatMap(itemsIn)) {
        const was = seen.get(node) ?? replaced.get(node)
        if (was) seen.set(node, was)
        // One moved to another place (a list that reorders) is put back as it
        // was: put in again, it would play its entrance's starting style, and
        // taken out, it lost the glide it was on, so it takes up where that
        // had got to.
        // A held one keeps its other transitions, such as a lift, but its
        // `translate` is its holder's.
        if (was) {
          // A part on a move of its own keeps it, and what it ran before.
          const owning = [
            ...(node.matches('[data-own-move]') ? [node] : []),
            ...node.querySelectorAll<HTMLElement | SVGElement>('[data-own-move]'),
          ]
          const running = was.running.filter(
            ({ transition, path }) =>
              !(
                node.hasAttribute('data-flow-held') &&
                transition.transitionProperty === 'translate'
              ) && !owning.includes(atPath(node, path) as HTMLElement),
          )
          // Its parts too: a part with an entrance of its own, such as a bar
          // that grows, would play its starting style again once the node
          // is back.
          const parts = [
            node,
            ...node.querySelectorAll<HTMLElement | SVGElement>('*'),
          ].filter((part) => !owning.includes(part))
          withoutTransition(parts, () => moved.push(...takeOver(node, running)))
        } else if (!node.hasAttribute('data-leaving')) {
          // Not a copy this code just put in for one that left.
          const copy = copyOf(node)
          if (copy) returnFromCopy(node, copy)
        }
      }
      // A group taken out takes its items with it: their copies go into the row where it was.
      const target = record.target as HTMLElement
      const into = row.contains(target) ? target : row
      const next = record.nextSibling?.parentNode === into ? record.nextSibling : null
      for (const node of record.removedNodes) {
        for (const item of itemsIn(node)) {
          const was = seen.get(item)
          // One moved to another place in the row (a list that reorders) is still there.
          if (row.contains(item) || taken.has(item)) continue
          resizes.unobserve(item)
          // One not laid out, such as a row folded away, just goes.
          if (!was) continue
          if (item.hasAttribute('data-flow-away')) continue
          // A copy no one could see isn't made: many rows going at once, such
          // as a long list cut back to a few, would each be styled and laid
          // out for nothing.
          if (!inView(was.spot)) continue
          gone.push(leaving(item, was.spot, was.running, row, into, next))
        }
      }
    }
    if (gone.length > 0) leaveAsCopies(gone)
    glide(reordered([...seen.keys()], placed()))
    // Handed back to their transitions, from where they were.
    for (const [part, property] of moved) part.style.removeProperty(property)
    for (const item of matching()) resizes.observe(item)
  })

  // A transition that starts inside an item after it was measured (a
  // marker's colours when its status changes) is read as it starts, so a
  // copy of the item takes it up from where it got to. Each item is read
  // once in the frame its transitions start, however many start: a row of
  // cells that all change at once would read the row once for each.
  const startedIn = new Set<HTMLElement>()
  let readFrame = 0
  const readStarted = () => {
    readFrame = 0
    for (const item of startedIn) {
      const was = seen.get(item)
      if (was && item.isConnected) was.running = runningOn(item)
    }
    startedIn.clear()
  }
  const started = (event: Event) => {
    let item = event.target instanceof Element ? event.target : null
    while (item && item !== row && !seen.has(item)) item = item.parentElement
    if (!(item instanceof HTMLElement) || !seen.has(item)) return
    startedIn.add(item)
    // Animation frame callbacks run after the frame's transition events, in the same frame.
    readFrame ||= requestAnimationFrame(readStarted)
  }
  row.addEventListener('transitionrun', started)
  for (const element of around) resizes.observe(element)
  for (const item of matching()) resizes.observe(item)
  measure()
  mutations.observe(row, { childList: true, subtree: true })
  changes.observe(row, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  return () => {
    mutations.disconnect()
    changes.disconnect()
    row.removeEventListener('transitionrun', started)
    cancelAnimationFrame(readFrame)
    resizes.disconnect()
  }
}

/**
 * An item of a list that flows, such as a directory's card or a changelog's
 * release: it glides to its place when the list changes, fades in when it
 * arrives after the list's first paint, and its copy fades out where it was
 * when it leaves. The list is `group/flow`, marked `data-mounted`
 * (`markMounted`).
 */
export const flowItemClassName =
  '[transition:translate_var(--motion-layout-duration)_var(--motion-layout-easing),opacity_var(--motion-enter-duration)_var(--motion-enter-easing)] group-data-mounted/flow:starting:opacity-0 data-[flow=start]:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing)] motion-reduce:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing)] data-leaving:opacity-0 data-leaving:[transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing),translate_var(--motion-layout-duration)_var(--motion-layout-easing)] motion-reduce:data-leaving:[transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing)]'

/**
 * A row whose `items` flow, in a frame that moves to the row's height as it
 * wraps: give `frame` and `row` to the two elements, the row inside the
 * frame. The frame needs a height transition and `overflow: clip`, and is
 * marked `data-sizing` while it moves.
 */
export function useFlow<Frame extends HTMLElement, Row extends HTMLElement>(
  items: string,
  /** The attribute that says which thing an item is: see `followFlow`. */
  key?: string,
  { across }: Pick<Parameters<typeof followFlow>[2] & {}, 'across'> = {},
) {
  const frame = useRef<Frame>(null)
  const row = useRef<Row>(null)
  useEffect(() => {
    if (!frame.current || !row.current) return
    // Items that rewrap where they are, the row narrowed from outside, take
    // the frame's new height at once too. The flow is followed first, so it
    // has looked at each change before the frame does.
    let jumps = false
    const frameNode = frame.current
    const rowNode = row.current
    // The frame's height and the row's, as last laid out with nothing held.
    let rest = { frame: frameNode.offsetHeight, row: rowNode.offsetHeight }
    const remember = () => {
      if (!frameNode.style.height)
        rest = { frame: frameNode.offsetHeight, row: rowNode.offsetHeight }
    }
    const sizes = new ResizeObserver(remember)
    sizes.observe(frameNode)
    const stopFlow = followFlow(rowNode, items, {
      key,
      across,
      resized: (next) => {
        jumps = next
      },
      // The frame keeps its old height while the items are measured, as it
      // will on the first frame of its move to the new one: in a box that
      // centres the frame, its new height would move the row, and every item
      // would start from a place that much off. A frame already moving
      // keeps its own height. Let go at once if the row's height didn't
      // change, since the frame then has no move to make.
      holding: () => {
        if (frameNode.style.height) return undefined
        const held = `${rest.frame}px`
        frameNode.style.height = held
        return () => {
          if (rowNode.offsetHeight === rest.row) {
            frameNode.style.height = ''
            return
          }
          // The frame's own move takes the height from here, once the
          // resize is seen, after this frame's callbacks. One that never
          // starts, the height being the same after all, leaves it held, so
          // it is let go the frame after.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              if (
                frameNode.style.height === held &&
                runningTransitions(frameNode, { property: 'height' }).length === 0
              ) {
                frameNode.style.height = ''
                remember()
              }
            }),
          )
        }
      },
    })
    const stopHeight = followHeight(frame.current, row.current, {
      instant: () => jumps,
      // Marked while it moves to the row's height, so it can clip to its own
      // edge then: a row taller than it would otherwise add to what a
      // scroller around it can scroll, and show its scrollbar for the move.
      moving: () => {
        frameNode.dataset.sizing = ''
        return undefined
      },
      // Its new height, once layout has it back: a frame already that tall
      // doesn't change size then, so the observer wouldn't see it.
      settled: () => {
        delete frameNode.dataset.sizing
        remember()
      },
    })
    return () => {
      stopHeight()
      stopFlow()
      sizes.disconnect()
    }
  }, [items, key, across])
  return { frame, row }
}

/**
 * A list whose items glide when one comes or goes, keyed by `data-flow-key`:
 * give the ref to the list, which is `group/flow relative isolate`, and
 * `flowItemClassName` to each item. One that arrives after the first paint
 * fades in.
 */
export function useFlowList<List extends HTMLElement>(
  items = ':scope > [data-flow-key]',
) {
  const list = useRef<List>(null)
  const followed = useRef<{ node: List; items: string; stop: () => void } | null>(null)
  // After every render, since the list can come and go: it isn't there while the page loads, or has nothing to show.
  useEffect(() => {
    const node = list.current
    if (followed.current?.node === node && followed.current?.items === items) return
    followed.current?.stop()
    followed.current = null
    if (!node) return
    const stopMounted = markMounted(node)
    const stopFlow = followFlow(node, items, { key: 'data-flow-key' })
    followed.current = {
      node,
      items,
      stop: () => {
        stopFlow()
        stopMounted?.()
      },
    }
  })
  useEffect(
    () => () => {
      followed.current?.stop()
      followed.current = null
    },
    [],
  )
  return list
}

/**
 * `focusAfterLeaving` for an item a write takes out, which may have gone by
 * the time the write settles: call it before the write, while the item still
 * has its neighbours, and what it returns once the write has worked.
 */
export function focusOnceLeft(
  item: HTMLElement | null,
  target: string,
  otherwise: () => HTMLElement | null,
) {
  const items = [...(item?.parentElement?.children ?? [])]
  const at = item ? items.indexOf(item) : -1
  const beside = [...items.slice(at + 1), ...items.slice(0, Math.max(at, 0)).reverse()]
  return () =>
    requestAnimationFrame(() => {
      const placed = beside.find(
        (each) => each.isConnected && !each.hasAttribute('data-leaving'),
      )
      ;(placed?.querySelector<HTMLElement>(target) ?? otherwise())?.focus()
    })
}

/**
 * Once `item` has left its list, focus goes to the control `target` picks in
 * the item that took its place, else in the one before it, skipping copies
 * still leaving; when none stays, to what `otherwise` gives. Call it as the
 * item is taken out: it focuses on the next frame, once the item has gone.
 * Items are the item's siblings, or with `among` the elements its selector
 * finds in its `root` in order, such as chips that sit inside groups; one
 * that React has put back elsewhere by then is found again by its
 * `data-flow-key`.
 */
export function focusAfterLeaving(
  item: HTMLElement | null,
  target: string,
  otherwise: () => HTMLElement | null,
  { among }: { among?: { root: Element; items: string } } = {},
) {
  const staying = (from: Element | null | undefined, step: 'next' | 'previous') => {
    let at = from
    while (at && at.hasAttribute('data-leaving'))
      at = step === 'next' ? at.nextElementSibling : at.previousElementSibling
    return at
  }
  let next: Element | null | undefined
  if (among && item) {
    const items = [...among.root.querySelectorAll(among.items)].filter(
      (each) => !each.hasAttribute('data-leaving'),
    )
    const inside = (each: Element) => item.contains(each)
    const at = items.findIndex(inside)
    next =
      at < 0
        ? null
        : (items.slice(at).find((each) => !inside(each)) ??
          items
            .slice(0, at)
            .filter((each) => !inside(each))
            .at(-1))
  } else
    next =
      staying(item?.nextElementSibling, 'next') ??
      staying(item?.previousElementSibling, 'previous')
  const key = next?.getAttribute('data-flow-key')
  requestAnimationFrame(() => {
    const placed =
      next?.isConnected || !key || !among
        ? next
        : among.root.querySelector(
            `[data-flow-key="${CSS.escape(key)}"]:not([data-leaving])`,
          )
    ;(placed?.querySelector<HTMLElement>(target) ?? otherwise())?.focus()
  })
}
