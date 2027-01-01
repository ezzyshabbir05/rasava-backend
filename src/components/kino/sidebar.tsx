'use client'

import { Badge } from '@/components/kino/badge'
import { Button } from '@/components/kino/button'
import {
  CollapsibleIndicator,
  collapsibleNestedClassName,
  collapsibleRowClassName,
} from '@/components/kino/collapsible'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/kino/drawer'
import { KbdGroup } from '@/components/kino/kbd'
import { ScrollArea } from '@/components/kino/scroll-area'
import { Skeleton, SkeletonText } from '@/components/kino/skeleton'
import {
  Tooltip,
  TooltipContent,
  TooltipGroup,
  TooltipShortcut,
  TooltipTrigger,
} from '@/components/kino/tooltip'
import { IconPlaceholder } from '@/components/icon-placeholder'
import { useControllable } from '@/lib/controllable'
import { CutLines, CutTooltip, undescribed, useCut } from '@/lib/cut'
import {
  type Dock,
  dockBoxClassName,
  dockGapClassName,
  dockPanelClassName,
  type DockSide,
  dockTrigger,
  useDock,
  useDockTrigger,
} from '@/lib/dock'
import { GLIDE_GROUP_CLOSE_DELAY } from '@/lib/glide'
import {
  faintSunkColorClassName,
  rowLitClassName,
  rowTintPaintClassName,
} from '@/lib/highlight'
import { linkAt, opensElsewhere } from '@/lib/link-press'
import { HOVER_DELAY } from '@/lib/popup'
import { mergeRefs } from '@/lib/refs'
import { collapseClassName, transitionsSettled } from '@/lib/resize'
import { SwapTextTitleContext } from '@/lib/swap'
import { shortcuts } from '@ui-sdk/core/shortcuts'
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
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * A sidebar beside the page. Its rows are the Tree's: each takes a tint
 * under the pointer and with focus, at once, fading out on `exit`, and the
 * current page's row sinks, a step deeper. Each row keeps the
 * sidebar's whole width inside it, so a sidebar that narrows covers its
 * labels in place and nothing in a row moves. On a phone, it is a Drawer.
 */

type SidebarSide = DockSide

/** Toggles the sidebar from anywhere on the page. */
const SIDEBAR_SHORTCUT = 'mod+b'

const SidebarContext = createContext<Dock | null>(null)

function useSidebar() {
  const context = use(SidebarContext)
  if (!context) throw new Error('useSidebar goes inside a SidebarProvider.')
  return context
}

/**
 * How the panel that holds the parts shows them: `collapsed` as an icon
 * rail, and `rail` once its edge has reached the rail's width.
 */
const SurfaceContext = createContext({ collapsed: false, rail: false })

/**
 * Holds whether the sidebar is open, and lays it out beside the page:
 * `SidebarInset` holds the page and scrolls. It is as tall as the screen
 * unless `className` says otherwise. Under 48rem wide, the sidebar is a Drawer.
 */
