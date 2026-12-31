'use client'

import { useClientValue } from '@/lib/client-value'
import { browserLocale, browserTimeZone, today } from '@/lib/dates'
import {
  createContext,
  use,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react'

/** The moment a `ClockProvider` fixes; null where the real clock runs. */
const FixedNow = createContext<number | null>(null)

/** Fixes the time every part inside it reads, for a sample or a page drawn for one moment. It doesn't tick. */
export function ClockProvider({
  now,
  children,
}: {
  /** The moment, in epoch ms. */
  now: number
  children: ReactNode
}): ReactElement {
  return <FixedNow value={now}>{children}</FixedNow>
}

/** Today in `timeZone`; null while the server renders, which can't know the visitor's day. */
export function useToday(timeZone?: string): string | null {
  const fixed = use(FixedNow)
  return useClientValue<string | null>(() => today(timeZone, fixed ?? undefined), null)
}

/*
 * The time now, a minute at a time, shared by everything that shows how long
 * ago something was. On the server, and before hydration, there is none, so a
 * time is never written twice.
 */
let minute = 0

const watchNothing = () => () => {}

function watchMinutes(change: () => void) {
  const tick = () => {
    minute = Date.now()
    change()
  }
  tick()
  const timer = setInterval(tick, 60_000)
  return () => clearInterval(timer)
}

/** The time now in epoch ms, a minute at a time; null while the server renders, which can't know it. */
export function useNow(): number | null {
  const fixed = use(FixedNow)
  return useSyncExternalStore(
    // A fixed moment has nothing to wait for.
    fixed === null ? watchMinutes : watchNothing,
    () => fixed ?? (minute || null),
    () => null,
  )
}

/**
 * The locale a field uses: the one given, else the browser's. The server
 * can't know the browser's, so it renders en-US and the field moves to the
 * visitor's right after hydration, keeping its value, rather than failing
 * to hydrate where their clock or date order differs.
 */
export function useLocale(locale: string | undefined): string {
  const browser = useClientValue(browserLocale, 'en-US')
  return locale ?? browser
}

/**
 * The time zone instants are written in: the one given, else the browser's.
 * The server can't know the browser's, so it writes UTC and the browser
 * moves to the visitor's own right after hydration, as `useLocale` does.
 */
export function useTimeZone(timeZone: string | undefined): string {
  const browser = useClientValue(browserTimeZone, 'UTC')
  return timeZone ?? browser
}
