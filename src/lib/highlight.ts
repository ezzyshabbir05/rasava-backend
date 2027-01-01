import { commitStyles } from '@/lib/refs'
import {
  FOLLOWS_TRANSITION,
  runningTransitions,
  withoutTransition,
} from '@/lib/resize'
import { registerProperties } from '@/lib/run-progress'

/** Where the highlight is in its life. The layer carries it as `data-highlight`. */
export type HighlightState = 'hidden' | 'shown' | 'fading'

/** What happened: it was sent to an item, sent to none, or finished fading. */
export type HighlightEvent = 'item' | 'none' | 'faded'

/**
 * What the layer does: appear in place, slide to the item, start to fade,
 * finish hiding, or nothing.
 */
export type HighlightStep = 'appear' | 'slide' | 'fade' | 'hide' | 'stay'

const STEPS: Record<
  HighlightState,
  Record<HighlightEvent, readonly [HighlightState, HighlightStep]>
> = {
  hidden: {
    item: ['shown', 'appear'],
    none: ['hidden', 'stay'],
    faded: ['hidden', 'stay'],
  },
  shown: {
    item: ['shown', 'slide'],
    none: ['fading', 'fade'],
    faded: ['shown', 'stay'],
  },
  fading: {
    item: ['shown', 'slide'],
    none: ['fading', 'stay'],
    faded: ['hidden', 'hide'],
  },
}

/** The state after `event`, and what the layer does to get there. */
export function highlightStep(
  state: HighlightState,
  event: HighlightEvent,
): readonly [HighlightState, HighlightStep] {
  return STEPS[state][event]
}

type Box = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left' | 'width' | 'height'>

/**
 * Where the highlight goes, in px from each edge of its layer, and the item's
 * four corners (top left, top right, bottom right, bottom left), so it takes
 * the item's exact shape. A pill's 9999px is capped at half the item's
 * shorter side, so a corner never animates from it. `scale` is how much the
 * group is drawn larger or smaller than it is laid out, as in a dialog that
 * scales in: the boxes are measured as drawn, and the highlight is placed in
 * the group's own px.
 */
export function highlightBox(
  layer: Box,
  item: Box,
  corners: readonly string[],
  scale = 1,
  outset: Outset = NO_OUTSET,
) {
  const cap = Math.min(item.width, item.height) / scale / 2
  // A corner drawn past its item is the item's corner grown by the same distance.
  const grown = Math.min(...outset)
  const [tl, tr, br, bl] = corners.map(
    (corner) => Math.min(Number.parseFloat(corner) || 0, cap) + grown,
  )
  return {
    top: (item.top - layer.top) / scale - outset[0],
    right: (layer.right - item.right) / scale - outset[1],
    bottom: (layer.bottom - item.bottom) / scale - outset[2],
    left: (item.left - layer.left) / scale - outset[3],
    tl,
    tr,
    br,
    bl,
  }
}

/** How far past its item a highlight is drawn, in px: top, right, bottom and left. */
export type Outset = readonly [number, number, number, number]

const NO_OUTSET: Outset = [0, 0, 0, 0]

/** A computed `translate` (`Xpx Ypx`, `Xpx`, or `none`) as x and y in px. */
export function translateOf(translate: string): readonly [number, number] {
  const [x = 0, y = 0] = translate
    .split(' ')
    .map((value) => Number.parseFloat(value) || 0)
  return [x, y]
}

/**
 * A computed `clip-path: inset(…)` as its top, right, bottom and left in px,
 * however many of the four it writes out; null when it isn't an inset.
 */
export function insetsOf(
  clipPath: string,
): readonly [number, number, number, number] | null {
  const match = /^inset\(([^)]*?)(?:\s+round\s[^)]*)?\)$/.exec(clipPath.trim())
  if (!match) return null
  const values = match[1]!
    .trim()
    .split(/\s+/)
    .map((value) => Number.parseFloat(value))
  if (values.length === 0 || values.length > 4 || values.some(Number.isNaN)) return null
  const [top, right = top, bottom = top, left = right] = values as [number, ...number[]]
  return [top, right, bottom, left]
}

/**
 * Whether two placements put the highlight in the same place and shape, to
 * half a pixel: a row whose corners change as picked rows join is a new shape.
 */
export function sameBox(
  a: ReturnType<typeof highlightBox>,
  b: ReturnType<typeof highlightBox>,
) {
  return (['left', 'top', 'bottom', 'right', 'tl', 'tr', 'br', 'bl'] as const).every(
    (edge) => Math.abs(a[edge] - b[edge]) < 0.5,
  )
}

/**
 * Every box whose size can move `item` inside `group` without changing the
 * size of the item or the group: its ancestors' siblings, up to the group.
 * One section closing as another opens moves the rows of both and leaves the
 * list as tall as it was (2026-11-19: the docs sidebar's current page tint
 * stayed where the Blocks section's first row had been).
 */
export function boxesAround(item: Element, group: Element) {
  const boxes: Element[] = []
  for (let node = item; node !== group;) {
    const parent = node.parentElement
    if (!parent) break
    for (const sibling of parent.children) if (sibling !== node) boxes.push(sibling)
    node = parent
  }
  return boxes
}

