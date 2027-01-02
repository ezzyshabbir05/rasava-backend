import { focusLost, reachable } from '@/lib/focus-lost'
import { markMounted, mergeRefs } from '@/lib/refs'
import { narrowerThan, useNarrowerThan } from '@/lib/roomy'
import { type Ref, useCallback, useId, useMemo, useState } from 'react'

/*
 * A panel fixed at one edge of a box, beside the page. On a wide box it stays
 * docked open at its full width. Under 48rem the panel is a Drawer from the
 * same side, which the component draws. The box is a container named `dock`,
 * so a dock inside another dock's page reads its own box.
 */

type DockSide = 'start' | 'end'

/** Under this width, in rem, a dock's box is a phone's screen: the panel is a Drawer. */
const SHEET_BELOW_REM = 48

interface Dock {
  /** Whether the box is as narrow as a phone, so the panel is a Drawer. */
  sheet: boolean
  sheetOpen: boolean
  setSheetOpen: (open: boolean) => void
  /** Opens or closes the mobile Drawer. */
  toggle: () => void
  /** The panel's id, for its triggers' `aria-controls`. */
  id: string
}

/** Whether a box `width` px wide, with `rem` px to a rem, is a phone's screen. */
function showsSheet(width: number, rem: number) {
  return narrowerThan(width, SHEET_BELOW_REM, rem)
}

/**
 * Holds whether the mobile Drawer is open for the dock in `box`.
 */
function useDock({ box }: { box: HTMLElement | null }): Dock {
  // Before the first paint: the container query has already hidden the
  // docked panel on a phone, and this only decides what its triggers open.
  const sheet = useNarrowerThan(box, SHEET_BELOW_REM)
  const [sheetOpen, setSheetOpen] = useState(false)
  if (!sheet && sheetOpen) setSheetOpen(false)
  const id = useId()

  const toggle = useCallback(() => {
    if (sheet) setSheetOpen((prev) => !prev)
  }, [sheet])

  return useMemo(
    () => ({ sheet, sheetOpen, setSheetOpen, toggle, id }),
    [sheet, sheetOpen, toggle, id],
  )
}

/**
 * What a button that opens and closes the mobile Drawer spreads on itself.
 */
function useDockTrigger<Event extends { defaultPrevented: boolean }, Details>(
  dock: Pick<Dock, 'sheet' | 'sheetOpen' | 'toggle' | 'id'>,
  {
    onClick,
    ref,
  }: {
    onClick: ((event: Event, details: Details) => void) | undefined
    ref: Ref<HTMLButtonElement> | undefined
  },
) {
  const triggerRef = useMemo(
    () => mergeRefs<HTMLButtonElement>(markMounted, ref),
    [ref],
  )
  return {
    'aria-expanded': dock.sheet ? dock.sheetOpen : false,
    'aria-controls': dock.id,
    ref: triggerRef,
    onClick: (event: Event, details: Details) => {
      onClick?.(event, details)
      if (event.defaultPrevented) return
      dock.toggle()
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

/**
 * The box a dock sits in: a row, clipped, and the container its parts read.
 */
const dockBoxClassName =
  '@container relative isolate flex min-w-0 overflow-clip [container-name:dock]'

/**
 * The page's room for the docked panel; hidden on a phone's box.
 */
const dockGapClassName =
  'hidden w-(--dock-width,20rem) shrink-0 data-[side=end]:order-last @3xl/dock:block'

/**
 * The docked panel over its gap at `data-side`; hidden on a phone's box.
 */
const dockPanelClassName =
  'absolute inset-y-0 z-30 hidden w-(--dock-width,20rem) data-[side=end]:end-0 data-[side=start]:start-0 @3xl/dock:flex'

export type { Dock, DockSide }
export {
  dockBoxClassName,
  dockGapClassName,
  dockPanelClassName,
  showsSheet,
  useDock,
  useDockTrigger,
}
