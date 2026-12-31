import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

/** An element's size in px, kept up to date. 0 by 0 until it is laid out. */
export function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const { width, height } = element.getBoundingClientRect()
    setSize({ width, height })
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      // The border box, as measured at first: `contentRect` leaves out padding.
      const box = entry.borderBoxSize?.[0]
      const width = box ? box.inlineSize : entry.contentRect.width
      const height = box ? box.blockSize : entry.contentRect.height
      setSize((was) =>
        was.width === width && was.height === height ? was : { width, height },
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return size
}
