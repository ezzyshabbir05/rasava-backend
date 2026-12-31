'use client'

import { useCallback, useLayoutEffect, useRef, useState } from 'react'

/**
 * Whether `details` is a change its handler called off, after `cancel()`:
 * ui-sdk's change details, whose `canceled` turns true.
 */
export function isCanceled(details: unknown): boolean {
  return (
    typeof details === 'object' &&
    details !== null &&
    'canceled' in details &&
    details.canceled === true
  )
}

/**
 * A value a user may control: theirs when they pass one, kept here when they
 * don't. Setting it tells `onChange` with whatever follows the value, such as
 * ui-sdk's change details, and keeps it here only when it isn't theirs and
 * `onChange` didn't cancel it. Setting the value it already has does nothing.
 * The setter stays the same until the value or `onChange` changes, so a
 * context that holds it doesn't change when its provider renders again.
 *
 * `update`, the third, changes the value as it is by then, not as it was when
 * the action began, for one that settles later: two that settle together
 * both count.
 */
export function useControllable<T, Rest extends unknown[] = []>(
  value: T | undefined,
  initial: T,
  onChange: ((value: T, ...rest: Rest) => void) | undefined,
) {
  const [own, setOwn] = useState(initial)
  const controlled = value !== undefined
  const current = controlled ? value : own
  const set = useCallback(
    (next: T, ...rest: Rest) => {
      if (Object.is(next, current)) return
      onChange?.(next, ...rest)
      if (!controlled && !isCanceled(rest[0])) setOwn(next)
    },
    [current, controlled, onChange],
  )

  const latest = useRef({ value: current, onChange })
  useLayoutEffect(() => {
    latest.current = { value: current, onChange }
  })
  const update = useCallback(
    (change: (value: T) => T, ...rest: Rest) => {
      const { value: was, onChange: tell } = latest.current
      const next = change(was)
      if (Object.is(next, was)) return
      tell?.(next, ...rest)
      if (isCanceled(rest[0])) return
      latest.current = { value: next, onChange: tell }
      if (!controlled) setOwn(next)
    },
    [controlled],
  )

  return [current, set, update] as const
}
