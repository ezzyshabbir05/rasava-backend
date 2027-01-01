'use client'

import { separatorVariants } from '@/components/kino/separator'
import { IconPlaceholder } from '@/components/icon-placeholder'
import { sunkColorClassName, tintedRowTextClassName } from '@/lib/highlight'
import { cva } from 'class-variance-authority'
import type { ComponentProps, ReactNode } from 'react'

import { cn } from '@/lib/utils'

/*
 * What the lists of rows share, the Menu's and every list you pick from
 * (Select, Listbox, Combobox, Command, Tree): the rows, their ticks and
 * headings, and how a row lights under the pointer and the keys.
 */

/**
 * A menu's row lit where ui-sdk highlights it (`data-highlighted`, under the
 * pointer and the keys): the rows' tint, or red's own on a destructive row
 * (`data-variant`), and the system's own colour under forced colours. It
 * shows at once and fades out on `exit`, and holds while its popup fades, so
 * nothing changes inside a box that leaves.
 */
const menuRowHighlightClassName =
  'transition-[color,background-color] duration-(--motion-exit-duration) ease-(--motion-exit-fade-easing) group-data-ending-style/popup:delay-[calc(var(--motion-exit-duration)*0.5)] data-highlighted:transition-none data-highlighted:bg-hover data-[variant=destructive]:data-highlighted:bg-destructive/10 dark:data-[variant=destructive]:data-highlighted:bg-destructive/20 forced-colors:data-highlighted:bg-[Highlight]!'

