import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'

/*
 * Whether there is room. The screen: wider than a phone, 40rem, Tailwind's
 * `sm`; below it a Date picker shows one month and a User menu opens as a
 * bottom sheet. Rendered on the server as roomy, since most first loads are
 * on a desk. A container: narrower than a width in rem, for a part whose
 * container query lays it out and whose behaviour has to follow, such as
 * the Sidebar's Drawer and the AI chat popup's window that fills its
 * container. The pointer: a mouse or a trackpad, or a finger, for a part
 * that behaves differently under one, such as the Drawer's body.
 */

const ROOMY = '(min-width: 40rem)'

function watchRoom(change: () => void) {
  const query = window.matchMedia(ROOMY)
  query.addEventListener('change', change)
  return () => query.removeEventListener('change', change)
}

function isRoomy() {
  return window.matchMedia(ROOMY).matches
}

const MOUSE = '(hover: hover) and (pointer: fine)'

function watchMouse(change: () => void) {
  const query = window.matchMedia(MOUSE)
  query.addEventListener('change', change)
  return () => query.removeEventListener('change', change)
}

function pointsWithMouse() {
  return window.matchMedia(MOUSE).matches
}

/** True when the device's main pointer is a mouse or a trackpad. False on the server. */
export function usePointsWithMouse(): boolean {
  return useSyncExternalStore(watchMouse, pointsWithMouse, () => false)
}

/** True on a screen wider than a phone, and on the server. */
export function useRoomy(): boolean {
  return useSyncExternalStore(watchRoom, isRoomy, () => true)
}

/** Whether a box `width` px wide is narrower than `rem` rem, at a root font size of `rootFontSize` px, as a container query in rem reads it. */
export function narrowerThan(width: number, rem: number, rootFontSize: number): boolean {
  return width < rem * rootFontSize
}

/**
 * Whether `element` is narrower than `rem` rem, followed as it resizes and
 * read before the first paint. False until there is an element. What the
 * first reading changes lands at once: a page that loads narrow doesn't fade
 * from the wide layout into its own.
 */
export function useNarrowerThan(element: HTMLElement | null, rem: number): boolean {
  const [narrow, setNarrow] = useState(false)
  const firstReading = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!element) return
    let first = true
    const measure = () => {
      const rootFontSize = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      )
      // Its own width, as a container query reads it, whatever scale it is drawn at.
      const next = narrowerThan(element.offsetWidth, rem, rootFontSize)
      if (first && next) firstReading.current = element
      first = false
      setNarrow(next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, rem])
  useLayoutEffect(() => {
    const element = firstReading.current
    if (!element || !narrow) return
    firstReading.current = null
    // Reading the animations styles the new layout, which starts its transitions: each ends where it lands.
    for (const animation of element.getAnimations?.({ subtree: true }) ?? [])
      if (animation instanceof CSSTransition) animation.finish()
  }, [narrow])
  return narrow
}
