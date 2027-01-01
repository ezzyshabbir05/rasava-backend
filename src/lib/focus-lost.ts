import { useEffect, useEffectEvent, useRef } from 'react'

/** Whether the element shows and isn't disabled, in an inert part of the page or not, as a page is while a dialog over it closes. */
export function usable(element: Element) {
  return (
    element.checkVisibility({ visibilityProperty: true }) && !element.matches(':disabled')
  )
}

/** Whether a person can reach the element: on the page, shown, not in an inert part of it and not disabled. */
export function reachable(element: Element) {
  return element.isConnected && usable(element) && element.closest('[inert]') === null
}

const CONTROLS =
  'a[href], button, input:not([type=hidden]):not([aria-hidden=true]), textarea, select, [contenteditable=true], [role=combobox], [tabindex]'

/** A text box of the browser's own: Tab reaches it, though its `tabIndex` reads -1. */
const EDITABLE = '[contenteditable=true]:not([tabindex])'

/** The first control in `element` a person types in or presses, for focus: one in the tab order that shows and isn't disabled. */
export function controlIn(element: HTMLElement) {
  return [...element.querySelectorAll<HTMLElement>(CONTROLS)].find(
    (each) => (each.tabIndex >= 0 || each.matches(EDITABLE)) && usable(each),
  )
}

/**
 * Whether focus was lost from `from`: it is still there, or has fallen to the
 * page, and `from` can no longer be reached, such as a control the change
 * removed, hid or turned off. The caller then hands it to what replaced it.
 */
export function focusLost(from: Element) {
  const active = document.activeElement
  if (active && active !== document.body && active !== from) return false
  return !reachable(from)
}

/** How long focus is kept off the page, in ms: past a menu that closes and hands focus back to a trigger that has gone. */
const FOCUS_WATCH = 600
let watch = 0

/**
 * Puts focus on what `land` gives whenever it falls to the page in the next
 * moments, as it does when the control that had it goes, or the menu it was
 * in closes. A later call takes over from an earlier one.
 */
export function keepFocusOn(land: () => HTMLElement | null | undefined) {
  const own = ++watch
  const until = performance.now() + FOCUS_WATCH
  const check = () => {
    if (own !== watch) return
    const now = document.activeElement
    if (!now || now === document.body) land()?.focus({ preventScroll: true })
    if (performance.now() < until) requestAnimationFrame(check)
  }
  requestAnimationFrame(check)
}

/**
 * Hands focus on when the control that was pressed goes because its action
 * worked, such as a Resume whose plan is resumed. `press` runs the action:
 * once `changed` is another value and `from` has gone with the focus, focus
 * lands on what `land` gives. An action that fails hands nothing on: one that
 * throws, or whose result `failed` says so.
 */
export function useFocusHandOver(changed: string) {
  const pressedRef = useRef<{ from: Element; land: () => Element | null } | null>(null)
  useEffect(() => {
    const pressed = pressedRef.current
    pressedRef.current = null
    if (!pressed || !focusLost(pressed.from)) return
    const next = pressed.land()
    if (next instanceof HTMLElement) next.focus()
  }, [changed])
  return function press<Value>(
    from: Element | null,
    land: () => Element | null,
    action: () => Value,
    failed: (result: Awaited<Value>) => boolean = () => false,
  ): Value {
    const pressed = from && { from, land }
    pressedRef.current = pressed
    const drop = () => {
      if (pressedRef.current === pressed) pressedRef.current = null
    }
    try {
      const result = action()
      if (result instanceof Promise)
        result.then((settled) => {
          if (failed(settled)) drop()
        }, drop)
      else if (failed(result as Awaited<Value>)) drop()
      return result
    } catch (error) {
      drop()
      throw error
    }
  }
}

/**
 * Once a panel beside the page's content closes with focus inside it, focus
 * goes back to what had it as the panel opened. Focus lost to the page counts
 * as inside when the last thing focused or pressed was, as a press in Safari
 * leaves it. With nothing to go back to, such as a panel the page opened while
 * nothing had focus, `fallback` places it. With `openerFirst` false, focus
 * always goes to `fallback`, the control for what the panel showed, such as
 * the row of a step picked from elsewhere.
 */
export function useFocusBack(
  open: boolean,
  inside: (element: Element) => boolean,
  fallback: () => void,
  { openerFirst = true }: { openerFirst?: boolean } = {},
) {
  const fromRef = useRef<HTMLElement | null>(null)
  const wasRef = useRef(open)
  const lastInsideRef = useRef(false)
  const note = useEffectEvent((target: EventTarget | null) => {
    lastInsideRef.current = target instanceof Element && inside(target)
  })
  const closed = useEffectEvent(() => {
    const active = document.activeElement
    const lost = active === null || active === active.ownerDocument.body
    if (lost ? !lastInsideRef.current : !inside(active)) return
    const from = fromRef.current
    if (openerFirst && from?.isConnected && !inside(from))
      from.focus({ preventScroll: true })
    else fallback()
  })
  useEffect(() => {
    if (wasRef.current === open) return
    wasRef.current = open
    if (!open) return closed()
    const active = document.activeElement
    // A press in Safari leaves focus on the body, as does an open with nothing focused.
    fromRef.current =
      active instanceof HTMLElement && active !== active.ownerDocument.body
        ? active
        : null
  }, [open])
  useEffect(() => {
    if (!open) return undefined
    note(document.activeElement)
    const noted = (event: Event) => note(event.target)
    document.addEventListener('focusin', noted, true)
    document.addEventListener('pointerdown', noted, true)
    return () => {
      document.removeEventListener('focusin', noted, true)
      document.removeEventListener('pointerdown', noted, true)
    }
  }, [open])
}