function SidebarProvider({
  open: openProp,
  defaultOpen = true,
  onOpenChange,
  shortcut = SIDEBAR_SHORTCUT,
  className,
  children,
  ref,
  ...props
}: ComponentProps<'div'> & {
  /** Whether the sidebar is docked open, when you hold the state. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** The keys that toggle it from anywhere on the page, as ui-sdk writes them (`'mod+b'`), or null for none. */
  shortcut?: string | null
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const dock = useDock({ open: openProp, defaultOpen, onOpenChange, shortcut, box })
  const boxRef = useMemo(() => mergeRefs(setBox, ref), [ref])

  return (
    <SidebarContext value={dock}>
      <div
        ref={boxRef}
        data-slot='sidebar-provider'
        data-state={dock.open ? 'expanded' : 'collapsed'}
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
 * `aria-label`. `collapsed` shows it as an icon rail, its rows named by
 * their tooltips.
 */
function SidebarSurface({
  collapsed,
  rail = false,
  className,
  children,
  ref,
  ...props
}: ComponentProps<'nav'> & { collapsed: boolean; rail?: boolean }) {
  const navRef = useRef<HTMLElement>(null)
  const surfaceRef = useMemo(() => mergeRefs(navRef, ref), [ref])

  // What hides in the rail can't keep focus: it goes to the row it belongs to.
  useEffect(() => {
    const nav = navRef.current
    const active = document.activeElement
    if (!collapsed || !nav || !(active instanceof HTMLElement) || !nav.contains(active))
      return
    const row = railHome(active)
    if (row && row !== active) row.focus({ preventScroll: true })
  }, [collapsed])

  return (
    <SurfaceContext value={{ collapsed, rail }}>
      <nav
        ref={surfaceRef}
        data-slot='sidebar-surface'
        data-state={collapsed ? 'collapsed' : 'expanded'}
        className={cn(
          'group/sidebar text-sidebar-foreground flex h-full min-h-0 w-full min-w-0 flex-col',
          className,
        )}
        {...props}
      >
        {/* The rail's tooltips are one, which slides from row to row. */}
        <TooltipGroup>{children}</TooltipGroup>
      </nav>
    </SurfaceContext>
  )
}

/** Where focus on `element` goes once the sidebar is a rail: the row that stays, or itself. */
function railHome(element: HTMLElement): HTMLElement | null {
  // First, since a widget's or a list's own rows hide with it.
  const whole = element.closest(HIDDEN_WHOLE)
  if (whole) {
    // The row before it that shows, or the first when it leads.
    const rows = [
      ...(whole
        .closest('[data-slot=sidebar-surface]')
        ?.querySelectorAll<HTMLElement>('[data-sidebar-menu-button]') ?? []),
    ].filter((row) => !row.closest(HIDDEN_WHOLE))
    const before = rows.filter(
      (row) => row.compareDocumentPosition(whole) & Node.DOCUMENT_POSITION_FOLLOWING,
    )
    const row = before.filter(inView).at(-1) ?? before.at(-1) ?? rows[0]
    return row ? railHome(row) : null
  }
  const sub = element.closest('[data-sidebar-menu-sub]')
  if (sub) {
    return (
      sub.parentElement?.querySelector<HTMLElement>(
        ':scope > [data-sidebar-menu-section-trigger]',
      ) ?? null
    )
  }
  if (element.matches('[data-sidebar-menu-action]')) {
    return (
      element.parentElement?.querySelector<HTMLElement>(
        ':scope > [data-sidebar-menu-button]',
      ) ?? null
    )
  }
  if (element.matches('[data-sidebar-group-action]')) {
    return (
      element
        .closest('[data-slot=sidebar-group]')
        ?.querySelector<HTMLElement>('[data-sidebar-menu-button]') ?? null
    )
  }
  return element
}

/** The parts the rail hides whole, with every row in them. */
const HIDDEN_WHOLE = '[data-sidebar-widget], [data-sidebar-list]'

/** Whether a row isn't scrolled out of the rows' area. */
function inView(row: HTMLElement) {
  const area = row.closest('[data-sidebar-content]')?.getBoundingClientRect()
  const { top, bottom } = row.getBoundingClientRect()
  return !area || (top >= area.top - 1 && bottom <= area.bottom + 1)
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
          collapsed={false}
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

/**
 * Rows that clip what passes their sides, as the edge of a narrowing sidebar
 * covers their labels in place.
 */
function RowArea({ className, children }: { className?: string; children: ReactNode }) {
  const { collapsed } = use(SurfaceContext)
  return (
    <div
      data-state={collapsed ? 'collapsed' : 'expanded'}
      className={cn(
        'relative isolate min-w-0 overflow-x-clip contain-inline-size',
        className,
      )}
    >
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

/** In the rail a list gives its height to the rows over it, once its own rows have faded. */
const givesHeightInRail =
  'group-data-[state=collapsed]/sidebar:[transition:flex-grow_0s_var(--motion-exit-duration),min-height_0s_var(--motion-exit-duration),max-height_0s_var(--motion-exit-duration)] motion-reduce:group-data-[state=collapsed]/sidebar:[transition:none]'

const contentOverListClassName = cn(
  'max-h-1/2 flex-initial group-data-[state=collapsed]/sidebar:max-h-full group-data-[state=collapsed]/sidebar:grow',
  givesHeightInRail,
)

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
        'flex min-h-[min(4*var(--control-height),33%)] shrink-0 grow basis-0 flex-col overflow-x-clip contain-inline-size group-data-[state=collapsed]/sidebar:min-h-0 group-data-[state=collapsed]/sidebar:grow-0',
        givesHeightInRail,
        // The gap over its first group is the one between two groups, of which the rows above hold `py-1`.
        '[--sidebar-content-top:calc(var(--surface-gap)-var(--spacing))]',
        className,
      )}
      {...props}
      data-sidebar-list=''
    >
      <div
        className={cn(
          'flex min-h-0 w-full flex-1 flex-col in-data-[slot=sidebar]:w-[calc(var(--sidebar-width,16rem)-1px)]',
          hiddenInRail,
        )}
      >
        {children}
      </div>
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

/**
 * The width a row's content keeps in a docked sidebar whatever the sidebar's
 * own width, so nothing is laid out again as it folds to its rail: the
 * sidebar's, inside its gutters and the row's padding. Anywhere else (its
 * Drawer, or a list drawn with its rows in a popover or a window) nothing
 * folds, so the content fits its row.
 */
const contentWidth =
  'w-full in-data-[slot=sidebar]:w-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding)-(var(--control-height)-1rem))]'

/** A heading's look: a group's, and a run of a section's rows'. */
const headingClassName =
  'text-muted-foreground flex h-(--control-height-sm) items-center text-xs font-medium'

/**
 * A group's heading. In the rail its words fade and a short line takes its
 * place, so the rows below stay where they are. Given `open`, it is a
 * disclosure button that shows and hides the group's rows, its chevron
 * turning down while they show.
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
  const { rail } = use(SurfaceContext)
  useLayoutEffect(() => {
    if (!group) return
    group.labelled(true)
    return () => group.labelled(false)
  }, [group])
  const toggles = open !== undefined
  // In the rail its words fade, and its chevron with them.
  const fadesInRail =
    'transition-opacity duration-(--motion-enter-duration) ease-(--motion-enter-easing) group-data-[state=collapsed]/sidebar:opacity-0 group-data-[state=collapsed]/sidebar:duration-(--motion-exit-duration) group-data-[state=collapsed]/sidebar:ease-(--motion-exit-easing)'
  const words = (
    <span
      data-cut
      className={cn(
        'truncate',
        toggles ? 'min-w-0' : cn('shrink-0', fadesInRail, contentWidth),
      )}
    >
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
        // The line drawn in the rail, as wide as an icon, under where the words were.
        'after:bg-line after:pointer-events-none after:absolute after:start-[calc((var(--control-height)-1rem)/2)] after:w-4 after:top-1/2 after:h-px after:opacity-0 after:transition-opacity after:duration-(--motion-exit-duration) after:ease-(--motion-exit-easing) forced-colors:after:bg-[CanvasText] group-data-[state=collapsed]/sidebar:after:opacity-100 group-data-[state=collapsed]/sidebar:after:duration-(--motion-enter-duration) group-data-[state=collapsed]/sidebar:after:ease-(--motion-enter-easing)',
        className,
      )}
      {...props}
    >
      {/* A long heading truncates, and shows whole under the pointer; in the rail it is hidden. */}
      {toggles ? (
        <CutTooltip
          disabled={rail}
          render={
            <CollapsibleTriggerPrimitive
              // In the rail its words are gone, so it leaves the tab order.
              tabIndex={rail ? -1 : undefined}
              data-sidebar-group-toggle=''
              className={cn(
                'group/collapsible-trigger hover:text-sidebar-foreground flex h-full shrink-0 items-center gap-1 rounded-(--control-radius-capped) text-start',
                rowPadding,
                // As wide as a row whatever the sidebar's own width, so its words don't reflow as the rail closes.
                'w-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding))]',
                rowLitClassName,
                rowTintPaintClassName,
                // Inset, since the list scrolls and would clip a ring past its edge.
                'focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:ring-inset forced-colors:focus-visible:-outline-offset-2 focus-visible:outline-hidden',
              )}
            >
              <span className={cn('flex min-w-0 items-center gap-1', fadesInRail)}>
                {words}
                <CollapsibleIndicator className='size-3' />
              </span>
            </CollapsibleTriggerPrimitive>
          }
        />
      ) : (
        <CutTooltip
          // In the rail the heading is hidden.
          disabled={rail}
          render={words}
        />
      )}
    </div>
  )
  // A disclosure with no panel of its own: the rows it shows and hides are yours.
  return toggles ? (
    <CollapsiblePrimitive open={open} onOpenChange={onOpenChange} render={label} />
  ) : (
    label
  )
}

/**
 * What hides in the rail, such as a row's menu: it fades, then leaves the
 * tab order, and comes back the other way.
 */
const hiddenInRail =
  'transition-[opacity,visibility] duration-(--motion-enter-duration) ease-(--motion-enter-easing) group-data-[state=collapsed]/sidebar:invisible group-data-[state=collapsed]/sidebar:opacity-0 group-data-[state=collapsed]/sidebar:duration-(--motion-exit-duration) group-data-[state=collapsed]/sidebar:ease-(--motion-exit-easing)'

/**
 * A card of your own among the rows, such as a goal or a plan's usage. It
 * keeps the open sidebar's width as the sidebar folds, and in the rail it
 * hides and gives up its height. A button in it that goes somewhere calls
 * `useCloseSheet()`, as a row does by itself.
 */
function SidebarWidget({ className, children, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        // `content-end`: a row under 1fr is shorter than the grid it sizes, and would leave its foot.
        'grid shrink-0 grid-rows-[1fr] content-end transition-[grid-template-rows] duration-(--motion-layout-duration) ease-(--motion-layout-easing) group-data-[state=collapsed]/sidebar:grid-rows-[0fr] motion-reduce:transition-none',
        className,
      )}
      {...props}
      data-sidebar-widget=''
    >
      {/* Cut only while it folds and opens, so at rest a shadow or a focus ring shows whole; from its top, so a card at the sidebar's foot fades where it stands. */}
      <div className='flex min-h-0 flex-col justify-end [transition:overflow_0s_var(--motion-layout-duration)_allow-discrete] group-data-[state=collapsed]/sidebar:overflow-clip group-data-[state=collapsed]/sidebar:transition-none motion-reduce:transition-none'>
        <div
          className={cn(
            'w-full shrink-0 in-data-[slot=sidebar]:w-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding))]',
            hiddenInRail,
          )}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

/**
 * A small button at the end of a group's heading, such as one that adds a
 * project. Give it an `aria-label`. It stays put as the sidebar narrows.
 */
function SidebarGroupAction({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant='faint'
      size='icon-xs'
      className={cn(
        'absolute top-[calc((var(--control-height-sm)-var(--control-height-xs))/2)] end-[calc((var(--control-height-sm)-var(--control-height-xs))/2)]',
        'in-data-[slot=sidebar]:end-auto in-data-[slot=sidebar]:start-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding)-var(--control-height-xs)-(var(--control-height-sm)-var(--control-height-xs))/2)]',
        hiddenInRail,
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
    // In the rail it is its icon's square from the start, so its tint and the current page's take the rail's shape as the edge moves; the edge covers the rest.
    'group-data-[state=collapsed]/sidebar:w-(--control-height) group-data-[state=collapsed]/sidebar:overflow-visible',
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
  // In the rail, all but the icon fade as the edge covers them, so no letter shows beside it.
  '[&>*:not(:first-child)]:transition-opacity [&>*:not(:first-child)]:duration-(--motion-enter-duration) [&>*:not(:first-child)]:ease-(--motion-enter-easing) group-data-[state=collapsed]/sidebar:[&>*:not(:first-child)]:opacity-0 group-data-[state=collapsed]/sidebar:[&>*:not(:first-child)]:duration-(--motion-exit-duration) group-data-[state=collapsed]/sidebar:[&>*:not(:first-child)]:ease-(--motion-exit-easing)',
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
 * The row's tooltip names it where its label doesn't show whole: in the
 * icon rail, where the label is covered, with `tooltip`, and while a long
 * label is cut short, with the cut text, such as a name over an email.
 * Elsewhere, and while the row's own menu is open, it doesn't open.
 */
function RowTooltip({ tooltip, row }: { tooltip?: ReactNode; row: ReactElement }) {
  // From where the rail's edge stops, so it opens beside the icon.
  const { rail } = use(SurfaceContext)
  const [element, setElement] = useState<HTMLElement | null>(null)
  const cut = useCut(element, rowLabels)
  const names = rail ? Boolean(tooltip) : cut.length > 0
  const menuOpen = useRowMenuOpen(element, names)
  return (
    <SwapTextTitleContext value={false}>
      <Tooltip disabled={!names || menuOpen}>
        {/* Its name holds the whole label already, covered or cut. */}
        <TooltipTrigger ref={setElement} render={undescribed(row)} />
        <TooltipContent side='end'>
          {rail ? tooltip : <CutLines lines={cut} />}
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

/** A large row's content: its picture glides back to the middle of the rail, where the icons above sit. */
const largeRowContentClassName = cn(
  'in-data-[slot=sidebar]:w-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding)-(var(--control-height-lg)-var(--control-height-sm)))] items-center',
  '[&>:first-child]:transition-transform [&>:first-child]:duration-(--motion-layout-duration) [&>:first-child]:ease-(--motion-layout-easing) motion-reduce:[&>:first-child]:transition-none',
  'group-data-[state=collapsed]/sidebar:[&>:first-child]:translate-x-[calc(var(--dir)*(var(--control-height)-var(--control-height-lg))/2)]',
)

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
        'in-data-[slot=sidebar]:end-auto in-data-[slot=sidebar]:start-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding)-var(--control-height-xs)-(var(--control-height)-var(--control-height-xs))/2)]',
        'opacity-0 group-hover/sidebar-item:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100',
        hiddenInRail,
        className,
      )}
      {...props}
      data-sidebar-menu-action=''
    />
  )
}

/**
 * A row that opens to show more rows, by the disclosure pattern: its
 * chevron turns down as they open on the Collapsible's height. In the rail
 * its rows fold away, and pressing it opens the sidebar and the section.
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
  const { collapsed } = use(SurfaceContext)
  const sidebar = use(SidebarContext)
  const [open, setOpen] = useControllable(openProp, defaultOpen, onOpenChange)
  return (
    <CollapsiblePrimitive
      render={<SidebarMenuItem className={className} />}
      // In the rail its rows are folded away, so it reads as closed, and
      // opens again as it was when the sidebar does.
      open={collapsed ? false : open}
      onOpenChange={(next, details) => {
        // In the rail, it shows what's inside: the sidebar opens, and the
        // section with it, never closing what the rail only folded away.
        if (collapsed) {
          sidebar?.setOpen(true)
          if (!next) {
            details.cancel()
            return
          }
        }
        setOpen(next, details)
      }}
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
  /** Its name in the rail, usually its label. */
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
        // While it hides the current page, closed or in the rail, it shows that page's sunk fill.
        'not-data-open:group-has-[[aria-current=page]]/sidebar-item:bg-(--sunk) not-data-open:group-has-[[aria-current=page]]/sidebar-item:text-sidebar-foreground group-data-[state=collapsed]/sidebar:group-has-[[aria-current=page]]/sidebar-item:bg-(--sunk) group-data-[state=collapsed]/sidebar:group-has-[[aria-current=page]]/sidebar-item:text-sidebar-foreground',
        // Its icon takes full ink with it.
        'not-data-open:group-has-[[aria-current=page]]/sidebar-item:[&>span>svg:first-child]:text-sidebar-foreground group-data-[state=collapsed]/sidebar:group-has-[[aria-current=page]]/sidebar-item:[&>span>svg:first-child]:text-sidebar-foreground',
        // Under forced colours, it takes the current page's highlight while it hides that page, closed or in the rail.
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
 * its label. They fold away in the rail.
 */
function SidebarMenuSub({ className, children, ...props }: ComponentProps<'ul'>) {
  const ref = useRef<HTMLUListElement>(null)

  // Its height in px, which the rail can fold from: ui-sdk leaves an open
  // panel at `auto`, which CSS can't move. Rows that come and go move it too.
  useEffect(() => {
    const list = ref.current
    const panel = list?.parentElement
    if (!list || !panel) return
    let last = -1
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0].blockSize
      if (Math.abs(height - last) < 0.5) return
      last = height
      panel.style.setProperty('--sidebar-menu-sub-height', `${height}px`)
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

  return (
    <CollapsiblePanelPrimitive
      // Kept while closed, so its section knows when it holds the current page.
      keepMounted
      data-sidebar-menu-sub=''
      // Clipped down the page only, so a focus ring inside keeps its sides.
      className={cn(
        collapseClassName,
        'overflow-y-clip [--collapse-height:var(--sidebar-menu-sub-height,var(--collapsible-panel-height))]',
        'group-data-[state=collapsed]/sidebar:invisible group-data-[state=collapsed]/sidebar:h-0 group-data-[state=collapsed]/sidebar:transition-[height,visibility] group-data-[state=collapsed]/sidebar:duration-(--motion-layout-duration) group-data-[state=collapsed]/sidebar:ease-(--motion-layout-easing) group-data-[state=collapsed]/sidebar:*:opacity-0 group-data-[state=collapsed]/sidebar:*:duration-(--motion-exit-duration) group-data-[state=collapsed]/sidebar:*:ease-(--motion-exit-easing) motion-reduce:group-data-[state=collapsed]/sidebar:transition-none',
      )}
    >
      <ul
        ref={ref}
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
      <span
        className={cn(
          rowContentClassName,
          // A sub-row's content: the row's width, less its indent.
          'w-full in-data-[slot=sidebar]:w-[calc(var(--sidebar-width,16rem)-1px-2*var(--control-padding)-(var(--control-height)-1rem)-1.5rem)]',
        )}
      >
        {children}
      </span>
    </ButtonPrimitive>
  )
  return <RowTooltip tooltip={tooltip} row={row} />
}

/** The icon rail's width: a row's height, a gutter either side and the sidebar's border. */
// A menu's or a popover's trigger while it is open, never a section that has expanded.
const OPEN_POPUP = '[aria-haspopup][aria-expanded=true]'

const railVariable =
  '[--sidebar-rail:var(--sidebar-width-icon,calc(var(--control-height)+2*var(--control-padding)+1px))]'

type SidebarCollapsible = 'icon' | 'offcanvas'

/**
 * `sidebar` draws its edge; `inset` leaves it out, for a page that sits
 * beside it as a card, and keeps a gutter for the card when it's out of sight.
 */
type SidebarVariant = 'sidebar' | 'inset'

type Peek = 'off' | 'open' | 'closing'

/**
 * The sidebar beside the page, which docks to `side`. Collapsed, `icon`
 * narrows it to its icons, its rows named by tooltips; `offcanvas` slides it
 * away, and resting the pointer on the screen's edge brings it back over the
 * page for a moment. Either way the page beside it moves on `layout`. On a
 * phone it is a Drawer from the same side.
 */
function Sidebar({
  side = 'start',
  collapsible = 'icon',
  variant = 'sidebar',
  'aria-label': label = 'Main',
  className,
  children,
  ...props
}: ComponentProps<'nav'> & {
  /** The edge it docks to: `start` and `end` follow the text direction. */
  side?: SidebarSide
  /** How it collapses: to its icons, or out of sight. */
  collapsible?: SidebarCollapsible
  /** Whether it draws its edge, or leaves it out for a page set beside it as a card. */
  variant?: SidebarVariant
}) {
  const { open, id, sheet } = useSidebar()
  const icon = collapsible === 'icon'
  const gapRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  // An icon rail takes its own width only once the edge has reached it, and
  // the sidebar's whole width as soon as it opens, so nothing inside is laid
  // out again while the edge moves: the panel is clipped to the edge instead.
  const [rail, setRail] = useState(!open)
  const [wasOpen, setWasOpen] = useState(open)
  // Offcanvas, collapsed: whether it peeks over the page.
  const [peek, setPeek] = useState<Peek>('off')
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setRail(false)
      setPeek('off')
    }
  }
  // Never a rail while open, whatever an earlier collapse left behind.
  const railed = icon && !open && rail

  useEffect(() => {
    const gap = gapRef.current
    if (open || !icon || !gap || rail) return
    let current = true
    void transitionsSettled(gap, { property: 'width' }).then(() => {
      if (current) setRail(true)
    })
    return () => {
      current = false
    }
  }, [open, icon, rail])

  const peeking = usePeek({
    enabled: !icon && !open,
    peek,
    setPeek,
    panelRef,
    id,
  })
  // Slid away, or sliding: it still catches the pointer, which turns it back.
  const away = !icon && !open && peek !== 'open'
  const hidden = !icon && !open && peek === 'off'

  return (
    <>
      {/* The page's room for it, which moves on `layout` as it collapses. */}
      <div
        ref={gapRef}
        aria-hidden
        data-slot='sidebar-gap'
        data-state={open ? 'expanded' : 'collapsed'}
        data-side={side}
        data-collapsible={collapsible}
        data-variant={variant}
        className={cn(
          dockGapClassName,
          '[--dock-width:var(--sidebar-width,16rem)] data-[collapsible=icon]:data-[state=collapsed]:w-(--sidebar-rail)',
          // Inset, out of sight: the page, a card, keeps the sidebar's gutter from the edge.
          'data-[variant=inset]:data-[collapsible=offcanvas]:data-[state=collapsed]:w-(--control-padding)',
          // An icon rail's edge is the gap's; an offcanvas panel draws its own.
          'data-[collapsible=icon]:bg-sidebar data-[variant=sidebar]:data-[collapsible=icon]:data-[side=end]:border-s border-line data-[variant=sidebar]:data-[collapsible=icon]:data-[side=start]:border-e forced-colors:border-[CanvasText]',
          railVariable,
        )}
      />
      {!icon && !open ? (
        <div
          aria-hidden
          data-slot='sidebar-edge'
          data-side={side}
          className='absolute inset-y-0 z-20 hidden w-2 data-[side=end]:end-(--sidebar-edge-inset,0px) data-[side=start]:start-0 @3xl/dock:block'
          style={{
            ['--sidebar-edge-inset' as string]: `${peeking.scrollbar}px`,
          }}
          {...peeking.edge}
        />
      ) : null}
      <div
        ref={panelRef}
        data-slot='sidebar'
        data-state={open ? 'expanded' : 'collapsed'}
        data-side={side}
        data-collapsible={collapsible}
        data-variant={variant}
        data-rail={railed ? '' : undefined}
        data-peek={peek === 'off' ? undefined : peek}
        data-hidden={away ? '' : undefined}
        inert={hidden}
        className={cn(
          dockPanelClassName,
          'bg-sidebar [--dock-width:var(--sidebar-width,16rem)]',
          railVariable,
          // Icon: as wide as its gap, inside the gap's border, clipped to the moving edge, on the side `--dir` says.
          'data-[collapsible=icon]:w-[calc(var(--sidebar-width,16rem)-1px)] data-[collapsible=icon]:data-rail:w-[calc(var(--sidebar-rail)-1px)]',
          'data-[collapsible=icon]:[clip-path:inset(0)] data-[collapsible=icon]:transition-[clip-path] data-[collapsible=icon]:duration-(--motion-layout-duration) data-[collapsible=icon]:ease-(--motion-layout-easing) data-[collapsible=icon]:data-rail:transition-none motion-reduce:data-[collapsible=icon]:transition-none',
          'data-[collapsible=icon]:data-[state=collapsed]:data-[side=start]:[clip-path:inset(0_calc((100%-var(--sidebar-rail)+1px)*(1+var(--dir))/2)_0_calc((100%-var(--sidebar-rail)+1px)*(1-var(--dir))/2))] data-[collapsible=icon]:data-[state=collapsed]:data-[side=end]:[clip-path:inset(0_calc((100%-var(--sidebar-rail)+1px)*(1-var(--dir))/2)_0_calc((100%-var(--sidebar-rail)+1px)*(1+var(--dir))/2))]',
          // Offcanvas: it draws its own edge, and moves with the page on `layout`; it peeks in on `enter` and away on `exit`. Inset, it draws one only while it peeks over the page.
          'data-[variant=sidebar]:data-[collapsible=offcanvas]:data-[side=end]:border-s border-line data-[variant=sidebar]:data-[collapsible=offcanvas]:data-[side=start]:border-e data-peek:data-[side=end]:border-s data-peek:data-[side=start]:border-e',
          'data-[collapsible=offcanvas]:transition-[box-shadow,translate] data-[collapsible=offcanvas]:data-hidden:transition-[box-shadow,translate,visibility] data-[collapsible=offcanvas]:duration-(--motion-layout-duration) data-[collapsible=offcanvas]:ease-[var(--motion-layout-fade-easing),var(--motion-layout-easing)] data-[peek=closing]:duration-(--motion-exit-duration) data-[peek=closing]:ease-[var(--motion-exit-fade-easing),var(--motion-exit-easing)] data-[peek=open]:duration-(--motion-enter-duration) data-[peek=open]:ease-[var(--motion-enter-fade-easing),var(--motion-enter-easing)] data-peek:shadow-xl motion-reduce:data-[collapsible=offcanvas]:transition-[box-shadow] motion-reduce:data-[collapsible=offcanvas]:data-hidden:transition-[box-shadow]',
          className,
        )}
        {...peeking.panel}
      >
        <SidebarSurface
          id={sheet ? undefined : id}
          collapsed={icon && !open}
          rail={railed}
          aria-label={label}
          {...props}
        >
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
 * An offcanvas sidebar's peek: resting the pointer on the screen's edge for
 * 200ms brings it over the page, and it slides away once the pointer leaves
 * it, unless a menu inside is open or the keyboard is working in it. A pointer
 * back before it has gone turns it round at once. Escape sends it away.
 */
function usePeek({
  enabled,
  peek,
  setPeek,
  panelRef,
  id,
}: {
  enabled: boolean
  peek: Peek
  setPeek: (update: Peek | ((now: Peek) => Peek)) => void
  panelRef: RefObject<HTMLDivElement | null>
  id: string
}) {
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  // The pointer is over the panel: it stays.
  const inside = useRef(false)
  const [scrollbar, setScrollbar] = useState(0)

  const clearTimers = () => {
    clearTimeout(openTimer.current)
    clearTimeout(closeTimer.current)
  }
  const trigger = () => dockTrigger(id)

  const close = () => {
    clearTimers()
    const panel = panelRef.current
    if (!panel) return
    if (panel.querySelector(OPEN_POPUP) || panel.querySelector(':focus-visible')) return
    // A row pressed inside it holds focus, which would fall to the page once it hides.
    if (panel.contains(document.activeElement)) trigger()?.focus({ preventScroll: true })
    setPeek((now) => (now === 'open' ? 'closing' : now))
  }
  const scheduleClose = () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(close, GLIDE_GROUP_CLOSE_DELAY)
  }

  // Once it has slid away, it is gone.
  useEffect(() => {
    const panel = panelRef.current
    if (peek !== 'closing' || !panel) return
    let current = true
    void transitionsSettled(panel, { property: 'translate' }).then(() => {
      if (current) setPeek((now) => (now === 'closing' ? 'off' : now))
    })
    return () => {
      current = false
    }
  }, [peek, panelRef, setPeek])

  // While it peeks: Escape sends it away, and a menu inside that closes with the pointer elsewhere lets it go.
  useEffect(() => {
    const panel = panelRef.current
    if (peek !== 'open' || !panel) return
    const menus = new MutationObserver(() => {
      if (!inside.current && !panel.querySelector(OPEN_POPUP)) scheduleClose()
    })
    menus.observe(panel, {
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-expanded'],
    })
    // A popup open above it takes Escape first.
    const unregister = shortcuts.register(
      'escape',
      () => {
        const focused = panel.contains(document.activeElement)
        setPeek('closing')
        if (focused) trigger()?.focus()
      },
      { layer: panel, allowInInput: true },
    )
    return () => {
      unregister()
      menus.disconnect()
    }
  })

  useEffect(() => clearTimers, [])

  // On the end edge, the strip sits inside the page's scrollbar, which stays in reach.
  useLayoutEffect(() => {
    const inset = panelRef.current?.parentElement?.querySelector<HTMLElement>(
      ':scope > [data-slot=sidebar-inset]',
    )
    if (!enabled || !inset) return
    const measure = () => setScrollbar(inset.offsetWidth - inset.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(inset)
    return () => observer.disconnect()
  }, [enabled, panelRef])

  return {
    scrollbar,
    edge: {
      onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
        if (!enabled || event.pointerType === 'touch') return
        clearTimeout(closeTimer.current)
        if (peek === 'open') return
        clearTimeout(openTimer.current)
        if (peek === 'closing') setPeek('open')
        else openTimer.current = setTimeout(() => setPeek('open'), HOVER_DELAY)
      },
      onPointerLeave: () => {
        clearTimeout(openTimer.current)
        if (peek === 'open' && !inside.current) scheduleClose()
      },
    },
    panel: {
      onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
        if (!enabled || event.pointerType === 'touch') return
        inside.current = true
        clearTimeout(closeTimer.current)
        if (peek === 'closing') setPeek('open')
      },
      onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.pointerType === 'touch') return
        inside.current = false
        if (enabled && peek === 'open') scheduleClose()
      },
    },
  }
}

