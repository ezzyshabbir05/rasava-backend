'use client'

import { KbdGroup } from '@/components/kino/kbd'
import { IconPlaceholder } from '@/components/icon-placeholder'
import { tintedRowTextClassName } from '@/lib/highlight'
import { useAriaKeyshortcuts } from '@/lib/keys'
import {
  listIndicatorClassName,
  menuIndicatorSlot,
  menuLabelClassName,
  menuPickedRowClassName,
  menuRowHighlightClassName,
  menuRowVariants,
  menuSeparatorClassName,
  menuShortcutClassName,
  MenuTick,
} from '@/lib/list-rows'
import {
  PanelHandle,
  panelSheetBackdropClassName,
  popupSheetClassName,
  popupSheetPanelClassName,
  useTriggerId,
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
import {
  Menu as MenuPrimitive,
  MenuCheckboxItem as MenuCheckboxItemPrimitive,
  MenuContent as MenuContentPrimitive,
  MenuContextTrigger as MenuContextTriggerPrimitive,
  MenuGroup as MenuGroupPrimitive,
  MenuGroupLabel as MenuGroupLabelPrimitive,
  MenuItem as MenuItemPrimitive,
  MenuItemIcon as MenuItemIconPrimitive,
  MenuItemIndicator as MenuItemIndicatorPrimitive,
  MenuRadioGroup as MenuRadioGroupPrimitive,
  MenuRadioItem as MenuRadioItemPrimitive,
  MenuSeparator as MenuSeparatorPrimitive,
  MenuShortcut as MenuShortcutPrimitive,
  MenuSub as MenuSubPrimitive,
  MenuSubContent as MenuSubContentPrimitive,
  MenuSubTrigger as MenuSubTriggerPrimitive,
  MenuTrigger as MenuTriggerPrimitive,
} from '@ui-sdk/react/menu'
import { type PartProps, renderElement } from '@ui-sdk/react/primitive'
import { cva } from 'class-variance-authority'
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type Ref,
  type RefObject,
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { cn } from '@/lib/utils'

/*
 * A menu of actions and settings, opened from a button or by a right click.
 * It grows out of what opened it and fades where it is to close, and the row
 * under the pointer or the keys lights where it is.
 */

/** Tells the presentation where the trigger is, to read the motion preference there. */
const TriggerContext = createContext<((element: HTMLElement | null) => void) | null>(null)

/** Whether the menu opened as a sheet, on a touch screen, where there are no keys to show. */
const SheetContext = createContext(false)

/** The row that opens a submenu, which its box measures the room beside. */
const SubTriggerContext = createContext<RefObject<HTMLElement | null> | null>(null)

/*
 * In a list with a ticked row, a row without a tick keeps the tick's room at
 * its end (its 1rem and the row's 0.5rem gap), so every row's keys and
 * chevron line up. It goes on the element around the rows. Only rows a few
 * levels down count, so a submenu, which renders inside the list that opened
 * it, decides for itself.
 */
const tickRoomClassName =
  '[--menu-tick-room:0px] has-[>[data-menu-row]>[data-menu-indicator],>*>[data-menu-row]>[data-menu-indicator],>*>*>[data-menu-row]>[data-menu-indicator]]:[--menu-tick-room:1.5rem]'

/** A row without a tick, which keeps the tick's room at its end; one in a pair keeps the pair's icon there instead. */
const tickRoomRowClassName =
  'not-in-data-menu-item-pair:pe-[calc(var(--control-padding)+var(--menu-tick-room,0px))]'

/**
 * With `presentation='auto'`, a small touch screen opens it as a sheet,
 * unless motion is reduced around its trigger (`popupPresentation`). A
 * context menu and a Menubar's menus are always popovers.
 */
function Menu({
  presentation = 'popover',
  ...props
}: ComponentProps<typeof MenuPrimitive>) {
  const [shown, setTrigger] = usePopupPresentation(presentation)
  return (
    <TriggerContext value={setTrigger}>
      <MenuPrimitive presentation={shown} {...props} />
    </TriggerContext>
  )
}

/** What opens it, such as a Button, through `render`. */
function MenuTrigger({ ref, ...props }: ComponentProps<typeof MenuTriggerPrimitive>) {
  const setTrigger = use(TriggerContext)
  const refs = useMemo(() => mergeRefs(setTrigger, ref), [setTrigger, ref])
  const id = useTriggerId()
  return <MenuTriggerPrimitive ref={refs} id={id} {...props} />
}

/**
 * The area that opens it on a right click, a long press or Shift F10. Give
 * it `tabIndex={0}` where nothing inside it takes focus, so the keyboard
 * reaches it too.
 */
function MenuContextTrigger({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuContextTriggerPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <MenuContextTriggerPrimitive className={cn('select-none', className)} {...props} />
  )
}

/** What the box takes: ui-sdk's content props, with `className` for the list of rows. */
type MenuContentProps = Omit<
  ComponentProps<typeof MenuContentPrimitive>,
  'className' | 'children'
> & {
  className?: string
  children?: ReactNode
}

/**
 * The box: it grows out of what opened it and fades where it is to close, or as a
 * sheet, it has a handle. A list taller than the screen, or than
 * `--menu-max-height` (24rem unless a menu that holds more sets it), scrolls.
 */
function MenuBox({
  Content,
  className,
  children,
  ref,
  ...props
}: MenuContentProps & { Content: typeof MenuContentPrimitive }) {
  const [popup, setPopup] = useState<HTMLDivElement | null>(null)
  const refs = useMemo(() => mergeRefs(ref, setPopup), [ref])
  const { settled } = usePopupClose(popup)
  return (
    <Content
      ref={refs}
      data-menu-content=''
      collisionPadding={POPUP_COLLISION_PADDING}
      arrowPadding={0}
      className={cn(
        popupPlacedClassName,
        panelSheetBackdropClassName,
        'flex max-h-[min(var(--available-height),var(--menu-max-height,24rem))] max-w-[max(12rem,min(20rem,var(--available-width)))] flex-col text-sm',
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
                  'relative rounded-(--list-radius)',
                  popupSurfaceClassName,
                  popupGrowBoxClassName,
                ),
          )}
        >
          {presentation === 'sheet' ? <PanelHandle /> : null}
          {/* The rows scroll inside the surface. Never sideways: at some zooms a scrollbar takes a fraction of a pixel more than the box made room for. */}
          <div className='scrollbar-thin relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain rounded-[inherit]'>
            <div
              className={cn(
                // The 4px around the rows is the rows' margin, not a
                // surface's padding, so it stays the same at every density. The
                // width follows the longest row, from 12rem.
                'group/menu relative flex min-w-48 flex-col p-1',
                tickRoomClassName,
                // A sheet spans the screen: its rows take a control's height for a finger, and they and their lines sit inside its edges.
                presentation === 'sheet'
                  ? 'px-2 pt-1 pb-3 **:data-menu-row:min-h-(--control-height) **:[[role=separator]]:mx-0'
                  : popupPlacedContentClassName,
                className,
              )}
            >
              <SheetContext value={presentation === 'sheet'}>
                <HeldAsItCloses open={open} settled={settled}>
                  {children}
                </HeldAsItCloses>
              </SheetContext>
            </div>
          </div>
        </div>
      )}
    </Content>
  )
}