/** Whether `item` is sliding into a new place on a translate transition. */
/**
 * The `translate` transitions sliding `item` into a new place: its own, and
 * those of the boxes around it inside `within`, such as a list's row that
 * glides when the list changes (the `flow` lib) with the item inside it.
 * Boxes from `within` up move the highlight's layer too, so they don't count.
 */
function slidesOf(item: HTMLElement, within?: Element | null): CSSTransition[] {
  const slides: CSSTransition[] = []
  for (
    let at: HTMLElement | null = item;
    at && at !== within && (within ? within.contains(at) : at === item);
    at = at.parentElement
  )
    slides.push(...runningTransitions(at, { property: 'translate' }))
  return slides
}

function sliding(item: HTMLElement, within?: Element | null) {
  return slidesOf(item, within).length > 0
}

/**
 * Where `item` is, or where it is going while it slides there on a
 * `translate` transition: its box with those transitions seeked to their
 * end and straight back, in one task, so nothing is drawn in between. That
 * reads the end whatever the translate is written in, such as a `calc()`
 * with percentages, which can't be added up from outside.
 */
function boxOf(item: HTMLElement, within?: Element | null): Box {
  const moving = slidesOf(item, within)
  if (moving.length === 0) return item.getBoundingClientRect()
  const times = moving.map((transition) => transition.currentTime)
  for (const transition of moving) {
    const end = Number(transition.effect?.getComputedTiming().endTime ?? 0)
    transition.currentTime = Math.max(0, end - 0.01)
  }
  const box = item.getBoundingClientRect()
  moving.forEach((transition, at) => {
    transition.currentTime = times[at] ?? null
  })
  return box
}

// Written out whole, once per role, so Tailwind finds every class.
const highlightClasses = {
  layout:
    'pointer-events-none absolute inset-0 opacity-0 [clip-path:inset(var(--highlight-top)_var(--highlight-right)_var(--highlight-bottom)_var(--highlight-left)_round_var(--highlight-tl)_var(--highlight-tr)_var(--highlight-br)_var(--highlight-bl))] [transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing)] data-[highlight=shown]:opacity-100 motion-safe:data-[highlight=shown]:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing),clip-path_var(--motion-layout-duration)_var(--motion-layout-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing)] motion-reduce:data-[highlight=shown]:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing)] motion-safe:data-[highlight=fading]:[transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing),clip-path_var(--motion-layout-duration)_var(--motion-layout-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing)]',
  morph:
    'pointer-events-none absolute inset-0 opacity-0 [clip-path:inset(var(--highlight-top)_var(--highlight-right)_var(--highlight-bottom)_var(--highlight-left)_round_var(--highlight-tl)_var(--highlight-tr)_var(--highlight-br)_var(--highlight-bl))] [transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing)] data-[highlight=shown]:opacity-100 motion-safe:data-[highlight=shown]:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing),clip-path_var(--motion-morph-duration)_var(--motion-morph-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing)] motion-reduce:data-[highlight=shown]:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing)] motion-safe:data-[highlight=fading]:[transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing),clip-path_var(--motion-morph-duration)_var(--motion-morph-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing)]',
}

/**
 * The layer's classes: it fades in on `enter` and out on `exit`, slides on
 * `layout`, and changes colour (a press, a destructive row) on `press`. Under
 * reduced motion it only fades. Give it a colour, and a `z-` that puts it
 * behind or over the items.
 */
export const highlightClassName = highlightClasses.layout

/**
 * `highlightClassName` for a highlight that marks the pick, as a segmented
 * control's thumb: it moves on `morph`, as the Tabs' pill does, where one
 * that follows the pointer moves on `layout`.
 */
export const pickClassName = highlightClasses.morph

/** The fill behind a picked tile, large enough to need less than a row's: a step deeper than the highlight's tint. */
export const pickedTileClassName = 'bg-foreground/4.5 dark:bg-foreground/8'

/** The tint of an item under the highlight. */
export const rowTintClassName = 'bg-hover'

/**
 * A pick outside a track sinks: a grey a step deeper than the highlight's
 * tint, so the two never read as one, as a pressed Toggle, a menu's picked
 * radio row and the picked row of rows Tabs. It
 * needs a second cue beside it, such as a medium label or full ink against a
 * muted one. `sunkColorClassName` sets the grey as `--sunk`, for a class
 * under a state (`aria-checked:bg-(--sunk)`); `sunkClassName` fills with it.
 */
export const sunkColorClassName =
  '[--sunk:color-mix(in_oklab,var(--foreground)_10%,transparent)] dark:[--sunk:color-mix(in_oklab,var(--foreground)_16%,transparent)]'

export const sunkClassName = `${sunkColorClassName} bg-(--sunk)`

/** `--sunk` a step fainter, for a pick as large as a row, or one its text marks too, as the Sidebar's current page: still deeper than a lit row's tint. */
export const faintSunkColorClassName =
  '[--sunk:color-mix(in_oklab,var(--foreground)_6%,transparent)] dark:[--sunk:color-mix(in_oklab,var(--foreground)_11%,transparent)]'

