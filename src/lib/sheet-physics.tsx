'use client'

import {
  feels,
  type MotionRole,
  type MotionSpring,
  springOf,
} from '@/lib/motion-tokens'
import { feelAt, reducesMotion, watchReducedMotion } from '@/lib/reduce-motion'
import type { SheetPhysics } from '@ui-sdk/react/drawer'
import { useMemo, useSyncExternalStore } from 'react'

/*
 * ui-sdk moves a drawer itself, on a spring of its own (`physics`), so the
 * feel's CSS variables can't time it. This turns the feel's spring for a
 * role into that spring, read where the drawer is: a nested `data-feel`
 * re-times it and a nested `data-motion='reduce'` stops it, as they do CSS.
 */

/**
 * ui-sdk's spring for one of the feel's: the same spring the feel's CSS easing
 * is drawn from (`springOf` in `registry/lib/motion-tokens.ts`), so a drawer
 * settles in step with CSS on the same role. With `reduced`, it lands at once.
 */
function sheetPhysicsOf(
  spring: MotionSpring,
  reduced = false,
): Pick<SheetPhysics, 'response' | 'dampingRatio' | 'momentumDampingRatio'> {
  const { period, dampingRatio } = springOf(spring)
  return {
    // ui-sdk settles a spring within a millisecond at this period.
    response: reduced ? 0.0001 : period,
    dampingRatio,
    // A flick keeps ui-sdk's small overshoot only where the feel bounces.
    momentumDampingRatio: dampingRatio,
  }
}

let settingsChanged = 0

function watchMotionSettings(onChange: () => void) {
  return watchReducedMotion(() => {
    settingsChanged++
    onChange()
  }, ['data-feel'])
}

/**
 * The `physics` for a drawer in this role, in the feel and the motion
 * preference where `at()` is (its content once it shows, else its trigger). ui-sdk reads it as the drawer opens, once its content
 * is in the page, so a drawer opened with no trigger reads where it is too.
 */
function useSheetPhysics(role: MotionRole, at: () => Element | null) {
  const changed = useSyncExternalStore(
    watchMotionSettings,
    () => settingsChanged,
    () => 0,
  )
  return useMemo(() => {
    const spring = () => {
      const element = at()
      return sheetPhysicsOf(feels[feelAt(element)][role], reducesMotion(element))
    }
    return {
      get response() {
        return spring().response
      },
      get dampingRatio() {
        return spring().dampingRatio
      },
      get momentumDampingRatio() {
        return spring().momentumDampingRatio
      },
      // A new spring when a setting changes, which ui-sdk reads again.
      changed,
    }
  }, [role, at, changed])
}

export { sheetPhysicsOf, useSheetPhysics }
