import { numberFormatter } from '@/lib/number-format'
import type { CSSProperties } from 'react'

/**
 * The thin track that Slider, Progress and Meter share, and the parts around
 * it, so a value reads the same way in all three: the column, the row of
 * label and value above the track, the track and its fill. Each adds how its
 * fill moves: the Slider clips it between its thumbs, Progress and Meter
 * slide it in from the start.
 */

/** Where `value` sits between `min` and `max`, from 0 to 100; 0 when it is unknown. */
export function valuePercent(value: number | null, min: number, max: number) {
  if (value === null || !Number.isFinite(value) || max <= min) return 0
  return Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))
}

/** The column the header and track sit in. */
export const trackRootClassName = 'flex w-full min-w-0 flex-col gap-2'

/**
 * What moves along a track or across an area moves left to right, in a
 * `transform` that holds no direction, inside a layer that this mirrors for
 * right to left by `--dir`, 1 or -1 by the nearest `dir`, which the `theme`
 * item sets (`registry/direction-css.ts`). The mirror is never transitioned,
 * so a change of direction lands at once while a change of value still
 * glides: with the direction in the move, a flip glided the thumbs in from
 * off the track. A layer as wide as the track mirrors about its own centre;
 * words, a photo or an icon that points one way inside it take the mirror
 * again, about their own centre, so they read the right way round.
 */
export const mirrorClassName = '[scale:var(--dir)_1]'

/**
 * A part narrower than its track, such as a thumb: pinned to the track's
 * left edge and mirrored about the track's centre (its control is the size
 * container), so it moves from the left edge in `cqw`. See `mirrorClassName`.
 */
export const alongTrackClassName = 'left-0 origin-[50cqw_50%] [scale:var(--dir)_1]'

/** The row above the track: the label, then the value at its end. */
export const trackHeaderClassName = 'flex min-w-0 items-baseline gap-3 text-sm'

/** The label: a long one wraps, so the whole of it shows. */
export const trackLabelClassName = 'min-w-0 flex-1 font-medium wrap-break-word'

/** The track's box without its colour, for a track that draws its colour on a layer inside, as the Slider does to cut gaps in it. */
export const trackBoxClassName =
  'relative h-1.5 w-full rounded-full forced-colors:outline'

/**
 * In forced colours the muted background goes, so an outline keeps the
 * track's length visible. An outline takes no room, so the fill keeps its place.
 */
export const trackClassName = `bg-muted ${trackBoxClassName}`

/**
 * A thumb's dot, inside a thumb marked `group/thumb`: the Slider's, and the
 * Color picker's. Held or dragged (`data-dragging`), it shrinks by three
 * times the feel's press scale, as a Checkbox does; hovered, or focused
 * itself or inside, it takes a ring. Each gives it its own look.
 */
export const thumbDotClassName =
  'block rounded-full border-2 transition-[box-shadow,scale] duration-(--motion-press-duration) ease-[var(--motion-press-fade-easing),var(--motion-press-easing)] group-active/thumb:duration-[calc(var(--motion-press-duration)*0.4)] motion-safe:group-active/thumb:scale-[calc(1_-_(1_-_var(--motion-press-scale))_*_3)] motion-safe:group-data-dragging/thumb:scale-[calc(1_-_(1_-_var(--motion-press-scale))_*_3)] group-hover/thumb:ring-ring/30 group-hover/thumb:ring-4 group-has-focus-visible/thumb:ring-ring/50 group-has-focus-visible/thumb:ring-4 forced-colors:group-has-focus-visible/thumb:outline-2 forced-colors:group-has-focus-visible/thumb:outline-[Highlight] group-focus-visible/thumb:ring-ring/50 group-focus-visible/thumb:ring-4 forced-colors:group-focus-visible/thumb:outline-2 forced-colors:group-focus-visible/thumb:outline-[Highlight]'

/**
 * Clips an element to the span from `--span-start` to `--span-end`, percents
 * of its width from its start edge, mirrored as `mirrorClassName` says, with corners of
 * `--span-round` and, at either end, a gap of `--span-gap-start` or
 * `--span-gap-end`: the Slider's fill between its thumbs, the Allocation's
 * shares, the Image cropper's zoom and the Image compare's before photo. A
 * clip moves on the compositor, where a width would lay the page out again;
 * each adds its own transition.
 */
export const spanClipClassName =
  '[scale:var(--dir)_1] [clip-path:inset(0_calc(100%-var(--span-end)*1%+var(--span-gap-end,0px))_0_calc(var(--span-start,0)*1%+var(--span-gap-start,0px))_round_var(--span-round,0px))]'

