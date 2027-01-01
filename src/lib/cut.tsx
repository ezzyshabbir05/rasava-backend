'use client'

import {
  Tooltip,
  TooltipContent,
  type TooltipContentProps,
  TooltipTrigger,
  TooltipUngrouped,
} from '@/components/kino/tooltip'
import { overflows } from '@/lib/scroll'
import { SwapTextTitleContext } from '@/lib/swap'
import { mergeProps, type RenderProp } from '@ui-sdk/react/primitive'
import { createTooltipController, type TooltipController } from '@ui-sdk/react/tooltip'
import {
  cloneElement,
  createContext,
  type ReactElement,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * Text cut short shows whole, one way: a label that truncates is marked
 * `data-cut`, and the control it sits in shows the cut labels' text in a
 * Tooltip, by pointer and by keyboard focus, only while one is cut.
 */

/** The labels whose text can be cut short, as a selector. */
const cutLabels = '[data-cut]'

/** A label that says whether it is cut, such as a `SwapText`. */
const said = '[data-cut=cut], [data-cut=whole]'

/**
 * Whether a label's text is cut short. A label that knows it, such as a
 * `SwapText`, says so with `data-cut='cut'` or `'whole'`; any other is cut
 * while its text is larger than its box.
 */
function isCut(label: {
  dataset: DOMStringMap
  scrollWidth: number
  clientWidth: number
  scrollHeight: number
  clientHeight: number
}) {
  const said = label.dataset.cut
  if (said === 'cut') return true
  if (said === 'whole') return false
  return overflows(label)
}

/**
 * Whether a part inside a label is cut short across. An inline part, such as
 * a `<bdi>` around a name, has no box of its own: Firefox gives it its text's
 * width to scroll and none to show, which would read as cut. A part only a
 * screen reader hears (`sr-only`) is clipped to nothing on purpose.
 */
function cutsAcross(
  part: { scrollWidth: number; clientWidth: number },
  style: { display: string; clipPath: string },
) {
  if (style.display === 'inline' || style.display === 'contents') return false
  if (style.clipPath === 'inset(50%)') return false
  return part.scrollWidth - part.clientWidth > 1
}

/**
 * Whether a label is folded away whole, such as a chip's name where its row is
 * too narrow and only its icon stays: its words are hidden as a cut label's are.
 */
function foldedAway(text: string, style: { display: string }) {
  return style.display === 'none' && text.trim() !== ''
}

/**
 * Whether plain text is cut by less than a pixel. The browser draws its
 * ellipsis then too, but `scrollWidth` and `clientWidth` are whole numbers,
 * which say the text fits, so its exact width is read.
 */
function cutByHair(
  label: HTMLElement,
  style: Pick<
    CSSStyleDeclaration,
    | 'textOverflow'
    | 'paddingLeft'
    | 'paddingRight'
    | 'borderLeftWidth'
    | 'borderRightWidth'
  >,
) {
  if (style.textOverflow !== 'ellipsis' || label.childElementCount > 0) return false
  const range = document.createRange()
  range.selectNodeContents(label)
  const box = label.getBoundingClientRect().width
  // In a scaled preview the text and the box are scaled, and the padding isn't.
  const scale = label.offsetWidth > 0 ? box / label.offsetWidth : 1
  const edges = [
    style.paddingLeft,
    style.paddingRight,
    style.borderLeftWidth,
    style.borderRightWidth,
  ].reduce((sum, edge) => sum + (parseFloat(edge) || 0), 0)
  return range.getBoundingClientRect().width - (box - edges * scale) > 0.1
}

/**
 * The text of each label marked `data-cut` in or on `owner`, while any of them
 * is cut; otherwise none. `hidden` counts a label drawn for the eye only, for
 * a tooltip whose words are its own, such as a mask that a screen reader hears
 * by name.
 */
function cutLines(
  owner: HTMLElement,
  selector = cutLabels,
  { hidden: keepHidden = false }: { hidden?: boolean } = {},
): readonly string[] {
  // A count beside a label, such as a Badge's, isn't part of what it names, and a copy
  // drawn for the eye only, such as a Text shimmer's light, would say it twice.
  const labels = [
    ...(owner.matches(selector) ? [owner] : []),
    ...owner.querySelectorAll<HTMLElement>(selector),
  ].filter((label) => {
    const hidden = label.closest('[aria-hidden=true]')
    return (
      !label.closest('[data-slot=badge]') &&
      (keepHidden || !(hidden && owner.contains(hidden)))
    )
  })
  // A label may hold what cuts across, such as a name that truncates beside
  // an icon; one that says whether it is cut is taken at its word.
  const cut = (label: HTMLElement) => {
    const style = getComputedStyle(label)
    return (
      foldedAway(label.textContent ?? '', style) ||
      isCut(label) ||
      (!label.matches(said) &&
        (cutByHair(label, style) ||
          [...label.querySelectorAll<HTMLElement>('*')].some(
            (part) => !part.closest(said) && cutsAcross(part, getComputedStyle(part)),
          )))
    )
  }
  if (!labels.some(cut)) return []
  return labels.map((label) => label.textContent?.trim() ?? '').filter(Boolean)
}

/** Reports `owner`'s cut lines as its labels' sizes or text change, the first time once they are laid out. */
function watchCut(
  owner: HTMLElement,
  selector: string,
  options: { hidden?: boolean },
  report: (lines: readonly string[]) => void,
) {
  const sizes = new ResizeObserver(() => report(cutLines(owner, selector, options)))
  const watch = () => {
    sizes.disconnect()
    sizes.observe(owner)
    for (const label of owner.querySelectorAll(selector)) sizes.observe(label)
  }
  // Observed afresh, each label is reported once the change is laid out, which measures it.
  const changes = new MutationObserver(watch)
  changes.observe(owner, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['data-cut'],
  })
  // Measured here, every label on a page forced a layout as it mounted.
  watch()
  return () => {
    sizes.disconnect()
    changes.disconnect()
  }
}

