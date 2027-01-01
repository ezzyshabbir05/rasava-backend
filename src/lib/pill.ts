import { followPick, type Outset } from '@/lib/highlight'

/*
 * The look a row of choices shares, so the Tabs and the Segmented control
 * read as one family: a muted track, labels that darken on hover, a backdrop
 * that glides under the pointer, and a raised key that slides to the pick.
 * The key is a surface, never the primary colour, which stays for an action
 * and for a value, such as a Calendar's day.
 */

/**
 * The key's colours, as variables the track sets, so an item drawn before
 * the key is placed, or a group's own key, takes the same: its face, light
 * in light mode and a lighter grey than the track in dark, and its edge.
 */
const hoveredEdge =
  '[@media(hover:hover)]:has-[:is([data-selected],[data-checked],[aria-current=page]):hover]:[--pill-edge:color-mix(in_oklab,var(--foreground)_18%,transparent)]'

const pillKeyColors = `[--pill-key:var(--background)] dark:[--pill-key:color-mix(in_oklab,var(--foreground)_16%,var(--muted))] [--pill-edge:color-mix(in_oklab,var(--foreground)_10%,transparent)] dark:[--pill-edge:color-mix(in_oklab,var(--foreground)_14%,transparent)] ${hoveredEdge}`

/**
 * The key's colours for a row with no track, such as the Pagination's: an
 * outline Button's surface, its face opaque since it holds a copy of the
 * labels, and its edge the Button's border. Set them on the row.
 */
export const pillUntrackedKeyColors = `[--pill-key:var(--background)] dark:[--pill-key:color-mix(in_oklab,var(--input)_30%,var(--background))] [--pill-edge:color-mix(in_oklab,var(--foreground)_12%,transparent)] dark:[--pill-edge:var(--input)] ${hoveredEdge}`

/**
 * The track. Its 3px inset is shadcn's own: the pill covers it, so a spring
 * that overshoots at the first or last item still has room. Give it a
 * layout, with `pillRowClassName` inside.
 */
export const pillTrackClassName = `bg-muted overflow-hidden rounded-(--list-radius) ${pillKeyColors}`

/** The row of items, and the pill's copy of it, so every label sits exactly on its twin. */
export const pillRowClassName = 'gap-0.5 p-[3px]'

/**
 * An item: the control height less the track's inset on both sides, so the
 * track is as tall as a button. A track of another size, as a Toggle group's,
 * sets `--pill-height` to that size's control height. It clips what rolls in it up and down, such as
 * a tab's icon, as a Button does, so nothing it rolls adds to the row's
 * height, which a scroller would scroll and ui-sdk measures its indicator by. Its corner is the pill's, inside the
 * track's by about the inset, so its focus ring, the backdrop (which takes
 * the item's corners) and the pill share one shape.
 */
export const pillItemLayout =
  "inline-flex overflow-y-clip h-[calc(var(--pill-height,var(--control-height))_-_6px)] items-center justify-center gap-1.5 rounded-[max(0px,calc(var(--list-radius)-2px))] px-[calc(var(--control-padding)_+_2px)] text-sm font-medium whitespace-nowrap select-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

/**
 * An item's label colours and focus ring. A disabled item fades its label,
 * not itself, so its focus ring keeps its strength. Read-only items don't
 * answer hover. Forced colours drop the fade, so a disabled item there takes
 * the system's GrayText.
 */
export const pillItemClassName =
  'text-foreground/60 focus-visible:ring-ring/50 transition-[color,box-shadow] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) not-data-disabled:not-data-readonly:hover:text-foreground focus-visible:ring-3 focus-visible:outline-hidden not-data-disabled:focus-visible:text-foreground data-disabled:text-foreground/30 forced-colors:data-disabled:text-[GrayText]'

/** The backdrop under the pointer: give it `highlightClassName`. */
export const pillBackdropClassName = 'bg-hover -z-10'

/**
 * The key: a raised light surface, and the labels it holds. It is opaque,
 * since it holds a copy of the labels over the real ones: in dark mode a
 * lighter grey than the track. Its colour reaches past its box, so a spring
 * that overshoots the first or last item keeps its round corners up to the
 * track's edge. Forced colours drop backgrounds and shadows, so there it
 * takes the system's highlight, muted text on it included.
 */
