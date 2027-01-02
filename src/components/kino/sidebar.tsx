'use client'

import { Badge } from '@/components/kino/badge'
import { Button } from '@/components/kino/button'
import {
  CollapsibleIndicator,
  collapsibleNestedClassName,
  collapsibleRowClassName,
} from '@/components/kino/collapsible'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/kino/drawer'
import { ScrollArea } from '@/components/kino/scroll-area'
import { Skeleton, SkeletonText } from '@/components/kino/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kino/tooltip'
import { IconPlaceholder } from '@/components/icon-placeholder'
import { useControllable } from '@/lib/controllable'
import { CutLines, CutTooltip, undescribed, useCut } from '@/lib/cut'
import {
  type Dock,
  dockBoxClassName,
  dockGapClassName,
  dockPanelClassName,
  type DockSide,
  useDock,
  useDockTrigger,
} from '@/lib/dock'
import {
  faintSunkColorClassName,
  rowLitClassName,
  rowTintPaintClassName,
} from '@/lib/highlight'
import { linkAt, opensElsewhere } from '@/lib/link-press'
import { mergeRefs } from '@/lib/refs'
import { collapseClassName } from '@/lib/resize'
import { SwapTextTitleContext } from '@/lib/swap'
import { Button as ButtonPrimitive } from '@ui-sdk/react/button'
import {
  CollapsiblePanel as CollapsiblePanelPrimitive,
  Collapsible as CollapsiblePrimitive,
  CollapsibleTrigger as CollapsibleTriggerPrimitive,
} from '@ui-sdk/react/collapsible'
import { mergeProps, type PartProps, renderElement } from '@ui-sdk/react/primitive'
import { cva, type VariantProps } from 'class-variance-authority'
import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * A sidebar fixed beside the page on desktop, with rows that tint under the
 * pointer and focus and sink on the current page. Under 48rem wide, it is a
 * Drawer triggered by `SidebarTrigger`.
 */

type SidebarSide = DockSide

const SidebarContext = createContext<Dock | null>(null)

function useSidebar() {
  const context = use(SidebarContext)
  if (!context) throw new Error('useSidebar goes inside a SidebarProvider.')
  return context
}

/**
 * Lays out the sidebar beside the page: `SidebarInset` holds the page and
 * scrolls. Under 48rem wide, the sidebar is a mobile Drawer.
 */
function SidebarProvider({
  className,
  children,
  ref,
  ...props
}: ComponentProps<'div'>) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const dock = useDock({ box })
  const boxRef = useMemo(() => mergeRefs(setBox, ref), [ref])

  return (
    <SidebarContext value={dock}>
      <div
        ref={boxRef}
        data-slot='sidebar-provider'
        className={cn(
          dockBoxClassName,
          // Named for the parts a page lays out beside the sidebar too.
          'h-dvh w-full [container-name:dock_sidebar-provider]',
          className,
        )}
        {...props}
      >
        {children}
      </div>
    </SidebarContext>
  )
}

/**
 * The page beside the sidebar, the page's `main` landmark unless `render`
 * gives another element. It scrolls on its own, so the sidebar stays put.
 */
function SidebarInset({
  className,
  render,
  ...props
}: Omit<PartProps<'main'>, 'className'> & {
  className?: string
}) {
  return renderElement(
    'main',
    mergeProps(
      {
        'data-slot': 'sidebar-inset',
        className: cn(
          'bg-background scrollbar-thin relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto',
          className,
        ),
      },
      props,
    ),
    render,
  )
}

/** A row's inline padding, which centres a 1rem icon in a square as tall as the row. */
const rowPadding = 'px-[calc((var(--control-height)-1rem)/2)]'

/**
 * The sidebar's rows, header and footer leave this much room at its edges;
 * an icon rail is a row's height and this either side.
 */
const sidebarGutter = 'px-(--control-padding)'

/**
 * The panel that holds the parts: the sidebar's landmark, named by its
 * `aria-label`.
 */
function SidebarSurface({
  className,
  children,
  ref,
  ...props
}: ComponentProps<'nav'>) {
  return (
    <nav
      ref={ref}
      data-slot='sidebar-surface'
      className={cn(
        'group/sidebar text-sidebar-foreground flex h-full min-h-0 w-full min-w-0 flex-col',
        className,
      )}
      {...props}
    >
      {children}
    </nav>
  )
}

