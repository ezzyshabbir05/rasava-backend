import { type Virtualizer, type VirtualItem } from '@ui-sdk/core'
import {
  type DependencyList,
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react'

/*
 * A long list that draws only the rows in view, on ui-sdk's virtualizer:
 * the Filter list's rows, the Emoji picker's and the Data grid's share it.
 */

const NO_ITEMS: readonly VirtualItem[] = []

/** What `start` hands over: the virtualizer, the box that scrolls it, and what else runs while it is connected. */
type VirtualStart = {
  virtualizer: Virtualizer
  scroller: HTMLElement
  /** Runs once it is connected; returns what stops it. */
  connected?: () => (() => void) | void
}

/**
 * Connects the virtualizer `start` makes, again whenever `deps` change, and
 * returns it with the rows to draw, those under `count` only: a list that
 * just shrank may still hold rows past its end until the virtualizer
 * catches up. Before it connects, such as on the server, it has none.
 */
function useVirtualRows(
  start: () => VirtualStart | null,
  deps: DependencyList,
  count: number,
) {
  const [virtual, setVirtual] = useState<Virtualizer | null>(null)
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- the caller names what restarts it
  useLayoutEffect(() => {
    const made = start()
    if (!made) return
    const stops = [made.virtualizer.connect(made.scroller)]
    const also = made.connected?.()
    if (also) stops.push(also)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the rows come from the virtualizer, which exists only once its box does
    setVirtual(made.virtualizer)
    return () => {
      for (const stop of stops) stop()
      setVirtual(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller names what restarts it
  }, deps)
  const subscribe = useCallback(
    (listener: () => void) => virtual?.subscribe(listener) ?? (() => {}),
    [virtual],
  )
  const snapshot = useCallback(() => virtual?.items() ?? NO_ITEMS, [virtual])
  const items = useSyncExternalStore(subscribe, snapshot, snapshot).filter(
    (item) => item.index < count,
  )
  return { virtual, items }
}

/**
 * A length CSS variable on `element`, such as a row's height, in px:
 * `rem` counts from the root's font size. `fallback` for any other unit.
 */
function cssLengthPx(element: Element, name: string, fallback: number) {
  const value = getComputedStyle(element).getPropertyValue(name).trim()
  const number = Number.parseFloat(value)
  if (Number.isNaN(number)) return fallback
  if (value.endsWith('px')) return number
  if (value.endsWith('rem'))
    return (
      number *
      (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16)
    )
  return fallback
}

export { cssLengthPx, useVirtualRows }
export type { VirtualStart }