export const pillClassName =
  'bg-(--pill-key) text-foreground shadow-[0_0_0_0.5rem_var(--pill-key)] forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:[&_.text-muted-foreground]:text-[HighlightText] forced-colors:forced-color-adjust-none'

/**
 * The key's edge: a layer under it, drawn past it by `pillEdgeOutset`, so it
 * shows as a hairline round the key and a pixel of fall below it, as a
 * small shadow would. A window that clips cuts a ring or a shadow, and a
 * filter would repaint every frame of the glide, so the edge is a layer of
 * its own on the same window. It darkens while the pointer is over the pick.
 */
export const pillEdgeClassName =
  'bg-(--pill-edge) shadow-[0_0_0_0.5rem_var(--pill-edge)] forced-colors:hidden'

/** How far the key's edge reaches past it, in px: a hairline, and a pixel more below. */
const pillEdgeOutset: Outset = [1, 1, 2, 1]

/**
 * Keeps a key and its edge on the picked item, as `followPick` does a
 * highlight: the key on the item, the edge `pillEdgeOutset` past it. For a
 * key drawn on `pickClassName` layers, as the Pagination's.
 */
export function followKey(
  area: HTMLElement,
  { key, edge }: { key: HTMLElement; edge: HTMLElement },
  options: { picked: () => HTMLElement | null; attributes: string[] },
) {
  const stopKey = followPick(area, key, options)
  const stopEdge = followPick(area, edge, { ...options, outset: pillEdgeOutset })
  return () => {
    stopKey()
    stopEdge()
  }
}

/*
 * A key whose window CSS places, as ui-sdk's Tabs and Segmented control
 * place their indicator: the indicator names its box as `--pill-window-top`,
 * `-left`, `-width` and `-height` (`[--pill-window-left:var(--active-tab-left,0px)]`),
 * and holds the edge and the key, each on these classes, with
 * `pillEdgeClassName` and `pillClassName`. Each window moves on `morph`;
 * give the indicator `group/pill-key`, and it moves at once while the
 * indicator says `data-activation-direction="none"`. The edge stays unseen
 * until the indicator is placed (`data-visible`), and reaches past the key
 * by the same lengths as `pillEdgeOutset`.
 */
const pillWindowMove =
  'absolute inset-0 transition-[clip-path] duration-(--motion-morph-duration) ease-(--motion-morph-easing) group-data-[activation-direction=none]/pill-key:transition-none motion-reduce:transition-none'

/** The key's window, on the item. */
export const pillKeyWindowClassName = `${pillWindowMove} [clip-path:inset(var(--pill-window-top,0px)_calc(100%_-_var(--pill-window-left,0px)_-_var(--pill-window-width,0px))_calc(100%_-_var(--pill-window-top,0px)_-_var(--pill-window-height,100%))_var(--pill-window-left,0px)_round_max(0px,calc(var(--list-radius)-2px)))]`

/** The edge's window: a pixel past the item, and two below it. */
export const pillEdgeWindowClassName = `${pillWindowMove} [clip-path:inset(calc(var(--pill-window-top,0px)_-_1px)_calc(100%_-_var(--pill-window-left,0px)_-_var(--pill-window-width,0px)_-_1px)_calc(100%_-_var(--pill-window-top,0px)_-_var(--pill-window-height,100%)_-_2px)_calc(var(--pill-window-left,0px)_-_1px)_round_calc(max(0px,calc(var(--list-radius)-2px))_+_1px))] group-not-data-visible/pill-key:invisible`

/**
 * A pick that is a value, such as a Calendar's day, month or year: filled
 * in the primary colour, as a Checkbox's tick is. Its colour reaches past
 * its box as the key's does.
 */
export const pillFilledClassName =
  'bg-primary text-primary-foreground shadow-[0_0_0_0.5rem_var(--primary)] forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none'

/**
 * A band's look, shared by every band across a run of picks (a Calendar's
 * week, a Time column's hours): the primary colour at 12%, 8% while the
 * range is still being picked, faded out when it covers nothing (`data-empty`).
 * It is as large as what it lies on and clipped to the run, so it grows and
 * shrinks on `layout` as an end moves; give it the clip.
 */
export const bandSurfaceClassName =
  'pointer-events-none absolute -z-10 rounded-(--control-radius) bg-primary/12 transition-none duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-empty:opacity-0 data-empty:duration-(--motion-exit-duration) data-preview:bg-primary/8'