/**
 * The sidebar on a phone: the same parts, whole, in a Drawer from its side.
 * A link pressed inside closes it.
 */
function SidebarSheet({
  side,
  label,
  children,
}: {
  side: SidebarSide
  label: string
  children: ReactNode
}) {
  const { sheet, sheetOpen, setSheetOpen, id } = useSidebar()
  if (!sheet) return null
  return (
    <Drawer side={side} open={sheetOpen} onOpenChange={setSheetOpen}>
      <DrawerContent
        id={id}
        className='bg-sidebar w-(--sidebar-width-mobile,18rem) [--sidebar-width:var(--sidebar-width-mobile,18rem)]'
      >
        <DrawerTitle className='sr-only'>{label}</DrawerTitle>
        <SidebarSurface
          aria-label={label}
          // Without a header to end short of it, the rows start below the close button, less the content's own gutter.
          className='group-data-close-button/panel-surface:[&:not(:has(>[data-slot=sidebar-header]:first-child))]:pt-[calc(var(--surface-padding-lg)-6px+var(--control-height-sm)-var(--control-padding))]'
        >
          {children}
        </SidebarSurface>
      </DrawerContent>
    </Drawer>
  )
}

function RowArea({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('relative isolate min-w-0 overflow-x-clip', className)}>
      {children}
    </div>
  )
}

/** What sits above the rows, such as the workspace you are in. */
function SidebarHeader({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-header'
      className={cn(
        // In a Drawer, it ends short of the close button, as a panel's header does.
        'flex shrink-0 flex-col py-(--control-padding) group-data-close-button/panel-surface:pe-[calc(var(--surface-padding-lg)+var(--control-height-sm)-4px)]',
        sidebarGutter,
        className,
      )}
      {...props}
    >
      <RowArea className='flex flex-col gap-px'>{children}</RowArea>
    </div>
  )
}

/** What sits below the rows, such as the person signed in. */
function SidebarFooter({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot='sidebar-footer'
      className={cn(
        'flex shrink-0 flex-col py-(--control-padding)',
        sidebarGutter,
        className,
      )}
      {...props}
    >
      <RowArea className='flex flex-col gap-px'>{children}</RowArea>
    </div>
  )
}

const contentOverListClassName = 'max-h-1/2 flex-initial'

/**
 * The groups of rows, between the header and the footer. It scrolls when
 * they don't fit, with thin scrollbars, and when they do, what has `mt-auto`
 * sits at its foot. With no header or footer, its rows keep the gutter from
 * the sidebar's top or bottom.
 */
function SidebarContent({
  className,
  children,
  fill = true,
  'aria-label': label = 'Pages',
  ...props
}: Omit<ComponentProps<typeof ScrollArea>, 'className' | 'fill'> & {
  className?: string
  /** Whether it takes the height left between the header and the footer. `false` makes it as tall as its rows, up to half the sidebar, and leaves the rest to a `SidebarList` under it. */
  fill?: boolean
}) {
  return (
    <ScrollArea
      data-sidebar-content=''
      aria-label={label}
      fill={fill}
      className={cn(
        'group/sidebar-content min-h-0',
        fill ? 'flex-1' : contentOverListClassName,
      )}
      {...props}
    >
      <RowArea
        className={cn(
          'flex flex-auto flex-col gap-(--surface-gap) py-1 group-first/sidebar-content:pt-(--sidebar-content-top,var(--control-padding)) group-last/sidebar-content:pb-(--control-padding)',
          sidebarGutter,
          className,
        )}
      >
        {children}
      </RowArea>
    </ScrollArea>
  )
}

/**
 * The rest of the sidebar's height, under a `SidebarContent` with
 * `fill={false}`, for a list that scrolls by itself, such as recent chats.
 * What it holds fills it and scrolls: a `SidebarContent` for the sidebar's own
 * rows. In a short window it keeps a few rows' height, and the rows over it
 * scroll. The rail hides it whole, and it keeps the open sidebar's width as
 * the sidebar folds.
 */
function SidebarList({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex min-h-[min(4*var(--control-height),33%)] shrink-0 grow basis-0 flex-col overflow-x-clip',
        '[--sidebar-content-top:calc(var(--surface-gap)-var(--spacing))]',
        className,
      )}
      {...props}
      data-sidebar-list=''
    >
      <div className='flex min-h-0 w-full flex-1 flex-col'>{children}</div>
    </div>
  )
}