/**
 * The text of the labels cut short in `owner`, each on its own line, such as
 * a name over an email; none while they all fit. It follows each label's size
 * and its text, so a value changed in place is checked again.
 */
function useCut(
  owner: HTMLElement | null,
  selector = cutLabels,
  { hidden = false }: { hidden?: boolean } = {},
): readonly string[] {
  const [lines, setLines] = useState<readonly string[]>([])
  useEffect(() => {
    if (!owner) return
    return watchCut(owner, selector, { hidden }, (next) =>
      setLines((current) => (sameLines(current, next) ? current : next)),
    )
  }, [owner, selector, hidden])
  return lines
}

function sameLines(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((line, index) => line === b[index])
}

/**
 * Whether a block of text cut at some lines, such as with `line-clamp-4`,
 * holds more than it shows: measured while `clamped` and as its size or
 * `text` changes, and kept while it is open, so the button that opens it can
 * close it again.
 */
function useClamped(
  ref: RefObject<HTMLElement | null>,
  clamped: boolean,
  text: string,
): boolean {
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element || !clamped) return
    const measure = () => setCut(isCut(element))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, clamped, text])
  return cut
}

/** The cut labels' text in a tooltip, each on its own line. */
function CutLines({ lines }: { lines: readonly string[] }) {
  return lines.map((line, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- lines repeat, so their place is their key
    <span key={index} dir='auto' className='block wrap-anywhere'>
      {line}
    </span>
  ))
}

/**
 * `render`, such as a Button or a Select's trigger, with a Tooltip that shows
 * whole the labels marked `data-cut` inside it, while any of them is cut
 * short. It opens on hover and on keyboard focus, so `render` should be what
 * takes focus. The trigger isn't described by the tooltip: its name already
 * holds the whole text.
 */
