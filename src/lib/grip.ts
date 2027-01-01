import { cva } from 'class-variance-authority'

/**
 * The bar a handle shows to say it can be dragged: the Drawer's, on top of
 * its sheet, the Resizable's, on the line between panels, and the Range
 * brush's, on the ends of its window. It darkens while the pointer is over
 * the handle, marked `group/grip`. A handle sets its length and thickness,
 * since it runs across or along. `data` is the grip over a drawing, which
 * nothing under it shows through.
 */
export const gripVariants = cva(
  'block shrink-0 rounded-full transition-[background-color,scale] duration-(--motion-press-duration) ease-[var(--motion-press-fade-easing),var(--motion-press-easing)] motion-reduce:transition-[background-color] motion-reduce:ease-(--motion-press-fade-easing) forced-colors:bg-[CanvasText]!',
  {
    variants: {
      variant: {
        default: 'bg-muted-foreground/30 group-hover/grip:bg-muted-foreground/50',
        data: 'bg-muted-foreground ring-card group-hover/grip:bg-foreground group-focus-visible/grip:bg-foreground group-data-dragging/grip:bg-foreground group-focus-visible/grip:ring-ring/50 ring-2 group-focus-visible/grip:ring-3',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)