const menuRowVariants = cva(
  // overflow-wrap: anywhere lets a URL or an ID break, so a long label wraps
  // to the next line and is read in full.
  "relative flex min-h-(--control-height-sm) cursor-default items-center gap-2 has-[>[data-row-picture]]:gap-3 rounded-(--item-radius) px-(--control-padding) py-1 text-start text-sm [overflow-wrap:anywhere] select-none focus:outline-hidden data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 forced-colors:data-highlighted:text-[HighlightText] forced-colors:data-highlighted:forced-color-adjust-none forced-colors:data-highlighted:**:text-[HighlightText]",
  {
    variants: {
      variant: {
        default:
          '[&>:is(svg,[data-menu-icon])]:text-muted-foreground data-highlighted:text-foreground',
        // A fifth of the foreground takes the text past 4.5:1 on its tint, as on the Button.
        destructive:
          'text-[color-mix(in_oklch,var(--destructive),var(--foreground)_20%)] [&>:is(svg,[data-menu-icon])]:text-current',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

/** The tick: it scales in when picked and out when cleared. */
const menuIndicatorClassName =
  'grid place-items-center transition-[opacity,scale] duration-(--motion-enter-duration) ease-(--motion-enter-easing) data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 data-ending-style:duration-(--motion-exit-duration) data-ending-style:ease-(--motion-exit-easing) motion-reduce:scale-100 motion-reduce:data-starting-style:scale-100 motion-reduce:data-ending-style:scale-100'

/**
 * The tick of a ui-sdk list's item, kept mounted (`keepMounted`): it scales
 * in when its item is picked (`data-selected`) and out when cleared, turning
 * back from where it is.
 */
const listIndicatorClassName =
  'grid place-items-center opacity-0 transition-[opacity,scale] duration-(--motion-exit-duration) ease-(--motion-exit-easing) motion-safe:scale-95 [&:is([data-selected],[data-checked])]:opacity-100 [&:is([data-selected],[data-checked])]:duration-(--motion-enter-duration) [&:is([data-selected],[data-checked])]:ease-(--motion-enter-easing) motion-safe:[&:is([data-selected],[data-checked])]:scale-100'

/*
 * Where the tick sits: last in its row, at the row's end, after any shortcut
 * or text at the end, so no row keeps an empty gutter at its start. One line
 * tall, so it sits on the label's first line in a row that holds its items to
 * the top (the Tree's).
 */
const menuIndicatorSlot =
  'ms-auto grid h-lh w-4 shrink-0 place-items-center [[data-menu-shortcut]~&]:ms-0'

/** The tick of a picked row. */
function MenuTick() {
  return (
    <IconPlaceholder
      lucide='CheckIcon'
      tabler='IconCheck'
      hugeicons='Tick02Icon'
      phosphor='CheckIcon'
      remixicon='RiCheckLine'
      aria-hidden
      className='text-foreground forced-colors:text-current'
    />
  )
}

/**
 * The picked row of a radio group: sunk, a tint a step deeper than the highlight's,
 * so the two never read as one, and a medium label, so it shows by more than
 * colour (its muted asides, such as a shortcut, stay regular). No mark beside it keeps a gap on every other row. Under forced
 * colours, where the highlight takes the system's colour, it is outlined.
 */
const menuPickedRowClassName = cn(
  tintedRowTextClassName,
  sunkColorClassName,
  // Its grey is a layer, so a lit pick shows it over the tint.
  'aria-checked:bg-[image:linear-gradient(var(--sunk),var(--sunk))] aria-[current=true]:bg-[image:linear-gradient(var(--sunk),var(--sunk))]',
  'aria-checked:font-medium aria-[current=true]:font-medium aria-checked:[&_.text-muted-foreground]:font-normal aria-[current=true]:[&_.text-muted-foreground]:font-normal',
  'forced-colors:aria-checked:outline-1 forced-colors:aria-checked:-outline-offset-1 forced-colors:aria-checked:outline-[CanvasText] forced-colors:aria-[current=true]:outline-1 forced-colors:aria-[current=true]:-outline-offset-1 forced-colors:aria-[current=true]:outline-[CanvasText]',
)

/** A group's heading, lined up with the rows' text. */
const menuLabelClassName =
  'text-muted-foreground px-(--control-padding) pt-2 pb-1 text-xs font-medium'

/*
 * A line in the box where the rows would be, for a list with nothing to
 * show. Kept mounted, so what it announces is heard, and filled only when it
 * has something to say: until then it takes no room.
 */
const menuNoticeClassName =
  'text-muted-foreground flex items-center justify-center gap-2 px-(--control-padding) text-center text-sm [overflow-wrap:anywhere] not-empty:min-h-20 not-empty:flex-1 not-empty:py-4'

/** The Separator's line between groups of rows, across the list's 4px margin. */
const menuSeparatorClassName = cn(separatorVariants(), '-mx-1 my-1 w-auto')

/** A shortcut at a row's end, such as `Kbd` keys or an aside. */
// Muted text on the highlight falls under 4.5:1, so it takes the row's colour there.
const rowAsideClassName =
  'text-muted-foreground in-data-highlighted:text-foreground/80 forced-colors:in-data-highlighted:text-[HighlightText]'

const menuShortcutClassName = cn(
  rowAsideClassName,
  'ms-auto shrink-0 ps-4 text-xs whitespace-nowrap tabular-nums',
)

/** A shortcut or an aside at the end of a list's row that isn't a menu's, such as a Command's. */
function RowShortcut({ className, children, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-menu-shortcut=''
      className={cn(menuShortcutClassName, className)}
      {...props}
    >
      {/* Keys read left to right in a right-to-left list too. */}
      <span dir='ltr'>{children}</span>
    </span>
  )
}

/**
 * The frame of a photo in a list's row, such as a product: a muted fill while
 * it loads, and a faint line inside its edge so a pale photo doesn't melt into
 * the row. It takes its size and corner where it is used.
 */
const rowPictureFrameClassName =
  "bg-muted relative shrink-0 overflow-hidden after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-foreground/10 after:ring-inset after:content-['']"

/**
 * A photo before a row's text, 4:5 and as tall as two lines, such as a
 * product in a search's suggestions. A row that holds one is that much
 * taller and leaves more room after it.
 */
function RowPicture({ className, alt = '', ...props }: ComponentProps<'img'>) {
  return (
    <span
      data-row-picture=''
      className={cn(
        rowPictureFrameClassName,
        // The row's corner less its `py-1`, so the two curves follow each other.
        'aspect-4/5 h-11 rounded-[max(0px,calc(var(--item-radius)-0.25rem))]',
        className,
      )}
    >
      {/* oxlint-disable-next-line next/no-img-element -- a registry part works in any React project, not only Next.js. */}
      <img
        alt={alt}
        loading='lazy'
        decoding='async'
        draggable={false}
        className='size-full object-cover'
        {...props}
      />
    </span>
  )
}

/** A row's text with a line under it in muted, such as a product's category: `children` is the row's text part. */
function RowLines({
  description,
  children,
}: {
  description?: ReactNode
  children: ReactNode
}) {
  if (description === undefined) return children
  return (
    <span data-row-lines='' className='flex min-w-0 flex-col'>
      {/* Joins the description to the text in the row's name. */}
      {children} <span className={cn(rowAsideClassName, 'text-xs')}>{description}</span>
    </span>
  )
}

// Letters that match in muted words take the text's colour, as in the row's text.
const mutedMatchClassName =
  'in-data-highlighted:[&_mark]:text-foreground [&_mark]:text-foreground forced-colors:in-data-highlighted:[&_mark]:text-[HighlightText]'

/** A row's text with muted words after it on its line, such as a country: `aside` is the row's text part again, holding them. */
function RowWords({ aside, children }: { aside?: ReactNode; children: ReactNode }) {
  if (aside === undefined) return children
  return (
    // Wrapped, the aside starts on the next line flush with the text.
    <span className='flex min-w-0 flex-wrap gap-x-2'>
      {/* The space joins the aside to the text in the row's name. */}
      {children} {aside}
    </span>
  )
}

export {
  menuRowHighlightClassName,
  MenuTick,
  RowLines,
  RowPicture,
  RowShortcut,
  RowWords,
  rowAsideClassName,
  rowPictureFrameClassName,
  listIndicatorClassName,
  menuIndicatorClassName,
  menuIndicatorSlot,
  menuLabelClassName,
  menuNoticeClassName,
  menuPickedRowClassName,
  menuRowVariants,
  menuSeparatorClassName,
  menuShortcutClassName,
  mutedMatchClassName,
}