const GroupContext = createContext<{
  id: string
  labelled: (has: boolean) => void
} | null>(null)

/** A group of rows, named by its heading, `SidebarGroupLabel`, when it has one. */
function SidebarGroup({ className, children, ...props }: ComponentProps<'div'>) {
  const id = useId()
  const [labelled, setLabelled] = useState(false)
  return (
    <GroupContext value={{ id, labelled: setLabelled }}>
      <div
        role='group'
        aria-labelledby={labelled ? id : undefined}
        data-slot='sidebar-group'
        className={cn('relative flex min-w-0 flex-col', className)}
        {...props}
      >
        {children}
      </div>
    </GroupContext>
  )
}

const contentWidth = 'w-full'

/** A heading's look: a group's, and a run of a section's rows'. */
const headingClassName =
  'text-muted-foreground flex h-(--control-height-sm) items-center text-xs font-medium'

/**
 * A group's heading. Given `open`, it is a disclosure button that shows and
 * hides the group's rows, its chevron turning down while they show.
 */
function SidebarGroupLabel({
  className,
  children,
  open,
  onOpenChange,
  ...props
}: Omit<ComponentProps<'div'>, 'className'> & {
  className?: string
  /** Whether the group's rows show; the heading only says so, and the rows are yours to hide. */
  open?: boolean
  onOpenChange?: ComponentProps<typeof CollapsiblePrimitive>['onOpenChange']
}) {
  const group = use(GroupContext)
  useLayoutEffect(() => {
    if (!group) return
    group.labelled(true)
    return () => group.labelled(false)
  }, [group])
  const toggles = open !== undefined
  const words = (
    <span data-cut className={cn('truncate', toggles ? 'min-w-0' : 'w-full')}>
      {children}
    </span>
  )
  const label = (
    <div
      id={group?.id}
      data-sidebar-group-label=''
      className={cn(
        headingClassName,
        'relative shrink-0 overflow-hidden',
        !toggles && rowPadding,
        className,
      )}
      {...props}
    >
      {toggles ? (
        <CutTooltip
          render={
            <CollapsibleTriggerPrimitive
              data-sidebar-group-toggle=''
              className={cn(
                'group/collapsible-trigger hover:text-sidebar-foreground flex h-full w-full items-center gap-1 rounded-(--control-radius-capped) text-start',
                rowPadding,
                rowLitClassName,
                rowTintPaintClassName,
                'focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2 focus-visible:outline-hidden',
              )}
            >
              <span className='flex min-w-0 items-center gap-1'>
                {words}
                <CollapsibleIndicator className='size-3' />
              </span>
            </CollapsibleTriggerPrimitive>
          }
        />
      ) : (
        <CutTooltip render={words} />
      )}
    </div>
  )
  return toggles ? (
    <CollapsiblePrimitive open={open} onOpenChange={onOpenChange} render={label} />
  ) : (
    label
  )
}

/**
 * A card of your own among the rows, such as a goal or a plan's usage.
 */
function SidebarWidget({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex shrink-0 flex-col', className)}
      {...props}
      data-sidebar-widget=''
    >
      {children}
    </div>
  )
}

/**
 * A small button at the end of a group's heading, such as one that adds a
 * project. Give it an `aria-label`.
 */
function SidebarGroupAction({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant='faint'
      size='icon-xs'
      className={cn(
        'absolute top-[calc((var(--control-height-sm)-var(--control-height-xs))/2)] end-[calc((var(--control-height-sm)-var(--control-height-xs))/2)]',
        className,
      )}
      {...props}
      data-sidebar-group-action=''
    />
  )
}

function SidebarMenu({ className, ...props }: ComponentProps<'ul'>) {
  return (
    <ul
      data-slot='sidebar-menu'
      className={cn('flex min-w-0 flex-col gap-px', className)}
      {...props}
    />
  )
}

function SidebarMenuItem({ className, ...props }: ComponentProps<'li'>) {
  return (
    <li
      data-slot='sidebar-menu-item'
      className={cn('group/sidebar-item relative min-w-0', className)}
      {...props}
    />
  )
}

/*
 * A row is the Collapsible's and the Tree's, as tall as a control. Its content
 * keeps the sidebar's whole width and the row clips it, so the rail covers it
 * in place; a label too long is cut short, and its tooltip shows it whole.
 */
