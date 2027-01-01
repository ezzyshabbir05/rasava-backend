'use client'

import { IconPlaceholder } from '@/components/icon-placeholder'
import {
  collapseClassName,
  collapseGapClassNames,
  followPanelContent,
} from '@/lib/resize'
import {
  CollapsiblePanel as CollapsiblePanelPrimitive,
  Collapsible as CollapsiblePrimitive,
  CollapsibleTrigger as CollapsibleTriggerPrimitive,
} from '@ui-sdk/react/collapsible'
import { cva, type VariantProps } from 'class-variance-authority'
import { type ComponentProps, useEffect, useRef } from 'react'

import { cn } from '@/lib/utils'

/* A header row whose leading chevron turns down as its panel opens. */

function Collapsible({
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsiblePrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <CollapsiblePrimitive className={cn('flex min-w-0 flex-col', className)} {...props} />
  )
}

/**
 * A row as tall as a control for one line; a label that wraps grows it, its
 * icons level with the first line. A tree's rows share it.
 */
const collapsibleRowClassName =
  "flex w-full min-w-0 items-start gap-2 rounded-(--control-radius-capped) px-(--control-padding) py-[calc((var(--control-height)-1lh)/2)] text-start text-sm wrap-anywhere [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&>svg]:mt-0.5"

/**
 * Rows nested under a row, as a tree's branch and a sidebar's section: a
 * line runs down beside them and their labels line up with the parent's.
 * Add where the line runs, under the parent's chevron or icon, as `before:start-*`.
 */
const collapsibleNestedClassName =
  'before:bg-line forced-colors:before:bg-[CanvasText] relative flex min-w-0 flex-col gap-px pt-px ps-6 before:pointer-events-none before:absolute before:inset-y-0 before:w-px'

/**
 * The chevron that turns down as its panel opens, for a row that carries
 * `group/collapsible-trigger` and ui-sdk's `data-open`. Mirrored in right to
 * left, it points to the start and turns the other way to point down.
 */
function CollapsibleIndicator({
  className,
  open,
}: {
  className?: string
  /** Whether what it opens is open, for an indicator outside a `CollapsibleTrigger`, such as the Table's `TableExpand`. */
  open?: boolean
}) {
  return (
    <IconPlaceholder
      lucide='ChevronRightIcon'
      tabler='IconChevronRight'
      hugeicons='ArrowRight01Icon'
      phosphor='CaretRightIcon'
      remixicon='RiArrowRightSLine'
      data-slot='collapsible-indicator'
      data-open={open ? '' : undefined}
      aria-hidden
      className={cn(
        'text-muted-foreground group-hover/collapsible-trigger:text-foreground group-data-disabled/collapsible-trigger:text-foreground/30 transition-[color,rotate] duration-(--motion-layout-duration) ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] group-data-open/collapsible-trigger:rotate-[calc(var(--dir)*90deg)] motion-reduce:transition-[color] motion-reduce:ease-(--motion-layout-fade-easing) [scale:var(--dir)_1] data-open:rotate-[calc(var(--dir)*90deg)]',
        className,
      )}
    />
  )
}

const collapsibleTriggerVariants = cva(
  cn(
    collapsibleRowClassName,
    'group/collapsible-trigger text-foreground focus-visible:ring-ring/50 data-disabled:text-foreground/40 transition-[color,background-color,box-shadow] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) focus-visible:ring-3 focus-visible:outline-hidden data-disabled:hover:bg-transparent',
  ),
  {
    variants: {
      variant: {
        default: 'hover:bg-hover font-medium',
        // A bar across a tinted band, such as an order folded on a phone: square, and its
        // chevron after its label.
        bar: 'hover:bg-hover rounded-none font-medium focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2 [&>[data-slot=collapsible-indicator]]:order-1',
        // A list row's title that opens the row in place: as wide as its words, with no fill,
        // its chevron before them, so it stays by the first line when the title wraps, and the
        // weight of the row it heads. It lines up with what is beside it by its words, not its chevron.
        // The padding its margins take back is its own, so a parent sized to it holds the words whole.
        // The same goes above and below, for a target of 24px on a line of 20.
        title:
          '-mx-1 -my-0.5 w-fit max-w-[calc(100%+0.5rem)] items-baseline gap-1 px-1 py-0.5 [&>[data-slot=collapsible-indicator]]:self-start',
      },
      tone: {
        default: '',
        // A row that steps back from the words around it, such as a run's work: muted words
        // at regular weight that take the text colour on hover. Its ring sits inside it, since
        // the panel it lists in clips down the page and would cut a ring's top and bottom.
        quiet:
          'text-muted-foreground hover:text-foreground font-normal focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2',
      },
    },
    defaultVariants: { variant: 'default', tone: 'default' },
  },
)

function CollapsibleTrigger({
  className,
  variant,
  tone,
  children,
  ...props
}: Omit<ComponentProps<typeof CollapsibleTriggerPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ComponentProps<'button'>['children']
} & VariantProps<typeof collapsibleTriggerVariants>) {
  return (
    <CollapsibleTriggerPrimitive
      className={cn(collapsibleTriggerVariants({ variant, tone }), className)}
      {...props}
    >
      <CollapsibleIndicator />
      {children}
    </CollapsibleTriggerPrimitive>
  )
}

/**
 * The content's own box, which mounts with the panel. ui-sdk sizes the panel
 * while it opens and closes and leaves it at `auto` once open, so content
 * that grows or shrinks after that would jump: this moves the panel to the
 * new height on the same transition.
 */
function CollapsiblePanelContent(props: ComponentProps<'div'>) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const inner = ref.current
    const panel = inner?.parentElement
    if (!inner || !panel) return
    return followPanelContent(panel, inner, '--collapsible-panel-height')
  }, [])

  return <div ref={ref} data-slot='collapsible-panel-content' {...props} />
}

/**
 * The content's own box. Under a trigger it lines its start up with the
 * trigger's label; with no trigger, opened by state as part of a form, it
 * takes no padding, and `gap` keeps the space to what sits beside it inside
 * the panel, so the space opens and closes with it.
 */
const collapsiblePanelVariants = cva('min-w-0 wrap-break-word', {
  variants: {
    inset: {
      trigger:
        'pt-1 pe-(--collapsible-panel-end,var(--control-padding)) pb-(--row-padding) ps-[var(--collapsible-panel-start,calc(var(--control-padding)+--spacing(6)))]',
      none: '',
    },
    gap: collapseGapClassNames,
  },
  defaultVariants: { inset: 'trigger', gap: 'none' },
})

/** `className` goes on the content's own box; the other props go to ui-sdk's panel. */
function CollapsiblePanel({
  className,
  children,
  inset,
  gap,
  ...props
}: Omit<ComponentProps<typeof CollapsiblePanelPrimitive>, 'className' | 'children'> &
  VariantProps<typeof collapsiblePanelVariants> & {
    className?: string
    children?: ComponentProps<'div'>['children']
  }) {
  return (
    <CollapsiblePanelPrimitive
      // Clipped down the page only, so a focus ring inside keeps its sides.
      className={cn(
        collapseClassName,
        'overflow-y-clip text-sm [--collapse-height:var(--collapsible-panel-height)]',
      )}
      {...props}
    >
      <CollapsiblePanelContent
        className={cn(collapsiblePanelVariants({ inset, gap }), className)}
      >
        {children}
      </CollapsiblePanelContent>
    </CollapsiblePanelPrimitive>
  )
}

export {
  Collapsible,
  CollapsibleTrigger,
  CollapsiblePanel,
  CollapsibleIndicator,
  collapsibleNestedClassName,
  collapsibleRowClassName,
}
