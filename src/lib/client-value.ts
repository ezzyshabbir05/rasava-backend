import { useSyncExternalStore } from 'react'

const noChange = () => () => {}

/**
 * A value only the browser knows and that doesn't change while the page is
 * open, such as its locale or whether it has an eye dropper: `onServer` while
 * the server renders and the page hydrates, then `read()`, so hydration never
 * fails where the two differ.
 */
export function useClientValue<T>(read: () => T, onServer: T): T {
  return useSyncExternalStore(noChange, read, () => onServer)
}