const sidebarRowVariants = cva(
  [
    collapsibleRowClassName,
    'group/sidebar-row relative shrink-0 overflow-clip select-none',
    // At rest a row's label is a step softer than the current page's.
    '[--sidebar-rest:76%] dark:[--sidebar-rest:92%] text-[color-mix(in_oklab,var(--sidebar-foreground)_var(--sidebar-rest),var(--sidebar))]',
    rowPadding,
    // Its tint under the pointer and with focus shows at once and fades out on `exit`, and stays
    // while its action is in use; the current page sinks, a step deeper, so the two never read as one.
    rowLitClassName,
    'group-has-[[data-sidebar-menu-action]:hover]/sidebar-item:[--tint:var(--tint-lit)] group-has-[[data-sidebar-menu-action]:hover]/sidebar-item:[--tint-span:0]',
    'group-has-[[data-sidebar-menu-action]:focus-visible]/sidebar-item:[--tint:var(--tint-lit)] group-has-[[data-sidebar-menu-action]:focus-visible]/sidebar-item:[--tint-span:0]',
    'group-has-[[data-sidebar-menu-action][aria-expanded=true]]/sidebar-item:[--tint:var(--tint-lit)] group-has-[[data-sidebar-menu-action][aria-expanded=true]]/sidebar-item:[--tint-span:0]',
    rowTintPaintClassName,
    faintSunkColorClassName,
    'aria-[current=page]:bg-(--sunk) aria-[current=page]:text-sidebar-foreground',
    // Inset, since the list scrolls and would clip a ring past its edge.
    'focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2 focus-visible:outline-hidden',
    'disabled:text-sidebar-foreground/40 disabled:pointer-events-none data-disabled:text-sidebar-foreground/40 data-disabled:pointer-events-none aria-disabled:text-sidebar-foreground/40 aria-disabled:pointer-events-none',
    // Under forced colours, the current page is the system's own highlight, all its words with it. A picture keeps its own colours.
    'forced-colors:aria-[current=page]:bg-[Highlight] forced-colors:aria-[current=page]:text-[HighlightText] forced-colors:aria-[current=page]:forced-color-adjust-none forced-colors:aria-[current=page]:[&_*:not([data-slot=avatar],[data-slot=avatar]_*)]:text-[HighlightText] forced-colors:aria-[current=page]:**:data-[slot=badge]:bg-transparent',
  ],
  {
    variants: {
      size: {
        default: 'py-[calc((var(--control-height)-1lh)/2)]',
        // Room for a picture as tall as a small control, such as a person's or a workspace's, the same all round.
        lg: 'text-sidebar-foreground p-[calc((var(--control-height-lg)-var(--control-height-sm))/2)]',
      },
    },
    defaultVariants: { size: 'default' },
  },
)

/** The row's content, which keeps a docked sidebar's whole width (`contentWidth`). Its icons sit muted, and full strength on the current page. */
const rowContentClassName = cn(
  'flex shrink-0 items-start gap-2 [&>svg]:mt-0.5 [&>svg]:text-muted-foreground group-aria-[current=page]/sidebar-row:[&>svg]:text-sidebar-foreground forced-colors:group-aria-[current=page]/sidebar-row:[&>svg]:text-[HighlightText]',
  // A label too long for the row is cut short; its tooltip shows it whole.
  // A span leading another, such as a workspace's logo before its name, is a picture: it keeps its size.
  '[&>span:not([data-slot]):not(:first-child:has(+span:not([data-slot])))]:min-w-0 [&>span:not([data-slot]):not(:first-child:has(+span:not([data-slot])))]:flex-1 [&>span:not([data-slot]):not(:first-child:has(+span:not([data-slot])))]:truncate',
  // Room for the row's menu, when it has one: a row with a value at its end lets the menu cover the value instead, except on a touch screen, where the menu always shows.
  'group-has-data-sidebar-menu-action/sidebar-item:not-has-data-sidebar-menu-meta:pe-[calc(var(--control-height-xs)+--spacing(1))] pointer-coarse:group-has-data-sidebar-menu-action/sidebar-item:pe-[calc(var(--control-height-xs)+--spacing(1))]',
)

/**
 * Closes the Drawer the sidebar shows in a narrow container, when it is one.
 * Outside a SidebarProvider there is no Drawer, so it does nothing: a list
 * drawn with the sidebar's rows works in a popover or a panel too.
 */