/**
 * The menu: under its trigger, or at the pointer for a context menu.
 * `className` goes to the list of rows; every other prop goes to ui-sdk's
 * content.
 */
function MenuContent({
  side = 'bottom',
  align = 'start',
  sideOffset = 6,
  ...props
}: MenuContentProps) {
  return (
    <MenuBox
      Content={MenuContentPrimitive}
      side={side}
      align={align}
      sideOffset={sideOffset}
      {...props}
    />
  )
}

/**
 * A row that acts. `onSelect` runs it, or the menu's `onAction` with its
 * `value`; render it as a link with `render={<a href='…' />}`.
 */
function MenuItem({
  className,
  ref,
  destructive = false,
  shortcut,
  children,
  ...props
}: Omit<ComponentProps<typeof MenuItemPrimitive>, 'className' | 'children' | 'shortcut'> &
  ShortcutProps & {
    className?: string
    children?: ReactNode
  }) {
  return (
    <MenuItemPrimitive
      data-menu-row=''
      data-variant={destructive ? 'destructive' : 'default'}
      destructive={destructive}
      ref={useShortcutRef(shortcut, ref)}
      className={cn(
        menuRowVariants({ variant: destructive ? 'destructive' : 'default' }),
        menuRowHighlightClassName,
        tickRoomRowClassName,
        className,
      )}
      {...props}
    >
      {children}
      {shortcut ? <MenuShortcut shortcut={shortcut} /> : null}
    </MenuItemPrimitive>
  )
}

/**
 * A row that turns a setting on and off, with a tick at its end. As
 * `variant='icon'` it is the icon alone, at the end of a `MenuItemPair`, named by
 * its `aria-label`: faint until its row is highlighted, and full once on.
 */