/*
 * A row lights in place under the pointer and with visible focus, never
 * under a highlight that slides from row to row. What lights it and where
 * the tint is painted are apart, since they are not always one element (a
 * Table row lights and its cells paint; a Tree item takes focus and its row
 * paints). The element that lights sets `--tint` and darker muted text,
 * so the text keeps 4.5:1 on the tint, and its share of `exit`, `--tint-span`,
 * to none, so the tint shows at once; unlit, it fades out on `exit`.
 */

/**
 * On the element that lights a row: unlit, so a row inside a lit one stays
 * unlit, and the tint and text a state below sets.
 */
export const rowLitBaseClassName =
  '[--tint:transparent] [--tint-span:1] [--tint-lit:var(--hover)] [--tint-text:color-mix(in_oklab,var(--foreground)_70%,var(--background))]'

/** Lit under the pointer. */
export const rowLitOnHoverClassName =
  'hover:[--tint:var(--tint-lit)] hover:[--tint-span:0] hover:[--muted-foreground:var(--tint-text)]'

/** Lit with visible focus on it. */
export const rowLitOnFocusClassName =
  'focus-visible:[--tint:var(--tint-lit)] focus-visible:[--tint-span:0] focus-visible:[--muted-foreground:var(--tint-text)]'

/** Lit with visible focus inside it. */
export const rowLitWithFocusInsideClassName =
  'has-focus-visible:[--tint:var(--tint-lit)] has-focus-visible:[--tint-span:0] has-focus-visible:[--muted-foreground:var(--tint-text)]'

/** Lights a row while it has `data-lit`, for a row its component lights, such as the two an Allocation's divider moves between. */
export const rowLitWhenMarkedClassName =
  'data-lit:[--tint:var(--tint-lit)] data-lit:[--tint-span:0] data-lit:[--muted-foreground:var(--tint-text)]'

/** A row that lights itself under the pointer and with visible focus on or inside it. */
export const rowLitClassName = `${rowLitBaseClassName} ${rowLitOnHoverClassName} ${rowLitOnFocusClassName} ${rowLitWithFocusInsideClassName}`

/**
 * Paints its row's tint as an inset shadow, over its own fill (a picked
 * row's, a current page's) and under its content. Its colours answer a press
 * on `press`; the tint, and a focus ring drawn with it, shows at once and
 * fades out on `exit`.
 */
export const rowTintPaintClassName =
  'inset-shadow-[0_0_0_100vmax] inset-shadow-(color:--tint,transparent) [transition:color_var(--motion-press-duration)_var(--motion-press-fade-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing),box-shadow_calc(var(--motion-exit-duration)*var(--tint-span))_var(--motion-exit-fade-easing)]'

/**
 * Paints its row's tint as a layer over the row, for a row whose content
 * has a ground of its own the tint must cover, such as an Item's border or
 * a Notification row's buttons.
 */
export const rowTintLayerClassName =
  'pointer-events-none absolute inset-0 rounded-[inherit] bg-(--tint,transparent) transition-[background-color] duration-[calc(var(--motion-exit-duration)*var(--tint-span))] ease-(--motion-exit-fade-easing)'

/**
 * The layer over a group of rows, as the Table's and the Tree's: a faint
 * tint over the rows, under nothing else.
 */
export const rowHighlightClassName = `${highlightClassName} z-20 ${rowTintClassName}`

/**
 * A picked row's fill, as the Tree's and the Listbox's: sunk, a step deeper
 * than a lit row's tint, and the system's own colours under forced colours.
 * On the row, which carries `data-selected` when picked.
 */
export const pickedRowClassName = `${faintSunkColorClassName} [&[data-selected]]:bg-(--sunk) forced-colors:[&[data-selected]]:bg-[Highlight] forced-colors:[&[data-selected]]:text-[HighlightText] forced-colors:[&[data-selected]]:forced-color-adjust-none forced-colors:[&[data-selected]]:**:text-[HighlightText]`

/**
 * Muted text in a tinted row (picked, or under the highlight) is darker, so
 * it keeps 4.5:1 on the tint. On the row, picked when its list says so:
 * `data-selected`, `data-checked`, `aria-selected`, a radio row's
 * `aria-checked` or `aria-current`, or `data-landed` on the row a link leads to.
 */
export const tintedRowTextClassName =
  '[&:is([data-selected],[data-checked],[aria-selected=true],[aria-checked=true],[aria-current=true],[aria-current=page],[data-landed])]:[--muted-foreground:color-mix(in_oklab,var(--foreground)_70%,var(--background))] [&[data-glided]]:[--muted-foreground:color-mix(in_oklab,var(--foreground)_70%,var(--background))]'

