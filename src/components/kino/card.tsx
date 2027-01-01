'use client'

import { panelDescriptionClassName, panelTitleClassName } from '@/lib/panel'
import { mergeProps, type PartProps, renderElement } from '@ui-sdk/react/primitive'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

/*
 * A surface on the page that groups related content. It has the edge of the
 * Checkbox and Radio cards and the Accordion's card, the corner of every
 * surface, and the Dialog's title and description. Its parts keep the sides'
 * padding, so a `CardSection` runs to the edges.
 *
 * A card that leads somewhere puts a `CardLink` in its title: the link's hit
 * area stretches over the whole card, the card's border darkens on hover as a
 * choice card's does, and it takes the controls' ring while the link has
 * focus. The link's name stays the title, never the whole card's text.
 */

const cardVariants = cva(
  [
    'group/card relative flex min-w-0 flex-col gap-(--surface-gap) py-(--surface-padding) text-sm',
    // A footer, and a section at either end, reach the card's edge.
    'has-[>[data-slot=card-footer]:last-child]:pb-0 has-[>[data-slot=card-section]:first-child]:pt-0 has-[>[data-slot=card-section]:last-child]:pb-0',
  ],
  {
    variants: {
      variant: {
        default:
          'bg-card text-card-foreground rounded-(--surface-radius) border shadow-xs',
        // No surface: the parts keep their padding, for a card inside a frame of its own, such as a tile in a row.
        plain: '',
        // No surface and no padding: the frame around it sets the room, for a page's own figure under its title.
        bare: 'py-0 *:px-0',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

function Card({
  className,
  variant,
  render,
  ...props
}: Omit<PartProps<'div'>, 'className'> & {
  className?: string
} & VariantProps<typeof cardVariants>) {
  return renderElement(
    'div',
    mergeProps(
      {
        'data-slot': 'card',
        className: cn(cardVariants({ variant }), className),
      },
      props,
    ),
    render,
  )
}

/**
 * The title, the description and an action. With a `CardAction`, the action
 * takes the end of the first row and leaves the title at least 5rem.
 */
function CardHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='card-header'
      className={cn(
        'grid auto-rows-min grid-cols-[minmax(0,1fr)] items-start gap-x-(--surface-gap) gap-y-1.5 px-(--surface-padding) has-data-[slot=card-action]:grid-cols-[minmax(min(5rem,50%),1fr)_minmax(0,auto)] [&>:not([data-slot=card-action])]:col-start-1 [.border-b]:pb-(--surface-padding)',
        className,
      )}
      {...props}
    />
  )
}

/** An `<h3>`, as a card usually sits under a section's `<h2>`; `render` gives it the page's level. */
function CardTitle({
  className,
  render,
  ...props
}: Omit<PartProps<'h3'>, 'className'> & { className?: string }) {
  return renderElement(
    'h3',
    mergeProps(
      {
        'data-slot': 'card-title',
        className: cn(
          panelTitleClassName,
          '[&:first-child:has(+[data-slot=card-action]:last-child)]:self-center',
          className,
        ),
      },
      props,
    ),
    render,
  )
}

function CardDescription({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='card-description'
      className={cn(panelDescriptionClassName, className)}
      {...props}
    />
  )
}

/**
 * Its controls sit above a `CardLink`'s stretched area and still take the
 * pointer; the rest of it, such as a status badge, still leads to the link.
 */
function CardAction({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='card-action'
      className={cn(
        'relative z-1 col-start-2 group-has-data-[slot=card-link]/card:pointer-events-none group-has-data-[slot=card-link]/card:[&_:is(a,button,input,select,textarea,[tabindex])]:pointer-events-auto row-span-2 row-start-1 flex max-w-full min-w-0 flex-wrap items-center justify-end-safe gap-1 self-start justify-self-end',
        // Beside a title alone, it centres on it.
        '[[data-slot=card-title]:first-child+&:last-child]:row-span-1 [[data-slot=card-title]:first-child+&:last-child]:self-center',
        className,
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='card-content'
      className={cn('min-w-0 px-(--surface-padding)', className)}
      {...props}
    />
  )
}

/**
 * What runs to the card's edges: a picture, a list of rows, a table. First or
 * last, it also takes the card's corner. Give a picture its shape with an
 * Aspect ratio inside it, or a class such as `aspect-video`; one inside fills it.
 */
function CardSection({
  className,
  render,
  ...props
}: Omit<PartProps<'div'>, 'className'> & { className?: string }) {
  return renderElement(
    'div',
    mergeProps(
      {
        'data-slot': 'card-section',
        className: cn(
          // It carries the card's colour, which a table's sticky header and column take. Rows meet a header's border, with no gap. `min-h-0` lets an `aspect-*` hold a taller picture to its ratio. Inside the border, its corner is the card's less the border's width.
          'relative min-h-0 min-w-0 overflow-clip bg-inherit [[data-slot=card-header].border-b+&]:-mt-(--surface-gap) first:rounded-t-[calc(var(--surface-radius)-1px)] last:rounded-b-[calc(var(--surface-radius)-1px)] [&>img,&>video]:size-full [&>img,&>video]:object-cover',
          className,
        ),
      },
      props,
    ),
    render,
  )
}

const cardFooterVariants = cva(
  'relative z-1 group-has-data-[slot=card-link]/card:pointer-events-none group-has-data-[slot=card-link]/card:[&_:is(a,button,input,select,textarea,[tabindex])]:pointer-events-auto flex [[data-slot=card-section]+&]:-mt-(--surface-gap) min-w-0 items-center gap-2 border-t border-line p-(--surface-padding) [&:not(:has(>:not(button,a)))]:flex-wrap last:rounded-b-[calc(var(--surface-radius)-1px)]',
  {
    variants: {
      variant: {
        tinted: 'bg-muted/50',
        // The card's own colour, for a table's pager, which reads on from its rows.
        plain: '',
      },
    },
    defaultVariants: { variant: 'tinted' },
  },
)

/**
 * Under a border, tinted as the Dialog's footer is unless it is `plain`. Last in the card, it
 * reaches the bottom edge, and it meets a section above it. In a linked card,
 * its controls sit above the link's stretched area, as a `CardAction`'s do.
 */
function CardFooter({
  className,
  variant,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof cardFooterVariants>) {
  return (
    <div
      data-slot='card-footer'
      className={cn(cardFooterVariants({ variant }), className)}
      {...props}
    />
  )
}

/**
 * The link a card leads to, around its title's text. Its hit area covers the
 * whole card; a `CardAction` and a `CardFooter` sit above it.
 */
function CardLink({
  className,
  render,
  ...props
}: Omit<PartProps<'a'>, 'className'> & { className?: string }) {
  return renderElement(
    'a',
    mergeProps(
      {
        'data-slot': 'card-link',
        className: cn(
          // Its hit area lies over the card's border box, and draws the card's hover
          // border and focus ring on it, on `press` as the choice cards do.
          'after:absolute after:-inset-px after:z-1 after:rounded-(--surface-radius) after:border after:border-transparent after:transition-[border-color,box-shadow] after:duration-(--motion-press-duration) after:ease-(--motion-press-fade-easing) hover:after:border-muted-foreground/50 focus-visible:outline-hidden focus-visible:after:outline-hidden focus-visible:after:ring-3 focus-visible:after:ring-ring/50',
          className,
        ),
      },
      props,
    ),
    render,
  )
}

export {
  Card,
  cardVariants,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardLink,
  CardSection,
  CardTitle,
}
