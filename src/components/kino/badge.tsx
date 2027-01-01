'use client'

import { Swap, SwapText, flattenChildren } from '@/lib/swap'
import { mergeProps, type PartProps, renderElement } from '@ui-sdk/react/primitive'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

/*
 * A status, a count or a tag. It has the type and corner of the Tag input's
 * chips, a little shorter since nothing in it is pressed. A label that changes
 * crossfades as the Button's does, and a count that changes rolls to its new
 * value when it is an AnimatedNumber.
 */

/** The text around it, no stronger than a soft grey and never see-through: text that is muted already, or light on a filled button, keeps its own colour. */
const quietInkClassName =
  'text-[oklch(from_currentColor_max(l,0.43)_c_h/1)] dark:text-[oklch(from_currentColor_min(l,0.77)_c_h/1)] forced-colors:text-current'

const badgeVariants = cva(
  // As tall as a line of small body text at every density, so a row with a badge is as tall
  // as one without; only its sides follow the density. A change of variant, such as a status
  // that moves on, crossfades on `press`, as the chips do. Its side padding is `--badge-padding`,
  // so a badge that takes a plain label's place can reach out by it and keep its words where they were.
  "[--badge-padding:calc(var(--control-padding)*0.6)] inline-flex h-5 max-w-full min-w-5 shrink-0 items-center justify-center gap-1 overflow-hidden rounded-(--control-radius-xs) border px-(--badge-padding) text-xs leading-none font-medium whitespace-nowrap tabular-nums transition-[color,background-color,border-color,box-shadow] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-hidden [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      // Each variant names its own border colour, as the Button's do, so the
      // classes also work on a link. A link darkens on hover as a Button does.
      variant: {
        default:
          'border-transparent bg-primary text-primary-foreground [a]:hover:bg-primary/80',
        // These three take a tint of the text they sit in, as the Kbd does, so a count reads the
        // same on a page, in a muted tab list and in a picked tab's key.
        secondary: cn(
          quietInkClassName,
          'border-transparent bg-current/10 [a]:hover:bg-current/16',
        ),
        outline: 'border-current/20 [a]:hover:bg-current/8',
        // The number or word alone, in the room a filled badge takes, so the two line up in a column.
        plain: cn(
          quietInkClassName,
          'border-transparent font-normal [a]:hover:bg-current/8',
        ),
        // The Button's destructive tint, with enough of the foreground in the text for 4.5:1, on a picked table row too.
        destructive:
          'border-transparent bg-destructive/10 [--badge-ink:20%] dark:[--badge-ink:35%] text-[color-mix(in_oklab,var(--destructive),var(--foreground)_var(--badge-ink))] focus-visible:ring-destructive/20 dark:bg-destructive/16 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20 dark:[a]:hover:bg-destructive/30',
        // The same tint in green and amber, with their foreground colour for 4.5:1.
        success:
          'border-transparent bg-success/10 text-success-foreground focus-visible:ring-success/20 dark:bg-success/16 dark:focus-visible:ring-success/40 [a]:hover:bg-success/20 dark:[a]:hover:bg-success/30',
        warning:
          'border-transparent bg-warning/10 text-[color-mix(in_oklab,var(--warning-foreground),var(--foreground)_10%)] focus-visible:ring-warning/20 dark:bg-warning/16 dark:focus-visible:ring-warning/40 [a]:hover:bg-warning/20 dark:[a]:hover:bg-warning/30',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant,
  render,
  children,
  ...props
}: Omit<PartProps<'span'>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
} & VariantProps<typeof badgeVariants>) {
  return renderElement(
    'span',
    mergeProps(
      {
        'data-slot': 'badge',
        'data-variant': variant ?? 'default',
        className: cn(badgeVariants({ variant }), className),
        children: <Label>{children}</Label>,
      },
      props,
    ),
    render,
  )
}

/**
 * A label of words or a number crossfades to the next one, and the badge
 * glides to its width. An icon with words, such as a status, crossfades
 * whole, as the Button's label does. An AnimatedNumber stays, and rolls.
 */
function Label({ children }: { children: ReactNode }) {
  const parts = flattenChildren(children)
  if (parts.length === 0) return children
  if (parts.every((part) => typeof part === 'string' || typeof part === 'number'))
    return <SwapText text={parts.join('')} />
  return <Swap className='[--swap-gap:--spacing(1)]'>{parts}</Swap>
}

export { Badge, badgeVariants }
