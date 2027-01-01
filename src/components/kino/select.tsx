'use client'

import { InputInvalidIcon } from '@/components/kino/input'
import { IconPlaceholder } from '@/components/icon-placeholder'
import { CutTooltip } from '@/lib/cut'
import {
  listIndicatorClassName,
  menuIndicatorSlot,
  menuLabelClassName,
  menuRowHighlightClassName,
  menuRowVariants,
  menuSeparatorClassName,
  MenuTick,
} from '@/lib/list-rows'
import {
  PanelHandle,
  panelSheetBackdropClassName,
  popupSheetClassName,
  popupSheetPanelClassName,
} from '@/lib/panel'
import {
  POPUP_COLLISION_PADDING,
  popupGrowBoxClassName,
  HeldAsItCloses,
  popupPlacedContentClassName,
  popupPlacedClassName,
  popupSurfaceClassName,
  usePopupClose,
  usePopupPresentation,
} from '@/lib/popup'
import { mergeRefs } from '@/lib/refs'
import { isRTL } from '@ui-sdk/core'
import { useFieldControl } from '@ui-sdk/react/field'
import {
  createSelectController,
  Select as SelectPrimitive,
  SelectContent as SelectContentPrimitive,
  SelectGroup as SelectGroupPrimitive,
  SelectGroupLabel as SelectGroupLabelPrimitive,
  SelectItem as SelectItemPrimitive,
  SelectItemIcon as SelectItemIconPrimitive,
  SelectItemIndicator as SelectItemIndicatorPrimitive,
  SelectList as SelectListPrimitive,
  type SelectProps,
  SelectSeparator as SelectSeparatorPrimitive,
  SelectTrigger as SelectTriggerPrimitive,
  SelectValue as SelectValuePrimitive,
  SelectValueIcon as SelectValueIconPrimitive,
} from '@ui-sdk/react/select'
import { cva, type VariantProps } from 'class-variance-authority'
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type RefCallback,
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * A select that opens over its trigger, with the picked row's text on the
 * trigger's value, and unfolds out of the trigger's own outline. Where there
 * is no room above and below, with nothing picked, or on touch, it opens
 * under the trigger and grows as the Popover does.
 */

type TriggerContextValue = {
  /** The trigger, read when the list opens. */
  trigger: { current: HTMLButtonElement | null }
  /** Tells the presentation where the trigger is, to read the motion preference there. */
  setTrigger: (element: HTMLElement | null) => void
  disabled: boolean
}

const TriggerContext = createContext<TriggerContextValue | null>(null)

/**
 * In a Field, it takes the Field's label, name and state, as ui-sdk's
 * controls do. With `presentation='auto'`, a small touch screen opens it
 * as a sheet, unless motion is reduced around its trigger
 * (`popupPresentation`).
 */
function Select<Value = string, Multiple extends boolean | undefined = false>(
  props: SelectProps<Value, Multiple>,
) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [shown, setTrigger] = usePopupPresentation(props.presentation ?? 'popover')
  const disabled = !!props.disabled
  const context = useMemo(
    () => ({ trigger, setTrigger, disabled }),
    [setTrigger, disabled],
  )
  const [ownController] = useState(() => createSelectController<Value, Multiple>())
  const controller = props.controller ?? ownController
  // Open from the first paint as a press opens it, with the picked row
  // highlighted: ui-sdk's `defaultOpen` shows the list with no highlight.
  const [opensAtOnce] = useState(() => !!props.defaultOpen && props.open === undefined)
  useLayoutEffect(() => {
    if (opensAtOnce) controller.setOpen(true)
  }, [opensAtOnce, controller])
  return (
    <TriggerContext value={context}>
      <SelectPrimitive<Value, Multiple>
        // Focus stays on the trigger, as on a native select and in the APG's
        // select-only combobox; a sheet moves it into the rows, for touch screen readers.
        virtualFocus={shown !== 'sheet'}
        {...props}
        controller={controller}
        defaultOpen={false}
        presentation={shown}
      />
    </TriggerContext>
  )
}

function SelectValue({
  className,
  ...props
}: Omit<ComponentProps<typeof SelectValuePrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <SelectValuePrimitive
      data-cut
      className={cn(
        // A bare label truncates with an ellipsis; an icon and a label sit in a row.
        'block min-w-0 flex-1 truncate data-placeholder:text-muted-foreground has-[>*]:flex has-[>*]:items-center has-[>*]:gap-2',
        className,
      )}
      {...props}
    />
  )
}