/**
 * How what sits on a track moves to a new value, inside an element marked
 * `group/track`: it glides on `layout` after a press, a key or a pick, and
 * follows at once while that element has `data-following`, as during a drag.
 * A span moves its clip; a thumb moves its `transform`, and jumps too while
 * its control, marked `group/control`, resizes (`markResizing`), since it
 * sits in `cqw`.
 */
export const spanGlideClassName =
  'transition-[clip-path] duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-following/track:duration-0 motion-reduce:transition-none'

/** See `spanGlideClassName`. */
export const thumbGlideClassName =
  'transition-[transform] duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-following/track:duration-0 group-data-resizing/control:transition-none motion-reduce:transition-none'

/** In forced colours the fill takes the system highlight whatever colour a state gives it, since backgrounds go. */
export const trackFillClassName =
  'bg-primary absolute inset-y-0 rounded-full forced-colors:bg-[Highlight]!'

/**
 * A fill as wide as the track that slides in from the start, so it draws on
 * the compositor and its end stays round. Its track clips it. It lays out left
 * to right, since it is mirrored, so a border on its end edge stays at its end.
 */
export const slidingFillClassName =
  'bg-primary absolute inset-y-0 w-full! [direction:ltr] rounded-full transition-[background-color,transform,visibility] duration-(--motion-draw-duration) ease-[var(--motion-draw-fade-easing),var(--motion-draw-easing),var(--motion-draw-easing)] motion-reduce:transition-[background-color] motion-reduce:ease-(--motion-draw-fade-easing) forced-colors:bg-[Highlight]!'

/**
 * Places a sliding fill at `percent`. ui-sdk sizes its indicator with an
 * inline `width`, which motion.md won't let us animate, so the fill's class
 * keeps it as wide as the track and this moves it into place.
 */
export function slidingFillStyle(percent: number): CSSProperties {
  return {
    insetInlineStart: 0,
    transform: `translateX(${percent - 100}%)`,
    // See `mirrorClassName`.
    scale: 'var(--dir) 1',
    // Hidden once it has slid out: its rounded edge, clipped by the track's own, leaves a sliver at the start.
    visibility: percent <= 0 ? 'hidden' : 'visible',
  }
}

/** A notch cut through a track and its fill at a mark, such as where a meter starts to warn. */
export const trackMarkClassName =
  'bg-background absolute inset-y-0 w-0.5 [translate:calc(var(--dir)*-50%)_0]'

/**
 * A piece of the fill that slides across a track while how far along it is
 * isn't known, inside an element marked `group/progress`: it shows while that
 * has `data-indeterminate`, then pauses where it is and fades as the real
 * fill draws in.
 */
export const slidingPieceClassName = `${trackFillClassName} start-0 w-2/5 animate-[kino-progress-slide_calc(var(--motion-layout-duration)*4)_ease-in-out_infinite] opacity-0 transition-opacity duration-(--motion-exit-duration) ease-(--motion-exit-easing) [animation-play-state:paused] group-data-indeterminate/progress:opacity-100 group-data-indeterminate/progress:duration-(--motion-enter-duration) group-data-indeterminate/progress:[animation-play-state:running] motion-reduce:w-full motion-reduce:animate-none motion-reduce:group-data-indeterminate/progress:animate-pulse`

/**
 * A mark that glides along a track to its place, such as a target's notch or
 * a score's marker: a layer as wide as the track, placed with
 * `slidingFillStyle` so its end is at the value, with the mark at that end.
 * It moves on the `layout` role, since a mark changes place rather than draws.
 * It lays out left to right, since its layer is mirrored.
 */
export const slidingMarkClassName =
  'pointer-events-none absolute inset-0 flex justify-end [direction:ltr] transition-[transform] duration-(--motion-layout-duration) ease-(--motion-layout-easing) motion-reduce:transition-none'

/**
 * How a Meter or Progress writes its value, for its `format`: with `format`'s
 * options, or where it sits between `min` and `max` as a percentage without
 * them or with a percent style, as ui-sdk does, through `numberFormatter`.
 */
export function gaugeText(
  value: number,
  {
    min,
    max,
    locale,
    format,
  }: {
    min: number
    max: number
    locale?: Intl.LocalesArgument
    format?: Intl.NumberFormatOptions
  },
) {
  if (format && format.style !== 'percent')
    return numberFormatter(locale, format).format(value)
  return numberFormatter(locale, format ?? { style: 'percent' }).format(
    valuePercent(value, min, max) / 100,
  )
}