function useCloseSheet() {
  const context = use(SidebarContext)
  return (event?: MouseEvent) => {
    const link = event && linkAt(event.target)
    if (link && opensElsewhere(event, link)) return
    if (context?.sheet) context.setSheetOpen(false)
  }
}

/**
 * Closes the Drawer when a row inside it goes somewhere, since what it shows
 * is under it: a link, or a button that opens nothing in place, such as a
 * screen's view. A row that opens its sub rows or a menu keeps it open. It
 * hears the press on its way down, because a link that cancels its click, to
 * go to the page itself, stops ui-sdk running the row's `onClick`. A link
 * pressed with a key that opens it elsewhere leaves the Drawer open.
 */
function useCloseOnNavigate(onClickCapture?: MouseEventHandler<HTMLButtonElement>) {
  const closeSheet = useCloseSheet()
  return (event: MouseEvent<HTMLButtonElement>) => {
    const row = event.currentTarget
    const link = row.closest('a[href]')
    const opensHere =
      row.hasAttribute('aria-expanded') || row.hasAttribute('aria-haspopup')
    if (row.getAttribute('aria-disabled') !== 'true' && (link || !opensHere))
      closeSheet(event)
    onClickCapture?.(event)
  }
}

/**
 * The row's tooltip shows when a long label is cut short.
 */
function RowTooltip({ tooltip: _tooltip, row }: { tooltip?: ReactNode; row: ReactElement }) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const cut = useCut(element, rowLabels)
  const names = cut.length > 0
  const menuOpen = useRowMenuOpen(element, names)
  return (
    <SwapTextTitleContext value={false}>
      <Tooltip disabled={!names || menuOpen}>
        <TooltipTrigger ref={setElement} render={undescribed(row)} />
        <TooltipContent side='end'>
          <CutLines lines={cut} />
        </TooltipContent>
      </Tooltip>
    </SwapTextTitleContext>
  )
}

/** Whether the menu beside a row (SidebarMenuAction) is open, followed only while the row has a tooltip to hold back. */
function useRowMenuOpen(row: HTMLElement | null, watched: boolean): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const item = row?.closest('[data-slot=sidebar-menu-item]')
    if (!item || !watched) return
    const read = () =>
      setOpen(
        item.querySelector(':scope > [data-sidebar-menu-action][aria-expanded=true]') !==
          null,
      )
    read()
    const observer = new MutationObserver(read)
    observer.observe(item, {
      subtree: true,
      childList: true,
      attributeFilter: ['aria-expanded'],
    })
    return () => observer.disconnect()
  }, [row, watched])
  return open
}

/** A row's label, or the lines stacked inside it, such as a name over an email. One that holds a label marked `data-cut` leaves its words to that label. */
const rowLabels =
  ':scope > span > span:not([data-slot]):not(:has(> span, [data-cut])), :scope > span > span:not([data-slot]) > span:not(.sr-only):not(:has([data-cut])), [data-cut]'

const largeRowContentClassName = 'items-center'

/**
 * A row: a link to a page (`render={<a href='…' />}`) or a button. `isActive`
 * marks the current page, read out as such. `tooltip` names it in the rail.
 */
function SidebarMenuButton({
  isActive = false,
  tooltip,
  size,
  className,
  children,
  onClickCapture,
  ...props
}: Omit<ComponentProps<typeof ButtonPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
  /** Whether this row is the page you are on. */
  isActive?: boolean
  /** Its name in the rail, usually its label. */
  tooltip?: ReactNode
} & VariantProps<typeof sidebarRowVariants>) {
  const closeOnNavigate = useCloseOnNavigate(onClickCapture)
  const row = (
    <ButtonPrimitive
      // A disabled row still takes focus, so it can be read.
      focusableWhenDisabled
      data-sidebar-menu-button=''
      data-size={size ?? 'default'}
      aria-current={isActive ? 'page' : undefined}
      className={cn(sidebarRowVariants({ size }), className)}
      onClickCapture={closeOnNavigate}
      {...props}
    >
      <span
        className={cn(
          rowContentClassName,
          contentWidth,
          size === 'lg' && largeRowContentClassName,
        )}
      >
        {children}
      </span>
    </ButtonPrimitive>
  )
  return <RowTooltip tooltip={tooltip} row={row} />
}