/** The picked row's `SelectItemIcon`, before the value in the trigger. */
function SelectValueIcon({
  className,
  ...props
}: Omit<ComponentProps<typeof SelectValueIconPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <SelectValueIconPrimitive
      className={cn('flex shrink-0 items-center', className)}
      {...props}
    />
  )
}

const selectTriggerVariants = cva(
  "flex w-fit min-w-0 items-center justify-between gap-2 rounded-(--control-radius) border border-input bg-transparent text-start text-sm whitespace-nowrap shadow-xs transition-[color,background-color,border-color,box-shadow] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) select-none hover:bg-hover focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50 data-open:bg-hover aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:ring-destructive/20 forced-colors:aria-invalid:outline-2 forced-colors:aria-invalid:outline-offset-1 forced-colors:aria-invalid:outline-dashed dark:bg-input/30 dark:hover:bg-input/45 dark:aria-invalid:border-destructive/70 dark:aria-invalid:focus-visible:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
  {
    variants: {
      size: {
        default: 'h-(--control-height) px-(--control-padding)',
        sm: 'h-(--control-height-sm) px-(--control-padding)',
        lg: 'h-(--control-height-lg) px-(--control-padding) text-base',
      },
    },
    defaultVariants: { size: 'default' },
  },
)

function SelectTrigger({
  className,
  size = 'default',
  children,
  ref,
  ...props
}: Omit<ComponentProps<typeof SelectTriggerPrimitive>, 'className' | 'children'> &
  VariantProps<typeof selectTriggerVariants> & {
    className?: string
    children?: ReactNode
  }) {
  const context = use(TriggerContext)
  const field = useFieldControl()
  const refs = useMemo(
    () => mergeRefs(context?.trigger, context?.setTrigger, ref),
    [context, ref],
  )
  const trigger = (
    <SelectTriggerPrimitive
      ref={refs}
      data-size={size}
      className={cn(selectTriggerVariants({ size }), className)}
      {...props}
    >
      {children}
      {/* As on every text control, an invalid value is marked by more than its colour. */}
      <InputInvalidIcon className='-me-1 pe-0' />
      <span aria-hidden className='flex shrink-0'>
        <IconPlaceholder
          lucide='ChevronDownIcon'
          tabler='IconChevronDown'
          hugeicons='ArrowDown01Icon'
          phosphor='CaretDownIcon'
          remixicon='RiArrowDownSLine'
          aria-hidden
        />
      </span>
    </SelectTriggerPrimitive>
  )
  // A disabled trigger takes no focus, so no tooltip goes on it: only a pointer could open one.
  return props.disabled || context?.disabled || field?.disabled ? (
    trigger
  ) : (
    <CutTooltip render={trigger} />
  )
}

type Edges = { top: number; right: number; bottom: number; left: number }

/**
 * Whether the list sits over its trigger, as ui-sdk places it with
 * `alignItemWithTrigger`, rather than above or below it.
 */
function overTrigger(list: Edges, trigger: Edges) {
  return list.top < trigger.bottom && list.bottom > trigger.top
}

/**
 * How far, in px, a list's box placed over its trigger reaches past the
 * list's start so its rows' content starts where the trigger's does:
 * `textStart` and `valueStart` are where each starts on screen (its left
 * edge, or its right in right to left), `current` the reach now, which
 * `textStart` includes, and `list` where ui-sdk placed the list, which the
 * reach doesn't change. It only reaches outward, so the box never narrows
 * below the list, and stops `padding` inside the screen's edge, `viewport` wide.
 */
function triggerReach({
  textStart,
  valueStart,
  list,
  current,
  viewport,
  rtl = false,
  padding = POPUP_COLLISION_PADDING,
}: {
  textStart: number
  valueStart: number
  list: Pick<Edges, 'left' | 'right'>
  current: number
  viewport: number
  rtl?: boolean
  padding?: number
}) {
  const wanted = current + (rtl ? valueStart - textStart : textStart - valueStart)
  const room = rtl ? viewport - padding - list.right : list.left - padding
  return Math.round(Math.max(0, Math.min(wanted, room)))
}

/** Where a row's or a trigger's content starts on screen: past its border and padding. */
function contentStart(row: HTMLElement, rtl: boolean) {
  const style = getComputedStyle(row)
  const box = row.getBoundingClientRect()
  return rtl
    ? box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight)
    : box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
}

/**
 * The `inset()` sides, in pixels, that show the trigger inside the list's
 * box: inside the trigger's 1px border, so its outline still shows on the
 * first frame.
 */
function triggerInset(box: Edges, trigger: Edges): Edges {
  return {
    top: trigger.top - box.top + 1,
    right: box.right - trigger.right + 1,
    bottom: box.bottom - trigger.bottom + 1,
    left: trigger.left - box.left + 1,
  }
}

