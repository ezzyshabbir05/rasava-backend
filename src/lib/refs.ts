import { type Ref, type RefCallback, useEffect, useState } from 'react'

/**
 * One ref callback that sets every ref given, so a part can measure its own
 * element and still pass it to a ref of the caller's. Each ref's cleanup, a
 * callback's own or the null an object ref is set back to, runs when the
 * element goes.
 */
export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
  return (node) => {
    const cleanups = refs.map((ref) => {
      if (typeof ref === 'function') {
        const cleanup = ref(node)
        return typeof cleanup === 'function' ? cleanup : () => ref(null)
      }
      if (ref) {
        ref.current = node
        return () => {
          ref.current = null
        }
      }
      return undefined
    })
    return () => {
      for (const cleanup of cleanups) cleanup?.()
    }
  }
}

const marked = new WeakSet<HTMLElement>()
let hiding: ResizeObserver | undefined
const waiting = new Set<HTMLElement>()
let frame = 0

/**
 * Sets each element's mark to whether it is drawn: every element read first,
 * then every mark written, since a read after a write styles the whole
 * document again, and a page that mounts hundreds of parts at once spent
 * seconds doing so.
 */
function writeMarks(nodes: Iterable<HTMLElement>) {
  const shown = [...nodes].map((node) => [node, node.checkVisibility()] as const)
  for (const [node, drawn] of shown) {
    // Written only when it changes: a write of the same value is still a mutation, which a flow reads as a change inside its row.
    if (drawn === 'mounted' in node.dataset) continue
    if (drawn) node.dataset.mounted = ''
    else delete node.dataset.mounted
  }
}

/**
 * Marks an element as mounted a frame after it first paints, so `data-mounted:`
 * can hold back entrances that would otherwise play on page load. The mark is
 * off while the element is under `display: none` and back once it is drawn
 * again, since an element shown again takes its starting style anew: a Text
 * diff in a tab faded in every word each time the tab opened. Every element
 * that mounts in a frame is marked in one pass.
 */
export function markMounted(node: HTMLElement | null) {
  if (!node) return undefined
  hiding ??= new ResizeObserver((entries) => {
    writeMarks(
      entries.flatMap(({ target }) =>
        target instanceof HTMLElement && marked.has(target) ? [target] : [],
      ),
    )
  })
  const observer = hiding
  observer.observe(node)
  waiting.add(node)
  frame ||= requestAnimationFrame(() => {
    frame = 0
    const nodes = [...waiting]
    waiting.clear()
    for (const each of nodes) marked.add(each)
    writeMarks(nodes)
  })
  return () => {
    waiting.delete(node)
    observer.unobserve(node)
    marked.delete(node)
  }
}

/**
 * Styles the document now, so what was just set is where a transition starts
 * from, or the look an element is painted with before it moves. Returns the
 * style it read, which no caller needs.
 */
export function commitStyles(el: Element) {
  return getComputedStyle(el).transitionProperty
}

/** Whether a picture has loaded and can be drawn, as one from the cache already has when it mounts. */
export function imageLoaded(image: HTMLImageElement) {
  return image.complete && image.naturalWidth > 0
}

/**
 * Whether an element has come into view, so its entrance plays then and not on
 * a page that loads with it out of sight, as a chart's bars rise. `skip` is there at once.
 */
export function useEntered(ref: { current: Element | null }, skip: boolean) {
  const [entered, setEntered] = useState(skip)
  useEffect(() => {
    const element = ref.current
    if (entered || !element) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          // A frame after it is first painted, so what rises starts from its rest.
          requestAnimationFrame(() => setEntered(true))
          observer.disconnect()
        }
      },
      { threshold: 0.3 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [entered, ref])
  return entered
}