export interface Highlight {
  /** Where it is in its life. */
  readonly state: () => HighlightState
  /**
   * Sends it to `item`, or with null fades it out where it is. `from` is the
   * box it first appears on before sliding to `item`, used only when it
   * appears.
   */
  move: (item: HTMLElement | null, from?: Box) => void
  /**
   * Hides it for a popup that opens: at once (`instant`) when the popup had
   * gone, or from where it is when the popup opens again while it closes.
   */
  reset: (instant: boolean) => void
  /**
   * The group changed under it, as a list does when it filters: it goes with
   * its item to the item's new place, sliding when the item slides there and
   * at once when the item was simply laid out there. It fades once its item
   * has gone.
   */
  refit: () => void
  /**
   * Puts it on `item` at once, shown, with nothing moving or fading: where a
   * pick already is when the page paints.
   */
  jump: (item: HTMLElement) => void
  /** The item it is on, or null. */
  item: () => HTMLElement | null
  stop: () => void
}

/**
 * The window's variables, as lengths that don't inherit. Inherited, every
 * element inside the layer, such as a chart axis's copy of each name, has
 * its style worked out again on each step of the highlight.
 */
function registerHighlightProperties() {
  registerProperties(
    ['left', 'top', 'bottom', 'right', 'tl', 'tr', 'br', 'bl'].map((key) => ({
      name: `--highlight-${key}`,
      syntax: '<length>',
      inherits: false,
      initialValue: '0px',
    })),
  )
}

/**
 * Drives `layer` through its states. The item under it gets `data-glided`,
 * so what's inside can follow, and its `data-variant` is copied to the layer
 * (a destructive menu row tints it). It follows its item when the item or
 * the group changes size, and fades when the item goes. Kept outside any
 * component: the React Compiler can drop the forced style read it makes.
 */