/*
 * Over its trigger, the list is marked `data-over-trigger`, its box reaches
 * past the list's start so the picked row's text lines up with the value
 * (`--select-reach`), and the box unfolds
 * from the trigger's own outline (`--select-trigger-box`). Only the box
 * reaches: the list ui-sdk places and measures keeps the trigger's width, so
 * ui-sdk never moves it back in from the screen's edge, which moved the text
 * off the value and the box back and forth on every frame. Measured whenever
 * ui-sdk places the list and whenever it grows. Kept outside the component:
 * the React Compiler can drop side effects written inside one.
 */
function trackTrigger(content: HTMLElement, box: HTMLElement, trigger: HTMLElement) {
  const write = () => {
    // While it closes the row just picked turns selected, and nothing is
    // measured again until it has gone, so the list fades where it was.
    if (content.hasAttribute('data-ending-style')) return
    const placed = content.getBoundingClientRect()
    if (!placed.width) return
    const at = trigger.getBoundingClientRect()
    const over = content.dataset.presentation !== 'sheet' && overTrigger(placed, at)
    content.toggleAttribute('data-over-trigger', over)
    if (!over) return
    const rtl = isRTL(content)
    const row = content.querySelector<HTMLElement>(
      '[data-slot=select-item][data-selected]',
    )
    const current = parseFloat(content.style.getPropertyValue('--select-reach')) || 0
    const reach = row
      ? triggerReach({
          textStart: contentStart(row, rtl),
          valueStart: contentStart(trigger, rtl),
          list: placed,
          current,
          viewport: document.documentElement.clientWidth,
          rtl,
        })
      : current
    if (reach !== current) content.style.setProperty('--select-reach', `${reach}px`)
    // Read once the reach is written, which the box takes at once.
    const shown = box.getBoundingClientRect()
    const { top, right, bottom, left } = triggerInset(shown, at)
    box.style.setProperty(
      '--select-trigger-box',
      `inset(${top}px ${right}px ${bottom}px ${left}px round max(0px, calc(var(--control-radius-capped) - 1px)))`,
    )
    // The box starts on the trigger's outline: a glide toward it while it
    // starts, from the box ui-sdk styled before it was placed (in Chromium),
    // would start the unfold elsewhere.
    if (content.hasAttribute('data-starting-style')) {
      for (const glide of box.getAnimations()) {
        if (glide instanceof CSSTransition && glide.transitionProperty === 'clip-path') {
          glide.cancel()
        }
      }
    }
  }
  write()
  const placing = new MutationObserver(write)
  placing.observe(content, {
    attributes: true,
    attributeFilter: ['style', 'data-side', 'data-starting-style', 'data-ending-style'],
  })
  const resize = new ResizeObserver(write)
  resize.observe(content)
  return () => {
    placing.disconnect()
    resize.disconnect()
  }
}

/** A ref for the rows: the box's place over the trigger. */
function followSelect(trigger: { current: HTMLElement | null } | undefined) {
  return (rows: HTMLDivElement | null) => {
    const box = rows?.parentElement?.parentElement
    const content = rows?.closest<HTMLElement>('[data-slot=select-content]')
    if (!box || !content || !trigger?.current) return
    return trackTrigger(content, box, trigger.current)
  }
}

/*
 * Over the trigger, the box starts as the trigger's own outline with its
 * rows already showing, so the picked row sits on the value from the first
 * frame. Elsewhere, the Popover's Grow. Either way it closes by fading
 * where it is, as every placed popup does.
 */
const selectUnfoldClassName =
  'group-data-over-trigger/popup:group-data-starting-style/popup:[clip-path:var(--select-trigger-box)] motion-reduce:group-data-over-trigger/popup:group-data-starting-style/popup:[clip-path:var(--popup-grow-to)]'

// Over the trigger the rows show at once; elsewhere they fade in as a
// Popover's content does. Either way they leave with the box.
const selectRowsClassName =
  'group-data-over-trigger/popup:transition-none group-data-over-trigger/popup:group-data-starting-style/popup:opacity-100'

// Over the trigger the picked row's tick sits where the trigger's chevron
// was, so it starts cleared and scales in as the box unfolds, as on a pick.
const selectTickClassName =
  'group-data-over-trigger/popup:group-data-starting-style/popup:opacity-0 motion-safe:group-data-over-trigger/popup:group-data-starting-style/popup:scale-95'

/**
 * The list. Over the trigger by default, with the picked row on the
 * trigger's value; `side`, `align` and the offsets apply when it opens under
 * the trigger instead, or with `alignItemWithTrigger={false}`. `className`
 * goes to the rows inside the box; every other prop goes to ui-sdk's
 * content. A long list scrolls.
 */
