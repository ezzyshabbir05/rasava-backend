'use client'

import { IconPlaceholder } from '@/components/icon-placeholder'
import { markMounted } from '@/lib/refs'
import {
  InputGroup as InputGroupPrimitive,
  Input as InputPrimitive,
} from '@ui-sdk/react/input'
import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps, PointerEvent } from 'react'

import { cn } from '@/lib/utils'

/*
 * A field's size, as variables its box sets and every part inside reads:
 * `--field-height` is the control's height inside the box's 1px borders, so
 * a field stands as tall as a Button of the same size; `--field-text` and
 * `--field-leading` are the value's text, and `--field-aside-text` and
 * `--field-aside-leading` the text beside it, such as a unit. Below `md`
 * the value is 16px, so a phone doesn't zoom in on it. The buttons in a box
 * keep their own size, as its icons do.
 */
const fieldSizes = {
  sm: '[--field-height:calc(var(--control-height-sm)-2px)] [--field-text:var(--text-base)] [--field-leading:var(--text-base--line-height)] md:[--field-text:var(--text-sm)] md:[--field-leading:var(--text-sm--line-height)] [--field-aside-text:var(--text-sm)] [--field-aside-leading:var(--text-sm--line-height)]',
  default:
    '[--field-height:calc(var(--control-height)-2px)] [--field-text:var(--text-base)] [--field-leading:var(--text-base--line-height)] md:[--field-text:var(--text-sm)] md:[--field-leading:var(--text-sm--line-height)] [--field-aside-text:var(--text-sm)] [--field-aside-leading:var(--text-sm--line-height)]',
  lg: '[--field-height:calc(var(--control-height-lg)-2px)] [--field-text:var(--text-base)] [--field-leading:var(--text-base--line-height)] [--field-aside-text:var(--text-base)] [--field-aside-leading:var(--text-base--line-height)]',
}

/** The value's text at its box's size, and at the default size with no box around it. */
const fieldTextClassName =
  'text-[length:var(--field-text,var(--text-base))]/[var(--field-leading,var(--text-base--line-height))] md:text-[length:var(--field-text,var(--text-sm))]/[var(--field-leading,var(--text-sm--line-height))]'

/** Text beside the value, such as a unit or a message, at its box's size. */
const fieldAsideTextClassName =
  'text-[length:var(--field-aside-text,var(--text-sm))]/[var(--field-aside-leading,var(--text-sm--line-height))]'

/*
 * The box every text control sits in: Input, Textarea, Input group, Number
 * input, Native select and the OTP input's slots. It reads its state from
 * the control inside it, so it works in a Field or on its own; a hidden
 * input that only holds a form's value, such as a File input's, isn't it.
 * It rings for what is typed in or picked from (an Inline edit's text, which
 * opens its field, too). Anything else inside, such as a Button, a Toggle or
 * a chip, draws its own ring. `--field-ring` is the ring's colour and
 * `--field-halo` how strong the halo around it is.
 */
const inputBoxLook =
  "rounded-(--control-radius) border border-input bg-transparent shadow-xs transition-[color,background-color,border-color,box-shadow] duration-(--motion-press-duration) ease-(--motion-press-fade-easing) [--field-halo:50%] [--field-ring:var(--ring)] has-[:where(input,textarea,select,[contenteditable=true],[role=spinbutton],[data-slot=inline-edit-text]):focus-visible]:border-(color:--field-ring) has-[:where(input,textarea,select,[contenteditable=true],[role=spinbutton],[data-slot=inline-edit-text]):focus-visible]:ring-3 has-[:where(input,textarea,select,[contenteditable=true],[role=spinbutton],[data-slot=inline-edit-text]):focus-visible]:ring-(color:--field-ring)/(--field-halo) has-aria-invalid:border-destructive has-aria-invalid:[--field-halo:20%] has-aria-invalid:[--field-ring:var(--destructive)] forced-colors:has-aria-invalid:outline-2 forced-colors:has-aria-invalid:outline-offset-1 forced-colors:has-aria-invalid:outline-dashed dark:bg-input/30 dark:has-aria-invalid:border-destructive/70 dark:has-aria-invalid:[--field-halo:40%] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-']):not(:is(button,[data-slot=button]):is([data-variant=default],[data-variant=destructive],[data-variant=faint],[aria-pressed])_*)]:text-muted-foreground"