export function createHighlight(
  layer: HTMLElement,
  { outset = NO_OUTSET }: { outset?: Outset } = {},
): Highlight {
  registerHighlightProperties()
  let state: HighlightState = 'hidden'
  let item: HTMLElement | null = null
  // Where it was last sent, from each edge of the layer.
  let placed: ReturnType<typeof highlightBox> | null = null
  // The item it fades out over, followed until it has faded, so it fades
  // where that item is even as the group changes size under it.
  let fadingOver: HTMLElement | null = null

  const measure = (box: Box, of: HTMLElement) => {
    const style = getComputedStyle(of)
    const area = layer.getBoundingClientRect()
    // Its laid-out width, unrounded and untouched by a transform: `offsetWidth`
    // rounds to whole px, which would read a group at rest as scaled.
    const laid = Number.parseFloat(getComputedStyle(layer).width)
    return highlightBox(
      area,
      box,
      [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ],
      laid > 0 ? area.width / laid : 1,
      outset,
    )
  }

  const write = (values: ReturnType<typeof highlightBox>) => {
    placed = values
    for (const [key, value] of Object.entries(values)) {
      layer.style.setProperty(`--highlight-${key}`, `${value}px`)
    }
  }

  const place = (box: Box, of: HTMLElement) => {
    // A glide that was following its moving item hands over from where it is
    // drawn: the transition to the new place starts there, not at the end of
    // the pursuit, which the variables already hold.
    if (pursuit) {
      const drawn = insetsOf(getComputedStyle(layer).clipPath)
      stopPursuit()
      if (drawn && placed) {
        const [top, right, bottom, left] = drawn
        const from = { ...placed, top, right, bottom, left }
        jump(() => write(from))
      }
    }
    write(measure(box, of))
    layer.dataset.variant = of.dataset.variant ?? 'default'
  }

  // A glide that goes on while the group changes size under it (a branch
  // above opening): the same move, for the time it had left, toward where its
  // item is now, retargeted each frame without starting again.
  let pursuit: { animation: Animation; from: number[] } | null = null
  const stopPursuit = () => {
    const running = pursuit
    pursuit = null
    running?.animation.cancel()
  }
  const clipOf = (insets: readonly number[], to: ReturnType<typeof highlightBox>) =>
    `inset(${insets.map((value) => `${value}px`).join(' ')} round ${to.tl}px ${to.tr}px ${to.br}px ${to.bl}px)`
  const insetsOfBox = (box: ReturnType<typeof highlightBox>) => [
    box.top,
    box.right,
    box.bottom,
    box.left,
  ]
  const pursue = (on: HTMLElement, wider: number, taller: number) => {
    const target = measure(boxOf(on, layer.parentElement), on)
    if (pursuit) {
      // The layer's own end and bottom edges moved: where it started stays put.
      const [top = 0, right = 0, bottom = 0, left = 0] = pursuit.from
      pursuit.from = [top, right + wider, bottom + taller, left]
      ;(pursuit.animation.effect as KeyframeEffect).setKeyframes([
        { clipPath: clipOf(pursuit.from, target) },
        { clipPath: clipOf(insetsOfBox(target), target) },
      ])
      jump(() => write(target))
      return true
    }
    const [transition] = runningTransitions(layer, { property: 'clip-path' })
    const timing = transition?.effect?.getComputedTiming()
    const drawn = insetsOf(getComputedStyle(layer).clipPath)
    if (!transition || !timing || !drawn) return false
    const left = Number(timing.endTime) - Number(timing.localTime ?? 0)
    if (!(left > 0)) return false
    const from = [drawn[0], drawn[1] + wider, drawn[2] + taller, drawn[3]]
    const easing = transition.effect?.getTiming().easing ?? 'linear'
    const rate = transition.playbackRate
    jump(() => write(target))
    const animation = layer.animate(
      [
        { clipPath: clipOf(from, target) },
        { clipPath: clipOf(insetsOfBox(target), target) },
      ],
      { duration: left, easing },
    )
    animation.playbackRate = rate
    // Chromium holds a clip-path animation at its start while its keyframes
    // change every frame, unless its start time is set.
    animation.startTime = document.timeline.currentTime
    const mine = { animation, from }
    pursuit = mine
    animation.finished.then(
      () => {
        if (pursuit === mine) pursuit = null
      },
      () => {},
    )
    return true
  }

  /**
   * Moves with `on` as `slide` carries it: from where the slide started it,
   * offset by the slide's first `translate`, to where it ends, at the
   * slide's own time, easing and rate. The insets move in px as the
   * translate does, so the highlight stays on the item every frame. False
   * when the slide can't be read, and the highlight moves its own way.
   */
  const ride = (on: HTMLElement, slide: CSSTransition) => {
    const effect = slide.effect
    if (!(effect instanceof KeyframeEffect)) return false
    const [first, last] = [effect.getKeyframes()[0], effect.getKeyframes().at(-1)]
    const timing = effect.getComputedTiming()
    if (!first || !last || slide.currentTime === null) return false
    const [fromX, fromY] = translateOf(String(first.translate ?? '0px'))
    const [toX, toY] = translateOf(String(last.translate ?? '0px'))
    const target = measure(boxOf(on, layer.parentElement), on)
    const [dx, dy] = [fromX - toX, fromY - toY]
    const from = [
      target.top + dy,
      target.right - dx,
      target.bottom - dy,
      target.left + dx,
    ]
    stopPursuit()
    jump(() => {
      write(target)
      layer.dataset.variant = on.dataset.variant ?? 'default'
    })
    const animation = layer.animate(
      [
        { clipPath: clipOf(from, target) },
        { clipPath: clipOf(insetsOfBox(target), target) },
      ],
      {
        duration: Number(timing.duration) || 0,
        delay: Number(effect.getTiming().delay) || 0,
        easing: effect.getTiming().easing ?? 'linear',
        id: FOLLOWS_TRANSITION,
      },
    )
    animation.playbackRate = slide.playbackRate
    animation.currentTime = slide.currentTime
    const mine = { animation, from }
    pursuit = mine
    animation.finished.then(
      () => {
        if (pursuit === mine) pursuit = null
      },
      () => {},
    )
    return true
  }

  const enter = (next: HighlightState) => {
    state = next
    layer.dataset.highlight = next
  }

  // The boxes around the item it is on, watched for a size change that moves it.
  let around: Element[] = []
  // A box stops being watched only once nothing it is watched for still needs it.
  const release = (boxes: Iterable<Element | null>) => {
    for (const box of boxes) {
      if (!box || box === layer || box === item || box === fadingOver) continue
      if (!around.includes(box)) sizes.unobserve(box)
    }
  }
  const watchAround = () => {
    const before = around
    const group = layer.parentElement
    around = item && group?.contains(item) ? boxesAround(item, group) : []
    for (const box of around) sizes.observe(box)
    release(before)
  }
  const follow = (next: HTMLElement | null) => {
    if (next === item) return
    const last = item
    last?.removeAttribute('data-glided')
    item = next
    if (next) {
      next.setAttribute('data-glided', '')
      sizes.observe(next)
    }
    watchAround()
    release([last])
  }

  const send = (event: HighlightEvent, next: HTMLElement | null, from?: Box) => {
    const [to, step] = highlightStep(state, event)
    if (step === 'stay') return
    if (step === 'appear' && next) {
      // Where the item is drawn now, which is not yet where it is going
      // when it slides into a new place.
      place(from ?? next.getBoundingClientRect(), next)
      // Painted where it appears before it may slide.
      commitStyles(layer)
    }
    enter(to)
    if (next) place(boxOf(next, layer.parentElement), next)
    const last = item
    follow(next)
    const faded = fadingOver
    fadingOver = step === 'fade' ? last : null
    if (fadingOver) sizes.observe(fadingOver)
    release([faded])
    // With no fade to wait for (a feel or a test that takes no time), it has faded now.
    if (step === 'fade' && !fadingOut()) send('faded', null)
  }

  const fadingOut = () => runningTransitions(layer, { property: 'opacity' }).length > 0
  const gliding = () =>
    pursuit !== null || runningTransitions(layer, { property: 'clip-path' }).length > 0

  const faded = (event: TransitionEvent) => {
    if (event.target === layer && event.propertyName === 'opacity') send('faded', null)
  }

  // Read first when the observer below reports the layer, once the page is
  // laid out: read here, every group on a page forced a layout as it mounted.
  let layerSize: readonly [number, number] | null = null
  // A layer that changes size mid-glide (rows that leave shorten their table
  // at once) would move the edges its insets are measured from: the glide
  // goes on from where it is drawn, kept there against the new size.
  const resized = () => {
    const [width, height] = [layer.offsetWidth, layer.offsetHeight]
    const [wider, taller] = layerSize
      ? [width - layerSize[0], height - layerSize[1]]
      : [0, 0]
    layerSize = [width, height]
    return [wider, taller] as const
  }
  const rebase = (wider: number, taller: number) => {
    if ((wider === 0 && taller === 0) || !gliding()) return
    const drawn = insetsOf(getComputedStyle(layer).clipPath)
    if (!drawn) return
    // A pursuit drawn over the variables would hide what this writes.
    stopPursuit()
    jump(() => {
      layer.style.setProperty('--highlight-top', `${drawn[0]}px`)
      layer.style.setProperty('--highlight-right', `${drawn[1] + wider}px`)
      layer.style.setProperty('--highlight-bottom', `${drawn[2] + taller}px`)
      layer.style.setProperty('--highlight-left', `${drawn[3]}px`)
    })
  }

  // Moves it at once, while a fade it is in keeps running.
  const jump = (write: () => void) =>
    withoutTransition(layer, write, {
      properties: ['clip-path', 'background-color'],
    })

  // Its item moved or changed size under it, not to a new item: on its way
  // there (a glide not yet done, or the item sliding to a new place), it turns
  // toward where the item is now, from where it is; at rest, it goes with the
  // item at once, since a transition restarted every frame (a branch above
  // closing) would hold it where it was until the move ends.
  const refit = (moving = false) => {
    const on = item ?? (state === 'fading' ? fadingOver : null)
    if (!on || state === 'hidden') return
    if (!on.isConnected) {
      if (item) send('none', null)
      return
    }
    // Fading over an item that moves, it goes on toward it if it was on its
    // way there, else with it at once: a transition started every frame
    // would hold it where it was.
    if (on !== item && !sliding(on, layer.parentElement)) {
      const next = measure(boxOf(on, layer.parentElement), on)
      if (placed && sameBox(placed, next)) return
      if (!(gliding() && pursue(on, 0, 0)))
        jump(() => place(boxOf(on, layer.parentElement), on))
      return
    }
    // Its item slides to a new place (a pinned row gliding up its list): it
    // goes with it, on the slide's own timing, so the two never part.
    const [slide] = slidesOf(on, layer.parentElement)
    if (on === item && slide && ride(on, slide)) return
    if (moving || sliding(on, layer.parentElement) || gliding()) {
      // A glide already following its moving item goes on following it.
      if (pursuit && on === item && !sliding(on, layer.parentElement)) pursue(on, 0, 0)
      else place(boxOf(on, layer.parentElement), on)
      return
    }
    const next = measure(boxOf(on, layer.parentElement), on)
    if (placed && sameBox(placed, next)) return
    jump(() => place(boxOf(on, layer.parentElement), on))
  }

  const sizes = new ResizeObserver(() => {
    const on = item ?? (state === 'fading' ? fadingOver : null)
    const [wider, taller] = resized()
    // Its item moved with the group while it glides there: the glide goes on.
    // Only when something moved: an item just observed reports its size at
    // once, and a pursuit started then would stand in for the glide.
    if (
      on?.isConnected &&
      state !== 'hidden' &&
      gliding() &&
      !sliding(on, layer.parentElement) &&
      (wider !== 0 ||
        taller !== 0 ||
        !placed ||
        !sameBox(placed, measure(boxOf(on, layer.parentElement), on))) &&
      pursue(on, wider, taller)
    ) {
      return
    }
    const moving = gliding() || (on !== null && sliding(on, layer.parentElement))
    rebase(wider, taller)
    refit(moving)
  })
  sizes.observe(layer)
  // The shape can change the item's corners without changing its size: the
  // highlight takes the new corners at once.
  const reshape = () => {
    if (!item || state === 'hidden' || !item.isConnected) return
    // A glide on its way keeps going; it takes the new corners where it lands.
    if (sliding(item, layer.parentElement) || gliding()) return
    const shown = item
    withoutTransition(layer, () => place(boxOf(shown, layer.parentElement), shown))
  }
  const shaped = new MutationObserver(reshape)
  shaped.observe(document.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ['data-shape'],
  })
  // The radius is a variable on the root's own style; watching style below
  // it would see the highlight's own writes.
  const rounded = new MutationObserver(reshape)
  rounded.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  })
  layer.addEventListener('transitionend', faded)

  return {
    state: () => state,
    item: () => item,
    move: (next, from) => send(next ? 'item' : 'none', next, from),
    jump: (next) =>
      withoutTransition(layer, () => {
        if (state !== 'shown') enter('hidden')
        send('item', next)
      }),
    // Asked from outside when the items around may have changed, so it rewatches them.
    refit: () => {
      watchAround()
      refit()
    },
    reset: (instant) => {
      stopPursuit()
      follow(null)
      const faded = fadingOver
      fadingOver = null
      release([faded])
      // Still on screen, it turns back from where it is. Out of sight, it hides
      // at once, so the next item it is sent to appears the way it did the
      // first time, in place of turning a fade round at full.
      if (!instant) {
        enter('hidden')
        return
      }
      withoutTransition(layer, () => enter('hidden'))
    },
    stop: () => {
      stopPursuit()
      follow(null)
      sizes.disconnect()
      shaped.disconnect()
      rounded.disconnect()
      layer.removeEventListener('transitionend', faded)
    },
  }
}