function SelectContent({
  className,
  children,
  alignItemWithTrigger = true,
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  ref,
  ...props
}: Omit<ComponentProps<typeof SelectContentPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
}) {
  const context = use(TriggerContext)
  const [popup, setPopup] = useState<HTMLDivElement | null>(null)
  const refs = useMemo(() => mergeRefs(ref, setPopup), [ref])
  const { settled } = usePopupClose(popup)
  const rowsRef: RefCallback<HTMLDivElement> = useMemo(
    () => followSelect(context?.trigger),
    [context],
  )
  return (
    <SelectContentPrimitive
      ref={refs}
      alignItemWithTrigger={alignItemWithTrigger}
      side={side}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={POPUP_COLLISION_PADDING}
      arrowPadding={0}
      className={cn(
        popupPlacedClassName,
        panelSheetBackdropClassName,
        'flex max-h-[min(var(--available-height),24rem)] max-w-[min(20rem,var(--available-width))] min-w-(--anchor-width) flex-col text-sm',
        popupSheetClassName,
      )}
      {...props}
    >
      {({ open, presentation }) => (
        <div
          className={cn(
            'flex min-h-0 flex-1 flex-col',
            presentation === 'sheet'
              ? popupSheetPanelClassName
              : cn(
                  // Over the trigger, it reaches past the trigger's start as
                  // far as it takes for its rows' text to line up with the value.
                  // Never by a margin, which a list as wide as its rows would
                  // take off its own width, and so be placed again without end.
                  'relative overflow-hidden rounded-(--list-radius) group-data-over-trigger/popup:-start-(--select-reach,0px) group-data-over-trigger/popup:w-[calc(100%+var(--select-reach,0px))]',
                  popupSurfaceClassName,
                  popupGrowBoxClassName,
                  selectUnfoldClassName,
                ),
          )}
        >
          {presentation === 'sheet' ? <PanelHandle /> : null}
          <SelectListPrimitive className='scrollbar-thin relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain rounded-[inherit]'>
            <div
              ref={rowsRef}
              className={cn(
                // The 4px around the rows is the rows' margin, not a
                // surface's padding, so it stays the same at every density.
                'group/menu relative flex flex-col p-1',
                presentation === 'sheet' ? null : popupPlacedContentClassName,
                selectRowsClassName,
                className,
              )}
            >
              <HeldAsItCloses open={open} settled={settled}>
                {children}
              </HeldAsItCloses>
            </div>
          </SelectListPrimitive>
        </div>
      )}
    </SelectContentPrimitive>
  )
}

function SelectGroup(props: ComponentProps<typeof SelectGroupPrimitive>) {
  return <SelectGroupPrimitive {...props} />
}

function SelectGroupLabel({
  className,
  ...props
}: Omit<ComponentProps<typeof SelectGroupLabelPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <SelectGroupLabelPrimitive className={cn(menuLabelClassName, className)} {...props} />
  )
}

/**
 * A row: the menus' own, with the tick at its end, so the text lines up
 * with the trigger's value. Its text is what the trigger shows, or
 * `label` where it holds more than text. Put an icon in a `SelectItemIcon`
 * before the text, and the trigger's `SelectValueIcon` shows it.
 */
function SelectItem({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof SelectItemPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
}) {
  return (
    <SelectItemPrimitive
      data-menu-row=''
      className={cn(
        menuRowVariants(),
        menuRowHighlightClassName,
        'group/menu-row',
        className,
      )}
      {...props}
    >
      {children}
      <span data-menu-indicator='' className={menuIndicatorSlot}>
        <SelectItemIndicatorPrimitive
          keepMounted
          className={cn(listIndicatorClassName, selectTickClassName)}
        >
          <MenuTick />
        </SelectItemIndicatorPrimitive>
      </span>
    </SelectItemPrimitive>
  )
}

/** A row's icon, before its text: the trigger shows the picked row's with `SelectValueIcon`. */
function SelectItemIcon({
  className,
  ...props
}: Omit<ComponentProps<typeof SelectItemIconPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <SelectItemIconPrimitive
      className={cn(
        "flex shrink-0 items-center [&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  )
}

function SelectSeparator({
  className,
  ...props
}: Omit<ComponentProps<typeof SelectSeparatorPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <SelectSeparatorPrimitive
      className={cn(menuSeparatorClassName, className)}
      {...props}
    />
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectItemIcon,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  SelectValueIcon,
  selectTriggerVariants,
  overTrigger,
  triggerInset,
  triggerReach,
}
