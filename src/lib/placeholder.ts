export const placeholderFillClassName =
  'bg-foreground/8 dark:bg-foreground/12 forced-colors:bg-[GrayText]!'

/** The same tint as the text colour, for marks an SVG draws in `currentColor`, such as a chart's shapes. */
export const placeholderInkClassName =
  'text-foreground/8 dark:text-foreground/12 forced-colors:text-[GrayText]!'

/**
 * A still frame, half the fill's tint, for a picture not asked for yet or one
 * that won't come, such as a failed one. Outlined in GrayText in forced
 * colours, where a tint this faint is gone.
 */
export const placeholderFrameClassName =
  'bg-foreground/4 dark:bg-foreground/6 forced-colors:outline forced-colors:-outline-offset-1 forced-colors:outline-[GrayText]'

/** The slow breath. */
export const placeholderBreatheClassName =
  'animate-[pulse_calc(var(--motion-layout-duration)*6)_ease-in-out_infinite]'