/** Whether a mutation added or removed an element, not just text. */
function elementsCameOrWent(record: MutationRecord) {
  return [...record.addedNodes, ...record.removedNodes].some(
    (node) => node instanceof Element,
  )
}

/**
 * Whether the person's last move was a key rather than the pointer. A
 * highlight sent by a key jumps there: arrowing through a list many times a
 * day answers as fast as the key, while the pointer's glide shows where the
 * pointer went (Greg, 2026-11-28, from Emil Kowalski's "never animate
 * keyboard-triggered actions").
 */
let keyedLast = false
let watchingInput = false
function pressedKeyLast() {
  watchInput()
  return keyedLast
}

/** Starts telling keys from the pointer, once a page has a highlight, so the key that opens a menu counts. */
function watchInput() {
  if (watchingInput) return
  watchingInput = true
  const keyed = () => {
    keyedLast = true
  }
  const pointed = () => {
    keyedLast = false
  }
  document.addEventListener('keydown', keyed, true)
  document.addEventListener('pointerdown', pointed, true)
  document.addEventListener('pointermove', pointed, true)
  // Before an area's own `pointerover`, which moves its highlight.
  document.addEventListener('pointerover', pointed, true)
}

/**
 * What the pointer or focus is on, for `followPointer`: an item the
 * highlight lands on, something it doesn't (`none`: it leaves, as over a
 * disabled tab), or the space between items (`gap`: it stays where it is).
 */