/** What a box with one control in it reads from that control: its invalid mark, and its disabled state. */
const oneControlClassName =
  'group/input has-[:is(input:not([aria-hidden=true]),textarea,select):disabled]:pointer-events-none has-[:is(input:not([aria-hidden=true]),textarea,select):disabled]:opacity-50 has-[:is(input,textarea,select)[aria-disabled=true]]:opacity-50'

const inputBoxVariants = cva('relative flex min-w-0 items-center', {
  variants: {
    variant: {
      /** One control, in its own border, fill and ring. */
      box: cn(oneControlClassName, inputBoxLook),
      /** One control with none of them, in a `surface`, which draws them once. */
      inset: oneControlClassName,
      /** The box around several controls, such as the Composer's: each shows its own mark and fades itself. */
      surface: inputBoxLook,
    },
    size: fieldSizes,
  },
  defaultVariants: { variant: 'box', size: 'default' },
})

/** Whether a text control draws its own box, or sits `inset` in one around more. */
type InputBoxVariant = 'box' | 'inset'

/** A box's size: `lg` stands as tall as a large Button, with its value at `text-base`. */
type InputBoxSize = NonNullable<VariantProps<typeof inputBoxVariants>['size']>

/**
 * The text inside a box, at the control's height. A search box hides the
 * browser's own clear button, which only some browsers draw and none lets us
 * style: a clear button is an `InputGroupButton`, as in the docs.
 */
const inputControlClassName = cn(
  '[&::-webkit-search-cancel-button]:appearance-none h-(--field-height) w-full min-w-0 flex-1 bg-transparent px-(--control-padding) focus-visible:outline-hidden read-only:text-muted-foreground',
  'placeholder:text-muted-foreground placeholder-shown:text-ellipsis',
  fieldTextClassName,
)

/** The value's face: `mono` for keys, codes and IDs. Its size stays the field's. */
const fieldFontVariants = cva('', {
  variants: { font: { sans: '', mono: 'font-mono' } },
  defaultVariants: { font: 'sans' },
})

/** A control's face, which `Input`, `Textarea` and the Input group's controls take. */
type FieldFont = NonNullable<VariantProps<typeof fieldFontVariants>['font']>

/**
 * A press on a box, outside its value and its buttons, puts the caret in the
 * value as the press starts, so a focused value never blurs and comes back.
 */
function focusControl(event: PointerEvent<HTMLElement>) {
  const box = event.currentTarget
  const target = event.target as HTMLElement
  // A popup opened from a part in the box, such as a currency picker's list,
  // sits inside it in the page: a press there isn't on the box.
  const inPopup = (element: Element) => {
    const popup = element.closest('[data-presentation]')
    return popup !== null && box.contains(popup)
  }
  if (target.closest('input, textarea, select, button, a, [data-slot*=scrub]')) return
  if (inPopup(target)) return
  // Not a part's own hidden input, such as a Combobox's or a field's form value.
  const control = [
    ...box.querySelectorAll<HTMLElement>(
      ':is(input, textarea, select):not([type=hidden], [aria-hidden=true])',
    ),
  ].find((each) => !inPopup(each))
  if (!control) return
  event.preventDefault()
  control.focus()
}

/**
 * The mark an invalid control shows, so an error isn't told by colour alone:
 * in a box whose control is invalid, or inside an invalid control, such as a
 * select's trigger.
 */
function InputInvalidIcon({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      ref={markMounted}
      data-slot='input-invalid-icon'
      aria-hidden
      className={cn(
        // It scales in on `enter` and out on `exit`, and turns back from
        // where it is; one that is invalid on page load is simply there.
        'text-destructive hidden shrink-0 items-center pe-(--control-padding) opacity-0 transition-[opacity,scale,display] transition-discrete duration-(--motion-exit-duration) ease-(--motion-exit-easing) group-has-aria-invalid/input:flex motion-safe:group-has-aria-invalid/input:scale-100 group-has-aria-invalid/input:opacity-100 group-has-aria-invalid/input:duration-(--motion-enter-duration) group-has-aria-invalid/input:ease-(--motion-enter-easing) in-aria-invalid:flex motion-safe:in-aria-invalid:scale-100 in-aria-invalid:opacity-100 in-aria-invalid:duration-(--motion-enter-duration) in-aria-invalid:ease-(--motion-enter-easing) data-mounted:starting:opacity-0 motion-safe:scale-95 motion-safe:data-mounted:starting:scale-95',
        className,
      )}
      {...props}
    >
      {/* Its own colour class, so the box's muted icon colour skips it. */}
      <IconPlaceholder
        className='text-destructive'
        lucide='CircleXIcon'
        tabler='IconCircleX'
        hugeicons='CancelCircleIcon'
        phosphor='XCircleIcon'
        remixicon='RiCloseCircleLine'
        aria-hidden
      />
    </span>
  )
}

