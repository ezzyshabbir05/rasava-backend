import { bindHold } from '@ui-sdk/core'

/** How long, in ms, a finger holds something before it is picked up, and how far, in px, it may move meanwhile. */
const HOLD_DELAY = 300
const HOLD_TOLERANCE = 8

/**
 * Dragging by touch without taking the page's scroll: a finger that moves at
 * once scrolls, and one held still on `el` for `HOLD_DELAY` starts `drag`
 * with the press it began with. While pressed, `el` has `data-holding`, and
 * `data-held` once held. From then until the drag ends, nothing scrolls under
 * the finger, so the drag follows it.
 */
function holdToDrag(
  el: HTMLElement,
  options: {
    /** Whether a finger's press on `el` may become a drag. */
    takes: (event: PointerEvent) => boolean
    drag: (down: PointerEvent) => void
    /** Whether a drag that `drag` started is running. */
    dragging: () => boolean
    /** A finger lifted before the hold, without moving away. */
    onTap?: (down: PointerEvent) => void
  },
): () => void {
  let held = false
  // The press under way, until it lifts, moves away or is taken from it.
  let down: PointerEvent | undefined
  // On the element from the start, so the browser waits for it before it scrolls.
  const block = (event: TouchEvent) => {
    if (held || options.dragging()) event.preventDefault()
  }
  el.addEventListener('touchmove', block, { passive: false })
  const unbind = bindHold(el, {
    delay: HOLD_DELAY,
    tolerance: HOLD_TOLERANCE,
    keys: [],
    onPress: ({ event, input }) => {
      if (input !== 'touch' || !options.takes(event as PointerEvent)) return false
      down = event as PointerEvent
      return true
    },
    onHold: ({ event }) => {
      held = true
      options.drag(event as PointerEvent)
    },
    onEnd: () => {
      held = false
      down = undefined
    },
  })
  // On the element, before the document hears the same lift, which ends a drag the tap starts.
  const lift = () => {
    if (down && !held) options.onTap?.(down)
  }
  el.addEventListener('pointerup', lift)
  return () => {
    unbind()
    el.removeEventListener('pointerup', lift)
    held = false
    // A finger's moves keep going to the element it pressed, so one that is
    // redrawn elsewhere halfway through its drag goes on blocking them.
    if (!options.dragging()) el.removeEventListener('touchmove', block)
  }
}

export { holdToDrag }