export type HighlightTarget = HTMLElement | 'none' | 'gap'

/**
 * The item matching `selector` that `node` is in, inside `area`; a disabled
 * one is `none`. With `rows`, a row of the group that isn't an item, such as
 * an Item that doesn't act, is `none` too, and so is a disabled item that
 * lets the pointer through to its row.
 */
export function itemMatching(
  area: HTMLElement,
  selector: string,
  { rows }: { rows?: string } = {},
) {
  return (node: EventTarget | null): HighlightTarget => {
    const element = node instanceof Element ? node : null
    const item = element?.closest<HTMLElement>(selector)
    if (!item || !area.contains(item)) {
      const row = rows ? element?.closest(rows) : null
      return row && area.contains(row) ? 'none' : 'gap'
    }
    return item.matches(
      '[data-disabled], [data-readonly], :disabled, [aria-disabled="true"]',
    )
      ? 'none'
      : item
  }
}

/**
 * Follows the pointer over the items of `area`, and with `focus`, the item
 * with visible focus; whichever moved last wins. Off them, it goes to the
 * `current` item (an open trigger), or fades. It stays where it is across a
 * gap. Touch moves nothing: there is no hover to show.
 */
export function followPointer(
  area: HTMLElement,
  layer: HTMLElement,
  {
    itemOf,
    current,
    focus = false,
  }: {
    itemOf: (node: EventTarget | null) => HighlightTarget
    current?: string
    focus?: boolean
  },
) {
  watchInput()
  const highlight = createHighlight(layer)
  let hovered: HTMLElement | null = null
  let focused: HTMLElement | null = null
  let last: 'pointer' | 'focus' = 'pointer'
  let frame = 0
  let shown: HTMLElement | null = null
  // The item whose popup just closed with focus still inside it: the popup
  // hands focus back once it has gone, so the highlight waits on the item
  // instead of fading and coming back.
  let held: HTMLElement | null = null

  const target = () =>
    (last === 'focus' ? (focused ?? hovered) : (hovered ?? focused)) ??
    (current ? area.querySelector<HTMLElement>(current) : null) ??
    held

  const move = (item: HTMLElement | null) => {
    shown = item
    if (item && pressedKeyLast()) highlight.jump(item)
    else highlight.move(item)
  }

  const sync = () => {
    cancelAnimationFrame(frame)
    const item = target()
    if (item || !current) {
      move(item)
      return
    }
    // A bar clears one trigger before it opens the next: wait a frame.
    frame = requestAnimationFrame(() => {
      // Only while focus is in the popup that is still closing.
      if (!target() && shown && document.activeElement?.closest('[data-ending-style]')) {
        held = shown
      }
      move(target())
    })
  }

  // Focus has gone somewhere, back to an item or not, or the pointer went down:
  // the item no longer waits.
  const release = () => {
    if (!held) return
    held = null
    // After the area's own focus handler, which may take the item.
    queueMicrotask(sync)
  }

  const over = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    const under = itemOf(event.target)
    if (under === 'gap') return
    const next = under === 'none' ? null : under
    if (next === hovered && last === 'pointer') return
    hovered = next
    last = 'pointer'
    sync()
  }
  const leave = () => {
    hovered = null
    sync()
  }
  const focusIn = (event: FocusEvent) => {
    const under = itemOf(event.target)
    // What took focus may sit inside the item, as a row's checkbox does.
    if (
      under instanceof HTMLElement &&
      event.target instanceof Element &&
      event.target.matches(':focus-visible')
    ) {
      focused = under
      last = 'focus'
      sync()
    }
  }
  const focusOut = (event: FocusEvent) => {
    if (!focused || itemOf(event.target) !== focused) return
    focused = null
    // Focus moving to another item settles there on its own `focusin`.
    if (!(itemOf(event.relatedTarget) instanceof HTMLElement)) sync()
  }

  sync()
  document.addEventListener('focusin', release, true)
  document.addEventListener('pointerdown', release, true)
  area.addEventListener('pointerover', over)
  area.addEventListener('pointerleave', leave)
  if (focus) {
    area.addEventListener('focusin', focusIn)
    area.addEventListener('focusout', focusOut)
  }
  // Items came or went, as rows do in a table that sorts or grows: the
  // highlight goes with its item to the item's new place, once every other
  // observer has run, so an item set sliding there already is.
  const items = new MutationObserver((records) => {
    if (!records.some(elementsCameOrWent)) return
    queueMicrotask(() => {
      if (hovered && !hovered.isConnected) hovered = null
      if (focused && !focused.isConnected) focused = null
      if (shown && shown.isConnected && shown === target()) highlight.refit()
      else sync()
    })
  })
  items.observe(area, { subtree: true, childList: true })
  // A pick changes a row's corners, as picked rows next to each other join
  // into one block: the highlight takes the shape its row has now.
  const picked = new MutationObserver(() => queueMicrotask(() => highlight.refit()))
  picked.observe(area, {
    attributes: true,
    subtree: true,
    attributeFilter: ['data-selected'],
  })
  const opened = new MutationObserver(sync)
  if (current) {
    opened.observe(area, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-open'],
    })
  }
  return () => {
    cancelAnimationFrame(frame)
    items.disconnect()
    picked.disconnect()
    opened.disconnect()
    document.removeEventListener('focusin', release, true)
    document.removeEventListener('pointerdown', release, true)
    area.removeEventListener('pointerover', over)
    area.removeEventListener('pointerleave', leave)
    area.removeEventListener('focusin', focusIn)
    area.removeEventListener('focusout', focusOut)
    highlight.stop()
  }
}