/**
 * A count after a row's label, such as unread items: a plain grey number,
 * covered in the rail. `variant='secondary'` sets one that needs attention in
 * a pill.
 */
function SidebarMenuBadge({
  className,
  variant = 'plain',
  ...props
}: ComponentProps<typeof Badge>) {
  return <Badge variant={variant} className={cn('ms-auto', className)} {...props} />
}

/**
 * A row still loading, as tall as the row it stands in for: a picture and two
 * lines, such as a workspace or a person whose name hasn't arrived, or one
 * line with no picture for `size='default'`, such as a chat in a list.
 * `picture` is a Skeleton at the picture's own shape; `children` is what the
 * row always shows after its words, such as its chevron.
 */
function SidebarMenuSkeleton({
  size = 'lg',
  picture = size === 'lg' ? <Skeleton className='size-(--control-height-sm)' /> : null,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  size?: 'default' | 'lg'
  /** The picture's placeholder. A large row has a square as tall as a small control by default. */
  picture?: ReactNode
}) {
  return (
    <div
      data-sidebar-menu-skeleton=''
      aria-hidden
      className={cn(sidebarRowVariants({ size }), className)}
      {...props}
    >
      <span
        className={cn(
          rowContentClassName,
          contentWidth,
          size === 'lg' && largeRowContentClassName,
        )}
      >
        {picture}
        {size === 'lg' ? (
          <span className='flex flex-col'>
            <SkeletonText className='w-24 text-sm leading-4' />
            <SkeletonText className='w-32 text-xs leading-4' />
          </span>
        ) : (
          <SkeletonText className='w-40 text-sm' />
        )}
        {children}
      </span>
    </div>
  )
}

/**
 * A value at the end of a row's label, such as when it last changed. The
 * row's menu (SidebarMenuAction) takes its place while it shows, so the
 * label keeps the row's whole width; on a touch screen, where the menu
 * always shows, the value sits before it.
 */
function SidebarMenuMeta({
  className,
  render,
  ...props
}: Omit<PartProps<'span'>, 'className'> & { className?: string }) {
  return renderElement(
    'span',
    mergeProps(
      {
        'data-sidebar-menu-meta': '',
        className: cn(
          'text-muted-foreground shrink-0 text-xs tabular-nums',
          'pointer-fine:group-hover/sidebar-item:invisible pointer-fine:group-has-[[data-sidebar-menu-action]:focus-visible]/sidebar-item:invisible pointer-fine:group-has-aria-expanded/sidebar-item:invisible',
          className,
        ),
      },
      props,
    ),
    render,
  )
}

/**
 * A small button at a row's end, such as one that opens its menu. Give it an
 * `aria-label`. It shows while the pointer is over the row, focus is on it or
 * its menu is open, and always on a touch screen.
 */
function SidebarMenuAction({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant='faint'
      size='icon-xs'
      className={cn(
        'absolute top-[calc((var(--control-height)-var(--control-height-xs))/2)] z-30 end-[calc((var(--control-height)-var(--control-height-xs))/2)]',
        'opacity-0 group-hover/sidebar-item:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100',
        className,
      )}
      {...props}
      data-sidebar-menu-action=''
    />
  )
}

/**
 * A row that opens to show more rows, by the disclosure pattern: its
 * chevron turns down as they open on the Collapsible's height.
 */
function SidebarMenuSection({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  className,
  ...props
}: Omit<ComponentProps<typeof CollapsiblePrimitive>, 'className' | 'render'> & {
  className?: string
}) {
  const [open, setOpen] = useControllable(openProp, defaultOpen, onOpenChange)
  return (
    <CollapsiblePrimitive
      render={<SidebarMenuItem className={className} />}
      open={open}
      onOpenChange={setOpen}
      {...props}
    />
  )
}