function MenuCheckboxItem({
  className,
  ref,
  shortcut,
  variant = 'default',
  children,
  ...props
}: Omit<ComponentProps<typeof MenuCheckboxItemPrimitive>, 'className' | 'children'> &
  ShortcutProps & {
    className?: string
    variant?: 'default' | 'icon'
    children?: ReactNode
  }) {
  return (
    <MenuCheckboxItemPrimitive
      data-menu-row=''
      ref={useShortcutRef(shortcut, ref)}
      className={cn(
        menuRowVariants(),
        menuRowHighlightClassName,
        'group/menu-row',
        menuCheckboxItemVariants({ variant }),
        className,
      )}
      {...props}
    >
      {children}
      {shortcut ? <MenuShortcut shortcut={shortcut} /> : null}
      {variant === 'icon' ? null : (
        <span data-menu-indicator='' className={menuIndicatorSlot}>
          <MenuItemIndicatorPrimitive keepMounted className={listIndicatorClassName}>
            <MenuTick />
          </MenuItemIndicatorPrimitive>
        </span>
      )}
    </MenuCheckboxItemPrimitive>
  )
}

const menuCheckboxItemVariants = cva('', {
  variants: {
    variant: {
      default: '',
      // Square, as tall as a row. Its icon shows once its row is pointed at or
      // highlighted, and always on a touch screen, where nothing hovers. Once on,
      // the icon is filled, so its state never rests on colour alone.
      icon: 'w-(--control-height-sm) shrink-0 justify-center px-0 text-muted-foreground [&>svg]:opacity-0 [&>svg]:transition-opacity [&>svg]:duration-(--motion-press-duration) [&>svg]:ease-(--motion-press-fade-easing) pointer-coarse:[&>svg]:opacity-100 group-hover/menu-item-pair:[&>svg]:opacity-100 group-has-data-highlighted/menu-item-pair:[&>svg]:opacity-100 data-checked:text-foreground data-checked:[&>svg]:text-foreground data-highlighted:[&>svg]:text-foreground data-checked:[&>svg]:fill-current data-checked:[&>svg]:opacity-100',
    },
  },
  defaultVariants: { variant: 'default' },
})

/**
 * Two items side by side on one row, such as a column's Show and its Pin in
 * a columns menu: the first takes the room, and the arrows visit each in turn.
 */
function MenuItemPair({
  className,
  render,
  ...props
}: Omit<PartProps<'div'>, 'className'> & { className?: string }) {
  return renderElement(
    'div',
    {
      role: 'none',
      'data-menu-item-pair': '',
      className: cn(
        'group/menu-item-pair flex items-stretch [&>:first-child]:min-w-0 [&>:first-child]:flex-1',
        className,
      ),
      ...props,
    },
    render,
  )
}

/**
 * A row's icon, before its text: screen readers and typing to a row skip it,
 * and `mirror` flips one that points a way in right to left.
 */
function MenuItemIcon({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuItemIconPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <MenuItemIconPrimitive
      data-menu-icon=''
      className={cn('flex shrink-0 items-center', className)}
      {...props}
    />
  )
}

function MenuRadioGroup<T extends string = string>(
  props: ComponentProps<typeof MenuRadioGroupPrimitive<T>>,
) {
  return <MenuRadioGroupPrimitive<T> {...props} />
}

/** One choice of a radio group: the picked one is tinted, with a medium label. */
function MenuRadioItem({
  className,
  ref,
  shortcut,
  children,
  ...props
}: Omit<ComponentProps<typeof MenuRadioItemPrimitive>, 'className' | 'children'> &
  ShortcutProps & {
    className?: string
    children?: ReactNode
  }) {
  return (
    <MenuRadioItemPrimitive
      data-menu-row=''
      ref={useShortcutRef(shortcut, ref)}
      className={cn(
        menuRowVariants(),
        menuRowHighlightClassName,
        'group/menu-row',
        menuPickedRowClassName,
        tickRoomRowClassName,
        className,
      )}
      {...props}
    >
      {children}
      {shortcut ? <MenuShortcut shortcut={shortcut} /> : null}
    </MenuRadioItemPrimitive>
  )
}

function MenuGroup(props: ComponentProps<typeof MenuGroupPrimitive>) {
  return <MenuGroupPrimitive {...props} />
}

/** A group's heading, which names it, lined up with the rows' text. */
function MenuGroupLabel({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuGroupLabelPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <MenuGroupLabelPrimitive className={cn(menuLabelClassName, className)} {...props} />
  )
}

/** The Separator's line between groups of rows, across the list's 4px margin. */
function MenuSeparator({
  className,
  ...props
}: Omit<ComponentProps<typeof MenuSeparatorPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <MenuSeparatorPrimitive
      className={cn(menuSeparatorClassName, className)}
      {...props}
    />
  )
}

interface ShortcutProps {
  /**
   * The keys that do the same as the row, as ui-sdk writes them, such as
   * `'mod+shift+d'`: shown as `Kbd`s at the row's end and given to it as
   * `aria-keyshortcuts`. A hint only: the app runs the shortcut.
   */
  shortcut?: string
}