type InputControlProps = Omit<ComponentProps<typeof InputPrimitive>, 'className'> & {
  className?: string
  font?: FieldFont
}

/** ui-sdk's `<input>` alone, at the control's height, for a box of your own. */
function InputControl({ className, font, ...props }: InputControlProps) {
  return (
    <InputPrimitive
      className={cn(inputControlClassName, fieldFontVariants({ font }), className)}
      {...props}
    />
  )
}

/**
 * The box the input sits in, with its invalid mark; the props go to the
 * input, `className`, `variant` and `size` to the box. `size` is the box's,
 * never the HTML attribute that sets an input's width in letters; an `inset`
 * one takes the size of the box around it.
 */
function Input({
  className,
  variant = 'box',
  size,
  ...props
}: Omit<InputControlProps, 'size'> & {
  variant?: InputBoxVariant
  size?: InputBoxSize
}) {
  return (
    <InputGroupPrimitive
      onPointerDown={focusControl}
      className={cn(
        inputBoxVariants({ variant, size: variant === 'inset' ? null : size }),
        'cursor-text text-start',
        className,
      )}
    >
      <InputControl {...props} />
      <InputInvalidIcon />
    </InputGroupPrimitive>
  )
}

/*
 * A field's Clear button, a ghost icon Button marked `data-field-clear`: it
 * fades in on `enter` and out on `exit` where it is, and turns back from
 * where it is; a press still answers on `press`. Scoped to its attribute, so
 * it wins over the Button's own transition. With less motion it doesn't
 * scale, so only the fade and colours move.
 */
const fieldClearClassName =
  'data-starting-style:opacity-0 data-ending-style:opacity-0 motion-safe:data-field-clear:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing),scale_var(--motion-press-duration)_var(--motion-press-easing),color_var(--motion-press-duration)_var(--motion-press-fade-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing),box-shadow_var(--motion-press-duration)_var(--motion-press-fade-easing)] motion-reduce:data-field-clear:[transition:opacity_var(--motion-enter-duration)_var(--motion-enter-easing),color_var(--motion-press-duration)_var(--motion-press-fade-easing),background-color_var(--motion-press-duration)_var(--motion-press-fade-easing),box-shadow_var(--motion-press-duration)_var(--motion-press-fade-easing)] data-ending-style:data-field-clear:[transition:opacity_var(--motion-exit-duration)_var(--motion-exit-easing)]'

/*
 * A search pinned above a popup's rows, as one line: its icon, then the text
 * at the large control's height, with a rule under it that takes the ring's
 * colour while the text has focus. The Command and the menus' search.
 */
const searchLineClassName =
  'flex shrink-0 items-center gap-2 border-b border-line px-[calc(var(--control-padding)+0.25rem)] has-focus-visible:border-ring'

const searchLineInputClassName = cn(inputControlClassName, 'h-(--control-height-lg) px-0')

/** The search line's icon. */
const searchLineIcon = (
  <IconPlaceholder
    lucide='SearchIcon'
    tabler='IconSearch'
    hugeicons='Search01Icon'
    phosphor='MagnifyingGlassIcon'
    remixicon='RiSearchLine'
    aria-hidden
    className='text-muted-foreground size-4 shrink-0'
  />
)

export {
  fieldAsideTextClassName,
  fieldClearClassName,
  fieldFontVariants,
  fieldTextClassName,
  focusControl,
  Input,
  InputControl,
  InputInvalidIcon,
  inputBoxVariants,
  inputControlClassName,
  searchLineClassName,
  searchLineIcon,
  searchLineInputClassName,
}
export type { FieldFont, InputBoxSize, InputBoxVariant }