/**
 * Opens and closes the sidebar, or the Drawer on a phone. Its tooltip shows
 * the shortcut, so with none it has no tooltip.
 */
function SidebarTrigger({
  className,
  onClick,
  ref,
  ...props
}: ComponentProps<typeof Button>) {
  const dock = useSidebar()
  const { open, sheet } = dock
  const trigger = useDockTrigger(dock, { onClick, ref })
  const label = sheet ? 'Open sidebar' : open ? 'Collapse sidebar' : 'Expand sidebar'
  return (
    <Tooltip disabled={!dock.shortcut}>
      <TooltipTrigger
        render={
          <Button
            data-sidebar-trigger=''
            variant='faint'
            size='icon-sm'
            aria-label={label}
            {...trigger}
            className={cn(
              // The page may load as wide as a phone's, which the provider learns only once it is measured: its expanded look lands at once, never fading on load.
              'not-data-mounted:transition-none',
              // A docked sidebar stays expanded: that is where it is, not a press, so the button keeps its rest look and tints only under the pointer.
              'aria-expanded:bg-transparent aria-expanded:text-muted-foreground aria-expanded:hover:bg-hover aria-expanded:hover:text-foreground',
              className,
            )}
            {...props}
          />
        }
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
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {dock.shortcut ? (
          <TooltipShortcut>
            <KbdGroup keys={dock.shortcut} />
          </TooltipShortcut>
        ) : null}
      </TooltipContent>
    </Tooltip>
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
  type SidebarCollapsible,
  type SidebarSide,
  type SidebarVariant,
}
