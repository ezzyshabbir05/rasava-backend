import { useControllable } from '@/lib/controllable'
import { focusLost, reachable } from '@/lib/focus-lost'
import { useAriaKeyshortcuts, useShortcut } from '@/lib/keys'
import { markMounted, mergeRefs } from '@/lib/refs'
import { narrowerThan, useNarrowerThan } from '@/lib/roomy'
import { type Ref, useCallback, useId, useMemo, useState } from 'react'

/*
 * A panel docked at one edge of a box, beside the page, which it pushes
 * aside: the Sidebar, and the AI chat side panel. On a wide box a gap in
 * the row holds the panel's room and moves its width on `layout`, while the
 * panel lies over the gap at its full width and slides with the gap's edge,
 * so nothing inside it is laid out again while it moves. Under 48rem the
 * panel is a Drawer from the same side, which the component draws. The box
 * is a container named `dock`, so a dock inside another dock's page reads
 * its own box.
 */

type DockSide = 'start' | 'end'

/** Under this width, in rem, a dock's box is a phone's screen: the panel is a Drawer. */
const SHEET_BELOW_REM = 48

interface Dock {
  /** Whether the panel is docked open beside the page, on a wide box. */
  open: boolean
  setOpen: (open: boolean) => void
  /** Whether the box is as narrow as a phone, so the panel is a Drawer. */
  sheet: boolean
  sheetOpen: boolean
  setSheetOpen: (open: boolean) => void
  /** Opens or closes whichever the box shows: the docked panel or the Drawer. */
  toggle: () => void
  /** The panel's id, for its triggers' `aria-controls`. */
  id: string
  shortcut: string | null
}

/** Whether a box `width` px wide, with `rem` px to a rem, is a phone's screen. */
function showsSheet(width: number, rem: number) {
  return narrowerThan(width, SHEET_BELOW_REM, rem)
}

/**
 * Holds whether the panel is open, docked and as a Drawer, for the dock in
 * `box`. `shortcut` toggles whichever shows from anywhere in the box, or
 * nothing when null.
 */
function useDock({
  open: openProp,
  defaultOpen,
  onOpenChange,
  shortcut,
  box,
}: {
  open: boolean | undefined
  defaultOpen: boolean
  onOpenChange: ((open: boolean) => void) | undefined
  shortcut: string | null
  box: HTMLElement | null
}): Dock {
  const [open, setOpen] = useControllable(openProp, defaultOpen, onOpenChange)
  // Before the first paint: the container query has already hidden the
  // docked panel on a phone, and this only decides what its triggers open.
  const sheet = useNarrowerThan(box, SHEET_BELOW_REM)
  const [sheetOpen, setSheetOpen] = useState(false)
  if (!sheet && sheetOpen) setSheetOpen(false)
  const id = useId()

  const toggle = useCallback(() => {
    if (sheet) setSheetOpen(!sheetOpen)
    else setOpen(!open)
  }, [sheet, sheetOpen, open, setOpen])

  useShortcut(shortcut, toggle, box)

  // The same object until something in it changes: a provider hands it to
  // everything inside, and a new one on its own mount, when `box` arrives,
  // would send the whole page back through React before it hydrates.
  return useMemo(
    () => ({ open, setOpen, sheet, sheetOpen, setSheetOpen, toggle, id, shortcut }),
    [open, setOpen, sheet, sheetOpen, toggle, id, shortcut],
  )
}

/**
 * What a button that opens and closes the dock spreads on itself: whether
 * the panel it controls is open, docked or as a Drawer, its id, the
 * shortcut as `aria-keyshortcuts`, `data-mounted` once it is on the page
 * (so a look it learns on load lands with `not-data-mounted:transition-none`),
 * and a press that toggles unless the caller's `onClick` prevented it.
 */
function useDockTrigger<Event extends { defaultPrevented: boolean }, Details>(
  dock: Pick<Dock, 'open' | 'sheet' | 'sheetOpen' | 'toggle' | 'id' | 'shortcut'>,
  {
    onClick,
    ref,
  }: {
    onClick: ((event: Event, details: Details) => void) | undefined
    ref: Ref<HTMLButtonElement> | undefined
  },
) {
  const ariaKeys = useAriaKeyshortcuts(dock.shortcut)
  const triggerRef = useMemo(
    () => mergeRefs<HTMLButtonElement>(markMounted, ariaKeys, ref),
    [ariaKeys, ref],
  )
  return {
    'aria-expanded': dock.sheet ? dock.sheetOpen : dock.open,
    'aria-controls': dock.id,
    ref: triggerRef,
    onClick: (event: Event, details: Details) => {
      onClick?.(event, details)
      if (event.defaultPrevented) return
      dock.toggle()
      // A trigger the change hides, such as one inside the panel it closes, hands focus to the one that shows instead.
      const pressed = document.activeElement
      if (
        !(pressed instanceof HTMLElement) ||
        pressed.getAttribute('aria-controls') !== dock.id
      )
        return
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (focusLost(pressed)) shownDockTrigger(dock.id, pressed)?.focus()
        }),
      )
    },
  }
}

/** A button that controls the dock with this `id` and can take focus now, other than `except`. */
function shownDockTrigger(id: string, except: HTMLElement) {
  return [
    ...document.querySelectorAll<HTMLElement>(`[aria-controls="${CSS.escape(id)}"]`),
  ].find((each) => each !== except && reachable(each))
}

/** The first button that controls the dock with this `id`, where focus goes back when the panel closes with focus inside. */
function dockTrigger(id: string) {
  return document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(id)}"]`)
}

/**
 * The box a dock sits in: a row, clipped, and the container its parts read.
 * It clips without scrolling, so focus moved into a panel still sliding in
 * can't scroll the box to it, which would show the panel at once.
 */
const dockBoxClassName =
  '@container relative isolate flex min-w-0 overflow-clip [container-name:dock]'

/**
 * The page's room for the panel, `--dock-width` wide while `data-state` is
 * `expanded` and none while `collapsed`, moving on `layout`. It takes
 * `data-side` and `aria-hidden`; on a phone's box it is gone.
 */
const dockGapClassName =
  'hidden w-(--dock-width,20rem) shrink-0 transition-[width] duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-[side=end]:order-last data-[state=collapsed]:w-0 motion-reduce:transition-none @3xl/dock:block'

/**
 * The panel, `--dock-width` wide, over its gap at `data-side`. With
 * `data-hidden` it slides out past its edge on `layout`, as the gap closes,
 * and is invisible once out, so a change of direction never sweeps it across
 * the page. It shows again at once, so focus can move in as it opens.
 */
const dockPanelClassName =
  'absolute inset-y-0 z-30 hidden w-(--dock-width,20rem) transition-[translate] duration-(--motion-layout-duration) ease-(--motion-layout-easing) data-[side=end]:end-0 data-[side=start]:start-0 motion-reduce:transition-none @3xl/dock:flex data-hidden:invisible data-hidden:transition-[translate,visibility] motion-reduce:data-hidden:transition-none data-hidden:data-[side=end]:translate-x-[calc(var(--dir)*100%)] data-hidden:data-[side=start]:translate-x-[calc(var(--dir)*-100%)]'

export type { Dock, DockSide }
export {
  dockBoxClassName,
  dockGapClassName,
  dockPanelClassName,
  dockTrigger,
  showsSheet,
  useDock,
  useDockTrigger,
}
