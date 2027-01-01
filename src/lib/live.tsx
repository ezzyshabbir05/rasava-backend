'use client'

import { useClientValue } from '@/lib/client-value'
import { type ComponentProps, useEffect, useState } from 'react'

import { cn } from '@/lib/utils'

/*
 * What shows that something is live, and the time it keeps. The pulse is a
 * loop that runs while a value is live, timed by `layout` at an even pace
 * (motion rule 8). The clock is the page's own time as a Web Animation
 * plays it, so a live chart's scroll and the rows stamped by it keep step
 * when a script slows the page's animations.
 */

/**
 * The clock's animation, made once for the page; the wall's time at its
 * start; and how far the wall's time was ahead of the page's own, which
 * only a device that slept, or a wall clock set, changes.
 */
let clock: { animation: Animation; epoch: number; wall: number } | null = null

/** How far the wall's time is ahead of the page's own, which animations run on. */
const wallAhead = () => Date.now() - performance.now()

function pageClock() {
  if (clock && clock.animation.playState !== 'idle') return clock
  const animation = document.documentElement.animate([], {
    duration: Number.MAX_SAFE_INTEGER,
  })
  // Started on the page's time now, not on the next frame as a pending animation starts, which
  // can come long after on a busy page and leave the clock behind what was timed from it before.
  const started = Number(document.timeline.currentTime ?? performance.now())
  animation.startTime = started
  const wall = wallAhead()
  clock = { animation, epoch: wall + started, wall }
  return clock
}

/**
 * The time now, in ms since 1970, as the page's clock keeps it: the same
 * as `Date.now()`, but slowed where a script slows the page's animations.
 * Rows a live chart shows are stamped
 * with `Date.now()` or with this. On the server, `Date.now()`.
 */
function liveNow(): number {
  if (typeof document === 'undefined') return Date.now()
  const now = pageClock()
  // A device that slept skips the wall's time ahead of the page's: the clock skips with it.
  const wall = wallAhead()
  if (Math.abs(wall - now.wall) > 1000) {
    now.epoch += wall - now.wall
    now.wall = wall
  }
  // An animation's time moves only when a frame is drawn, and a hidden page draws none, so the
  // clock runs on from the last frame at its own rate.
  const timeline = document.timeline.currentTime
  pace = paceOf(pace, timeline === null ? null : Number(timeline), performance.now())
  const read =
    now.epoch +
    Number(now.animation.currentTime ?? 0) +
    sinceFrame(pace, timeline === null ? null : Number(timeline), performance.now()) *
      now.animation.playbackRate
  // Between frames of a slowed page the time since the frame is only an estimate: never let a
  // frame take the clock back past what it has already read.
  last = read < last && last - read < 1000 ? last : read
  return last
}

/** The clock's last reading, so it never steps back. */
let last = 0

/**
 * How fast the page's time runs against `performance.now()`'s clock: 1,
 * unless a script slows the page's animations (CDP's
 * `Animation.setPlaybackRate`), which sets the page's time behind for good.
 * Measured from frames at least 250ms apart; `seen` is the last frame's
 * page time and when it was first read.
 */
type Pace = {
  rate: number
  from: { time: number; at: number }
  seen: { time: number; at: number }
}

const startPace: Pace = { rate: 1, from: { time: 0, at: 0 }, seen: { time: 0, at: 0 } }
let pace = startPace

/** The page's pace after a reading of its time (`null` on an inactive timeline) at `now`. */
function paceOf(previous: Pace, time: number | null, now: number): Pace {
  if (time === null || time === previous.seen.time) return previous
  const seen = { time, at: now }
  if (now - previous.from.at < 250) return { ...previous, seen }
  const measured = (time - previous.from.time) / (now - previous.from.at)
  // A frame's time is up to a frame late against `now`, so a rate near 1 is 1.
  const rate = Math.abs(measured - 1) < 0.1 ? 1 : measured
  return { rate, from: seen, seen }
}

/** Page time since the last frame, at a reading of the page's time at `now`. */
function sinceFrame(paced: Pace, time: number | null, now: number): number {
  if (time === null) return 0
  // At full speed the page's time is `performance.now()`'s, so this is exact.
  if (paced.rate === 1) return Math.max(0, now - time)
  return Math.max(0, (now - paced.seen.at) * paced.rate)
}

/** How fast the page's clock runs: 1, or slower where the page is slowed. */
function liveRate(): number {
  if (typeof document === 'undefined') return 1
  return pageClock().animation.playbackRate
}

/**
 * Calls `then` once `ms` have passed on the page's clock, so a wait slows
 * with the page, even when it is slowed part-way through it. Gives a function that
 * cancels it.
 */
function afterPageTime(ms: number, then: () => void): () => void {
  const wait = document.documentElement.animate([], {
    duration: Math.max(0, ms),
  })
  wait.playbackRate = liveRate()
  let cancelled = false
  wait.finished.then(
    () => {
      if (!cancelled) then()
    },
    // Cancelling it rejects `finished`.
    () => {},
  )
  return () => {
    cancelled = true
    wait.cancel()
  }
}

/** How long it has taken so far, in ms, a whole second at a time while it goes on: null with no timing, and on the server while it counts. */
function useElapsed(
  timing: { startedAt: number; endedAt: number | null } | undefined,
): number | null {
  const [now, setNow] = useState(() => liveNow())
  // The server's clock and the browser's never read the same time, so a time still counting shows once the page is hydrated.
  const hydrated = useClientValue(() => true, false)
  const elapsed = !timing
    ? null
    : timing.endedAt !== null
      ? timing.endedAt - timing.startedAt
      : hydrated
        ? Math.max(now, timing.startedAt) - timing.startedAt
        : null
  const live = timing !== undefined && timing.endedAt === null
  useEffect(() => {
    if (!live || elapsed === null) return
    // On the page's clock, at the next whole second of the time taken, so no second is skipped.
    return afterPageTime(1000 - (elapsed % 1000), () => setNow(liveNow()))
  }, [live, elapsed])
  return elapsed
}

/**
 * The pulse beside something live: a dot whose ring breathes out while it
 * is live, and fades once it isn't. Sized and coloured by its parent
 * (`size-2`, `text-success`).
 */
function LivePulse({
  live = true,
  className,
  ...props
}: ComponentProps<'span'> & {
  /** Whether the ring breathes; it fades where it is once off. */
  live?: boolean
}) {
  return (
    <span
      aria-hidden
      data-slot='live-pulse'
      data-live={live ? '' : undefined}
      className={cn('relative flex', className)}
      {...props}
    >
      {/* Off live, the ring holds where it is and fades there, rather than snapping back under the dot. */}
      <span className='absolute inset-0 opacity-0 transition-opacity duration-(--motion-exit-duration) ease-(--motion-exit-fade-easing) in-data-live:opacity-60'>
        <span className='absolute inset-0 animate-[ping_calc(var(--motion-layout-duration)*6)_ease-in-out_infinite] rounded-full bg-current [animation-play-state:paused] in-data-live:[animation-play-state:running] motion-reduce:animate-none' />
      </span>
      <span className='relative size-full rounded-full bg-current forced-colors:bg-[CanvasText]' />
    </span>
  )
}

export {
  afterPageTime,
  liveNow,
  LivePulse,
  liveRate,
  paceOf,
  sinceFrame,
  startPace,
  useElapsed,
}