function SidebarMenuSectionTrigger({
  tooltip,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof CollapsibleTriggerPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
  /** Its name, shown while a long label is cut short. */
  tooltip?: ReactNode
}) {
  const row = (
    <CollapsibleTriggerPrimitive
      data-sidebar-menu-section-trigger=''
      className={cn(
        sidebarRowVariants(),
        'group/collapsible-trigger',
        // Open over rows in groups, it stays at the top while they scroll under it, as their headings do, on the sidebar's ground, its tint laid over it.
        'group-has-data-[slot=sidebar-menu-sub-group]/sidebar-item:data-open:bg-sidebar group-has-data-[slot=sidebar-menu-sub-group]/sidebar-item:data-open:sticky group-has-data-[slot=sidebar-menu-sub-group]/sidebar-item:data-open:top-0 group-has-data-[slot=sidebar-menu-sub-group]/sidebar-item:data-open:z-40',
        // While it hides the current page, closed, it shows that page's sunk fill.
        'not-data-open:group-has-[[aria-current=page]]/sidebar-item:bg-(--sunk) not-data-open:group-has-[[aria-current=page]]/sidebar-item:text-sidebar-foreground',
        // Its icon takes full ink with it.
        'not-data-open:group-has-[[aria-current=page]]/sidebar-item:[&>span>svg:first-child]:text-sidebar-foreground',
        // Under forced colours, it takes the current page's highlight while it hides that page, closed.
        'forced-colors:not-data-open:group-has-[[aria-current=page]]/sidebar-item:bg-[Highlight] forced-colors:not-data-open:group-has-[[aria-current=page]]/sidebar-item:text-[HighlightText] forced-colors:not-data-open:group-has-[[aria-current=page]]/sidebar-item:forced-color-adjust-none forced-colors:not-data-open:group-has-[[aria-current=page]]/sidebar-item:[&_*:not([data-slot=avatar],[data-slot=avatar]_*)]:text-[HighlightText] forced-colors:not-data-open:group-has-[[aria-current=page]]/sidebar-item:**:data-[slot=badge]:bg-transparent',
        className,
      )}
      {...props}
    >
      <span className={cn(rowContentClassName, contentWidth)}>
        {children}
        <CollapsibleIndicator className='ms-auto' />
      </span>
    </CollapsibleTriggerPrimitive>
  )
  return <RowTooltip tooltip={tooltip} row={row} />
}

/**
 * A section's rows, under a line from its icon, their labels level with
 * its label.
 */
function SidebarMenuSub({ className, children, ...props }: ComponentProps<'ul'>) {
  return (
    <CollapsiblePanelPrimitive
      // Kept while closed, so its section knows when it holds the current page.
      keepMounted
      data-sidebar-menu-sub=''
      // Clipped down the page only, so a focus ring inside keeps its sides.
      className={cn(collapseClassName, 'overflow-y-clip')}
    >
      <ul
        className={cn(
          collapsibleNestedClassName,
          'before:start-[calc((var(--control-height)-1rem)/2+--spacing(2))]',
          className,
        )}
        {...props}
      >
        {children}
      </ul>
    </CollapsiblePanelPrimitive>
  )
}

/**
 * A run of a section's rows under a heading, for a section long enough to
 * need them. While its rows scroll, the heading stays at the top, under the
 * section's own row, which stays too.
 */
function SidebarMenuSubGroup({
  label,
  icon,
  className,
  children,
  ...props
}: Omit<ComponentProps<'li'>, 'className'> & {
  className?: string
  /** The heading's words, which name the group's list. */
  label: ReactNode
  /** An icon before the heading's words. */
  icon?: ReactNode
}) {
  const id = useId()
  return (
    <li
      data-slot='sidebar-menu-sub-group'
      className={cn(
        // Half a surface gap: the heading already sets the groups apart, where a whole gap split one section's rows into islands.
        'min-w-0 not-first:mt-[calc(var(--surface-gap)/2)]',
        // A row it brings into view by key clears the two headings stuck above it.
        '[&_[data-sidebar-menu-button]]:scroll-mt-[calc(var(--control-height)+var(--control-height-sm))]',
        className,
      )}
      {...props}
    >
      <div
        id={id}
        data-sidebar-menu-sub-label=''
        className={cn(
          headingClassName,
          // Over the rows passing under it, and under its section's row, which it passes under at its group's end.
          'bg-sidebar sticky top-(--control-height) z-30 min-w-0 gap-1.5 [&_svg]:size-3.5 [&_svg]:shrink-0',
          rowPadding,
        )}
      >
        {icon}
        {/* A long heading truncates, and shows whole under the pointer. */}
        <CutTooltip
          render={
            <span data-cut className='truncate'>
              {label}
            </span>
          }
        />
      </div>
      <ul aria-labelledby={id} className='flex min-w-0 flex-col gap-px'>
        {children}
      </ul>
    </li>
  )
}