/**
 * Keeps the highlight on the item that holds focus, as a date input's
 * segments do, whether focus came from a key or a press. It glides as a
 * press moves focus from item to item, jumps as a key does, and fades once
 * focus leaves them.
 */
export function followFocus(
  area: HTMLElement,
  layer: HTMLElement,
  itemOf: (node: EventTarget | null) => HTMLElement | null,
) {
  watchInput()
  const highlight = createHighlight(layer)
  const focusIn = (event: FocusEvent) => {
    const item = itemOf(event.target)
    if (item && pressedKeyLast()) highlight.jump(item)
    else if (item) highlight.move(item)
  }
  const focusOut = (event: FocusEvent) => {
    // Focus moving to another item settles there on its own `focusin`.
    if (!itemOf(event.relatedTarget)) highlight.move(null)
  }
  const item = itemOf(document.activeElement)
  if (item) highlight.move(item)
  area.addEventListener('focusin', focusIn)
  area.addEventListener('focusout', focusOut)
  return () => {
    area.removeEventListener('focusin', focusIn)
    area.removeEventListener('focusout', focusOut)
    highlight.stop()
  }
}

/**
 * Keeps the highlight on the picked item of a group that holds one choice,
 * as a segmented control's thumb: there when the page paints, sliding as
 * the pick changes and following its item at once when sizes change. It fades when
 * nothing is picked. `attributes` are the ones that change when the pick does, such as `data-checked`.
 * `outset` draws it past the item, as the edge under a pill's key.
 */
export function followPick(
  area: HTMLElement,
  layer: HTMLElement,
  {
    picked,
    attributes,
    outset,
  }: { picked: () => HTMLElement | null; attributes: string[]; outset?: Outset },
) {
  const highlight = createHighlight(layer, { outset })
  // A pick made before the first frame, such as a saved value restored as the
  // page hydrates, is where the item starts: nothing moves on first paint.
  let settled = false
  const frame = requestAnimationFrame(() => {
    settled = true
  })

  const sync = () => {
    const item = picked()
    if (item === highlight.item()) return
    if (settled || !item) highlight.move(item)
    else highlight.jump(item)
  }

  const first = picked()
  if (first) highlight.jump(first)
  // Items that come or go change the boxes around the picked one.
  // Once every observer of the same change has run: a list that glides its
  // rows (the `flow` lib) has started their slides by then, and the
  // highlight goes with the picked one.
  let stopped = false
  const changed = new MutationObserver(() =>
    queueMicrotask(() => {
      if (stopped) return
      highlight.refit()
      sync()
    }),
  )
  // An item can also arrive already picked, as options that load late do.
  changed.observe(area, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: attributes,
  })
  return () => {
    stopped = true
    cancelAnimationFrame(frame)
    changed.disconnect()
    highlight.stop()
  }
}