function CutTooltip({
  render,
  labels = cutLabels,
  text,
  disabled = false,
  side,
  align,
}: {
  render: ReactElement
  /** The labels that can be cut short, as a selector, where they can't be marked `data-cut`. */
  labels?: string
  /** What the tooltip shows, where it isn't the cut labels' text. */
  text?: string
  /** Keeps it closed while the labels can't be seen, such as in a sidebar's icon rail. */
  disabled?: boolean
} & Pick<TooltipContentProps, 'side' | 'align'>) {
  const [owner, setOwner] = useState<HTMLElement | null>(null)
  // Words of its own stand in for the labels, so a label drawn for the eye only counts too.
  const hidden = text !== undefined
  const cut = useCut(owner, labels, { hidden })
  const lines = cut.length > 0 && text !== undefined ? [text] : cut
  // What it said last, which it keeps showing as it closes once the text fits.
  const [said, setSaid] = useState(lines)
  if (lines.length > 0 && !sameLines(said, lines)) setSaid(lines)
  const plain = plainText(render)
  const tooltip = (
    <SwapTextTitleContext value={false}>
      <Tooltip
        disabled={disabled || lines.length === 0}
        // Plain text is read whole from its own words, so the tooltip neither names nor describes
        // it (`undescribed` drops the label). Left to guess, ui-sdk would name it from a tooltip that
        // is empty while nothing is cut, and its dev check would warn that it has no name.
        type={plain ? 'label' : undefined}
        // Measured again as it opens, since a value just changed may not be measured yet.
        onOpenChange={(open, details) => {
          if (open && owner && cutLines(owner, labels, { hidden }).length === 0)
            details.cancel()
        }}
      >
        <TooltipTrigger ref={setOwner} render={undescribed(render, plain)} />
        <TooltipContent side={side} align={align}>
          <CutLines lines={lines.length > 0 ? lines : said} />
        </TooltipContent>
      </Tooltip>
    </SwapTextTitleContext>
  )
  return plain ? <TooltipUngrouped>{tooltip}</TooltipUngrouped> : tooltip
}

/** A line that cuts short in its column and shows whole in a tip. */
function CutLine({ children, className }: { children: string; className?: string }) {
  return (
    <CutTooltip
      text={children}
      render={
        <span data-cut className={cn('block truncate', className)}>
          {children}
        </span>
      }
    />
  )
}

/**
 * `text` as its two halves: what a middle cut may shorten, and the last `tail`
 * characters, which always show. Text no longer than its tail is all start.
 */
function middleParts(text: string, tail: number): [start: string, end: string] {
  const letters = Array.from(text)
  if (letters.length <= tail) return [text, '']
  return [letters.slice(0, -tail).join(''), letters.slice(-tail).join('')]
}

/**
 * A line whose middle gives way, for a URL or an ID, where both ends say
 * which one it is: hooks.acme.com/int…/webhooks/kino. It shows whole in a
 * tip while it is cut, and reads whole to a screen reader. It reads left to
 * right in any page, as an address does.
 */
function CutMiddle({
  children,
  tail = 14,
  className,
}: {
  children: string
  /** How many of its last characters always show. */
  tail?: number
  className?: string
}) {
  const [start, end] = middleParts(children, tail)
  return (
    <CutTooltip
      text={children}
      render={
        <span className={cn('block min-w-0', className)}>
          <span className='sr-only'>{children}</span>
          <span aria-hidden dir='ltr' className='flex w-fit max-w-full'>
            <span
              data-cut
              // However narrow the box, a few letters and the ellipsis show.
              className={cn('truncate', start.length > 6 ? 'min-w-10' : 'min-w-0')}
            >
              {start}
            </span>
            {end ? <span className='shrink-0'>{end}</span> : null}
          </span>
        </span>
      }
    />
  )
}

/** The part a shared tooltip shows the cut labels of. */
type CutOwner = RefObject<HTMLElement | null>

const CutTooltipGroupContext = createContext<TooltipController<CutOwner> | null>(null)

/**
 * One tooltip for many parts whose labels can be cut short, such as a grid's
 * cells: each is a `CutTooltipItem`, measured only as the tooltip opens on it,
 * so a part drawn as the grid scrolls brings no tooltip and no observer.
 */