function SidebarMenuSubItem({ className, ...props }: ComponentProps<'li'>) {
  return (
    <li
      data-slot='sidebar-menu-sub-item'
      className={cn('relative min-w-0', className)}
      {...props}
    />
  )
}

/** A section's row: a link to a page, usually, with `isActive` on the current one. */
function SidebarMenuSubButton({
  isActive = false,
  tooltip,
  className,
  children,
  // A link, which takes the row's content and its `href` from ui-sdk's Button.
  // oxlint-disable-next-line jsx-a11y/anchor-is-valid, jsx-a11y/anchor-has-content
  render = <a />,
  onClickCapture,
  ...props
}: Omit<ComponentProps<typeof ButtonPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
  /** Where the row's link goes. */
  href?: string
  isActive?: boolean
  /** Its name, shown while a long label is cut short. */
  tooltip?: ReactNode
}) {
  const closeOnNavigate = useCloseOnNavigate(onClickCapture)
  const row = (
    <ButtonPrimitive
      render={render}
      // A disabled row still takes focus, so it can be read.
      focusableWhenDisabled
      data-sidebar-menu-button=''
      data-sub=''
      aria-current={isActive ? 'page' : undefined}
      className={cn(sidebarRowVariants(), className)}
      onClickCapture={closeOnNavigate}
      {...props}
    >
      <span className={cn(rowContentClassName, 'w-full')}>{children}</span>
    </ButtonPrimitive>
  )
  return <RowTooltip tooltip={tooltip} row={row} />
}

/**
 * `sidebar` draws its edge; `inset` leaves it out, for a page that sits
 * beside it as a card.
 */
type SidebarVariant = 'sidebar' | 'inset'

/**
 * The sidebar fixed beside the page at `side`. On a phone (under 48rem wide)
 * it is a Drawer from the same side.
 */
function Sidebar({
  side = 'start',
  variant = 'sidebar',
  'aria-label': label = 'Main',
  className,
  children,
  ...props
}: ComponentProps<'nav'> & {
  /** The edge it docks to: `start` and `end` follow the text direction. */
  side?: SidebarSide
  /** Whether it draws its edge, or leaves it out for a page set beside it as a card. */
  variant?: SidebarVariant
}) {
  const { id, sheet } = useSidebar()

  return (
    <>
      <div
        aria-hidden
        data-slot='sidebar-gap'
        data-side={side}
        data-variant={variant}
        className={cn(
          dockGapClassName,
          'bg-sidebar [--dock-width:var(--sidebar-width,16rem)] data-[variant=sidebar]:data-[side=end]:border-s border-line data-[variant=sidebar]:data-[side=start]:border-e forced-colors:border-[CanvasText]',
        )}
      />
      <div
        data-slot='sidebar'
        data-side={side}
        data-variant={variant}
        className={cn(
          dockPanelClassName,
          'bg-sidebar w-[calc(var(--sidebar-width,16rem)-1px)] [--dock-width:var(--sidebar-width,16rem)]',
          className,
        )}
      >
        <SidebarSurface id={sheet ? undefined : id} aria-label={label} {...props}>
          {children}
        </SidebarSurface>
      </div>
      <SidebarSheet side={side} label={label}>
        {children}
      </SidebarSheet>
    </>
  )
}

/**
 * Opens and closes the mobile sidebar Drawer (hidden on desktop >= 48rem).
 */
function SidebarTrigger({
  className,
  onClick,
  ref,
  ...props
}: ComponentProps<typeof Button>) {
  const dock = useSidebar()
  const trigger = useDockTrigger(dock, { onClick, ref })
  return (
    <Button
      data-sidebar-trigger=''
      variant='faint'
      size='icon-sm'
      aria-label='Open sidebar'
      {...trigger}
      className={cn(
        'not-data-mounted:transition-none @3xl/dock:hidden',
        className,
      )}
      {...props}
    >
      <IconPlaceholder
        lucide='PanelLeftIcon'
        tabler='IconLayoutSidebar'
        hugeicons='SidebarLeftIcon'
        phosphor='SidebarIcon'
        remixicon='RiSideBarLine'
        aria-hidden
        className='[scale:var(--dir)_1]'
      />
    </Button>
  )
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarList,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuMeta,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSection,
  SidebarMenuSectionTrigger,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubGroup,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarTrigger,
  SidebarWidget,
  useCloseSheet,
  useSidebar,
  type SidebarSide,
  type SidebarVariant,
}
