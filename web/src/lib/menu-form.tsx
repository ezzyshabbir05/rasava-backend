'use client'

import type { ChangeDetails } from '@ui-sdk/core'
import {
  type ComponentType,
  createContext,
  type MouseEventHandler,
  type ReactElement,
  type ReactNode,
  type Ref,
  use,
  useState,
  useSyncExternalStore,
} from 'react'

/*
 * A control drawn as the menu row it stands for. In a Toolbar's More menu, a
 * Toolbar button becomes a plain row and a Toggle a checkbox row, each keeping
 * its own value and callbacks. The Toolbar hands down the Menu's parts, so a
 * Toggle doesn't install the Menu. A part that can be drawn so marks its
 * element `data-menu-row`: anything else stays where it is.
 */

type MenuRowChange = ChangeDetails<'item-press' | 'imperative'>

interface MenuRowProps {
  disabled?: boolean
  children?: ReactNode
}

/** What a control passes on to its row: its id, its data and ARIA attributes, and its click. */
interface RowAttributes {
  id?: string
  onClick?: MouseEventHandler<HTMLElement>
  [data: `data-${string}`]: unknown
  [aria: `aria-${string}`]: unknown
}

interface MenuForm {
  Item: ComponentType<
    MenuRowProps &
      RowAttributes & {
        ref?: Ref<HTMLDivElement>
        destructive?: boolean
        onSelect?: (event: Event) => unknown
        render?: ReactElement
      }
  >
  CheckboxItem: ComponentType<
    MenuRowProps &
      RowAttributes & {
        /** Names the row in the menu's own `onCheckedChange`. */
        value: string
        checked?: boolean
        onCheckedChange?: (checked: boolean, details: MenuRowChange) => void
      }
  >
  Group: ComponentType<{ 'aria-label'?: string; children?: ReactNode }>
  Separator: ComponentType
  Icon: ComponentType<{ children?: ReactNode }>
}

/** The Menu's parts while a control is drawn as a row, or null where it is itself. */
const MenuFormContext = createContext<MenuForm | null>(null)

/** Whether an icon is already inside the row's icon slot. */
const RowIconContext = createContext(false)

/**
 * A row's icon and words. An icon-only control's children are its icon, and
 * its `aria-label` the words, so the row says what the button only showed.
 */
function MenuRowContent({
  form,
  label,
  children,
}: {
  form: MenuForm
  label: string | undefined
  children: RowChildren
}) {
  const own = rowChildren(children)
  if (!label) return own
  return (
    <>
      <RowIcon form={form}>{own}</RowIcon>
      {label}
    </>
  )
}

/** An icon in the row's icon slot, once, wherever it sits in the row. */
function RowIcon({ form, children }: { form: MenuForm; children: ReactNode }) {
  if (use(RowIconContext)) return children
  return (
    <form.Icon>
      <RowIconContext value>{children}</RowIconContext>
    </form.Icon>
  )
}

/** A part's children, which may be drawn from its state: a row has no such state, so those draw nothing. */
type RowChildren = ReactNode | ((state: never) => ReactNode)

function rowChildren(children: RowChildren): ReactNode {
  return typeof children === 'function' ? null : children
}

/** The attributes a row takes from a control's props: its id, data and ARIA attributes, and its click. */
function rowAttributes(props: object): RowAttributes {
  return Object.fromEntries(
    Object.entries(props).filter(
      ([name]) =>
        name === 'id' ||
        name === 'onClick' ||
        name.startsWith('data-') ||
        name.startsWith('aria-'),
    ),
  )
}

/*
 * The state a control keeps for itself, held where both its forms reach it:
 * a Toolbar item's pressed toggle stays pressed as it moves to More and back.
 */
interface HeldStore {
  get: (key: string) => unknown
  set: (key: string, value: unknown) => void
  subscribe: (listener: () => void) => () => void
}

/** The store and the item's key, inside a Toolbar item; null elsewhere. */
const HeldStateContext = createContext<{ store: HeldStore; item: string } | null>(null)

function createHeldStore(): HeldStore {
  const values = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  return {
    get: (key) => values.get(key),
    set: (key, value) => {
      values.set(key, value)
      listeners.forEach((listener) => listener())
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

const noSubscribe = () => () => {}

/**
 * A control's own state, from `initial`. In a Toolbar item the Toolbar holds
 * it under the item and `name`, so both the control and its row read and set
 * one value; elsewhere `held` is false and the control keeps its own as before.
 */
function useHeldState<Value>(
  name: string,
  initial: Value,
): { value: Value; set: (value: Value) => void; held: boolean } {
  const context = use(HeldStateContext)
  const [own, setOwn] = useState(initial)
  const key = context ? `${context.item}/${name}` : ''
  const stored = useSyncExternalStore(
    context?.store.subscribe ?? noSubscribe,
    () => context?.store.get(key),
    () => undefined,
  )
  if (!context) return { value: own, set: setOwn, held: false }
  return {
    value: stored === undefined ? initial : (stored as Value),
    set: (value) => context.store.set(key, value),
    held: true,
  }
}

export {
  createHeldStore,
  HeldStateContext,
  MenuFormContext,
  MenuRowContent,
  RowIcon,
  rowAttributes,
  rowChildren,
  useHeldState,
}
export type { HeldStore, MenuForm, MenuRowChange }