/** A row's ref, which also says its `shortcut` as `aria-keyshortcuts`. */
function useShortcutRef<T extends Element>(shortcut: string | undefined, ref?: Ref<T>) {
  const ariaKeys = useAriaKeyshortcuts(shortcut)
  return useMemo(() => mergeRefs<T>(ariaKeys, ref), [ariaKeys, ref])
}

/**
 * A row's keys at its end, hidden from screen readers, which hear the row's
 * `aria-keyshortcuts`, and left out of a sheet, which opens on a touch screen. A row's `shortcut` draws it; use it yourself for a
 * hint of your own, such as a key you hold.
 */
function MenuShortcut({
  shortcut,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof MenuShortcutPrimitive>, 'className'> & {
  /** The keys, as a row's `shortcut` takes them: `'mod+shift+d'`. */
  shortcut?: string
  className?: string
}) {
  if (use(SheetContext)) return null
  return (
    <MenuShortcutPrimitive
      data-menu-shortcut=''
      className={cn(menuShortcutClassName, className)}
      {...props}
    >
      {children ?? <KbdGroup keys={shortcut} />}
    </MenuShortcutPrimitive>
  )
}

function MenuSub(props: ComponentProps<typeof MenuSubPrimitive>) {
  const trigger = useRef<HTMLElement | null>(null)
  return (
    <SubTriggerContext value={trigger}>
      <MenuSubPrimitive {...props} />
    </SubTriggerContext>
  )
}

/** The row that opens a submenu beside it, with a chevron at its end. */
function MenuSubTrigger({
  className,
  children,
  ref,
  ...props
}: Omit<ComponentProps<typeof MenuSubTriggerPrimitive>, 'className' | 'children'> & {
  className?: string
  children?: ReactNode
}) {
  const trigger = use(SubTriggerContext)
  const refs = useMemo(() => mergeRefs(ref, trigger), [ref, trigger])
  return (
    <MenuSubTriggerPrimitive
      ref={refs}
      data-menu-row=''
      data-variant='default'
      className={cn(
        menuRowVariants(),
        menuRowHighlightClassName,
        tintedRowTextClassName,
        tickRoomRowClassName,
        className,
      )}
      {...props}
    >
      {children}
      <MenuItemIconPrimitive
        mirror
        data-menu-chevron=''
        className='text-muted-foreground ms-auto flex shrink-0 items-center'
      >
        <IconPlaceholder
          aria-hidden
          lucide='ChevronRightIcon'
          tabler='IconChevronRight'
          hugeicons='ArrowRight01Icon'
          phosphor='CaretRightIcon'
          remixicon='RiArrowRightSLine'
        />
      </MenuItemIconPrimitive>
    </MenuSubTriggerPrimitive>
  )
}

/** Whether a menu at its narrowest, 12rem, fits on neither side of `row`, as on a phone. */
function lacksRoomBeside(row: HTMLElement, sideOffset: number) {
  const { left, right } = row.getBoundingClientRect()
  const page = document.documentElement
  const narrowest = 12 * (Number.parseFloat(getComputedStyle(page).fontSize) || 16)
  const room = Math.max(left, page.clientWidth - right)
  return room - sideOffset - POPUP_COLLISION_PADDING < narrowest
}

/**
 * A submenu's box: beside its row, with its first row level with it, or
 * under the row where neither side has room, so it never leaves the screen.
 */
function MenuSubContent({
  ref,
  side,
  sideOffset = 2,
  alignOffset,
  ...props
}: MenuContentProps) {
  const trigger = use(SubTriggerContext)
  const [popup, setPopup] = useState<HTMLElement | null>(null)
  const [under, setUnder] = useState(false)
  const refs = useMemo(() => mergeRefs(ref, setPopup), [ref])
  // Before the first paint, and again as the screen turns.
  useLayoutEffect(() => {
    if (!popup) return
    const measure = () => {
      const row = trigger?.current
      if (row) setUnder(lacksRoomBeside(row, Number(sideOffset)))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [popup, trigger, sideOffset])
  return (
    <MenuBox
      ref={refs}
      Content={MenuSubContentPrimitive}
      side={side ?? (under ? 'bottom' : undefined)}
      sideOffset={sideOffset}
      // Beside its row, up by the list's 4px margin and the surface's 1px ring, so its first row meets its trigger.
      alignOffset={alignOffset ?? (under ? 0 : -5)}
      {...props}
    />
  )
}

export {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuContextTrigger,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuRadioGroup,
  MenuRadioItem,
  MenuItemPair,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
}