function CutTooltipGroup({ children }: { children: ReactNode }) {
  const [controller] = useState(() => createTooltipController<CutOwner>())
  const [owner, setOwner] = useState<HTMLElement | null>(null)
  const [lines, setLines] = useState<readonly string[]>([])
  // Shows `item`, or says it has nothing cut to show.
  const show = (item: CutOwner | undefined) => {
    const next = item?.current ? cutLines(item.current) : []
    if (!item || next.length === 0) return false
    setOwner(item.current)
    setLines(next)
    return true
  }
  // Opened by focus, ui-sdk's tooltip stays open when the pointer that took it over leaves, so that leave closes it.
  const byFocus = useRef(false)
  const closeOnLeave = (item: CutOwner) =>
    item.current?.addEventListener(
      'pointerleave',
      () => {
        if (controller.getPayload() !== item) return
        if (!item.current?.contains(document.activeElement)) controller.close()
      },
      { once: true },
    )
  // A value changed while its tooltip is open shows its new words, or closes it once it fits.
  useEffect(() => {
    if (!owner) return
    return watchCut(owner, cutLabels, {}, (next) => {
      if (next.length === 0) controller.close()
      else setLines((current) => (sameLines(current, next) ? current : next))
    })
  }, [owner, controller])
  return (
    <CutTooltipGroupContext value={controller}>
      {children}
      <TooltipUngrouped>
        <Tooltip
          controller={controller}
          onOpenChange={(open, details) => {
            byFocus.current = open && details.reason === 'trigger-focus'
            if (!open) setOwner(null)
            else if (!show(controller.getPayload())) details.cancel()
          }}
          onPayloadChange={(item, details) => {
            if (!controller.isOpen()) return
            if (!show(item as CutOwner)) {
              details.cancel()
              controller.close()
            } else if (byFocus.current && details.reason === 'trigger-hover')
              closeOnLeave(item as CutOwner)
          }}
        >
          {/* One popup for many parts has no one name an agent could find it by, and each part's own name holds the whole text. */}
          <TooltipContent data-agent-hidden>
            <CutLines lines={lines} />
          </TooltipContent>
        </Tooltip>
      </TooltipUngrouped>
    </CutTooltipGroupContext>
  )
}

/**
 * `render`, such as a grid's cell, which the `CutTooltipGroup` around it shows
 * the cut labels of, as a `CutTooltip` does on its own. `render` needs a role
 * or a name of its own.
 */
function CutTooltipItem({ render }: { render: ReactElement }) {
  const controller = use(CutTooltipGroupContext)
  if (!controller) throw new Error('CutTooltipItem needs a CutTooltipGroup around it.')
  // ui-sdk types a trigger as a button, whatever it renders.
  const owner = useRef<HTMLButtonElement>(null)
  return (
    <TooltipTrigger
      ref={owner}
      controller={controller}
      payload={owner}
      render={undescribed(render)}
    />
  )
}

/** Elements named by their own text or by what a person does with them, so a tooltip never names them. */
const namedElements = new Set([
  'a',
  'button',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'input',
  'select',
  'summary',
  'td',
  'textarea',
  'th',
])

/** Whether `render` is bare text, such as a heading's `span` or a quote, with no role or name of its own. */
function plainText(render: ReactElement): boolean {
  const props = render.props as Record<string, unknown>
  return (
    typeof render.type === 'string' &&
    !namedElements.has(render.type) &&
    props.role === undefined &&
    props['aria-label'] === undefined &&
    props['aria-labelledby'] === undefined
  )
}

/**
 * `render` as a tooltip's trigger that the tooltip doesn't describe, for one
 * whose name already holds the whole text the tooltip shows: described too,
 * it would be read twice. Plain text isn't named by it either, since its own
 * words are read already.
 */
function undescribed(render: ReactElement, plain = false): RenderProp {
  return (props) => {
    const own = { ...props }
    delete own['aria-describedby']
    if (plain) delete own['aria-labelledby']
    return cloneElement(render, mergeProps(own, render.props as Record<string, unknown>))
  }
}

export {
  CutLine,
  CutLines,
  CutMiddle,
  CutTooltip,
  CutTooltipGroup,
  CutTooltipItem,
  cutLines,
  cutsAcross,
  foldedAway,
  isCut,
  middleParts,
  undescribed,
  useClamped,
  useCut,
}
