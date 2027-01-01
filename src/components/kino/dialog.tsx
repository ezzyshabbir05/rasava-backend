'use client'

import { Button } from '@/components/kino/button'
import {
  PanelCloseIcon,
  PanelSurface,
  panelAboveKeyboardClassName,
  panelBodyClassName,
  panelBodyContentClassName,
  panelBodyFrameClassName,
  panelCloseClassName,
  panelDescriptionClassName,
  panelDialogClassName,
  panelFooterClassName,
  panelFooterTint,
  panelHeaderClassName,
  panelOverlayClassName,
  panelTitleVariants,
  useScrollRegion,
  useTriggerId,
} from '@/lib/panel'
import { mergeRefs } from '@/lib/refs'
import { SavingLayerContext, useLayerSaving, useSavingLayer } from '@/lib/saving'
import type { DialogContentState } from '@ui-sdk/react/dialog'
import {
  Dialog as DialogPrimitive,
  DialogBackdrop as DialogBackdropPrimitive,
  DialogClose as DialogClosePrimitive,
  DialogContent as DialogContentPrimitive,
  DialogDescription as DialogDescriptionPrimitive,
  DialogTitle as DialogTitlePrimitive,
  DialogTrigger as DialogTriggerPrimitive,
} from '@ui-sdk/react/dialog'
import { type PartProps, renderElement } from '@ui-sdk/react/primitive'
import type { VariantProps } from 'class-variance-authority'
import { type ComponentProps, type ReactNode, useMemo, useRef } from 'react'

import { cn } from '@/lib/utils'

/** The ways a person closes a dialog, refused while a form in it saves. A close your code asks for still goes through. */
const byPerson: ReadonlySet<string> = new Set([
  'close-press',
  'escape-key',
  'outside-press',
  'back',
  'swipe',
  'shortcut',
  'trigger-press',
])

function Dialog({ onOpenChange, ...props }: ComponentProps<typeof DialogPrimitive>) {
  const layer = useSavingLayer()
  return (
    <SavingLayerContext value={layer}>
      <DialogPrimitive
        onOpenChange={(open, details) => {
          if (!open && layer.savingRef.current > 0 && byPerson.has(details.reason)) {
            details.cancel()
            return
          }
          onOpenChange?.(open, details)
        }}
        {...props}
      />
    </SavingLayerContext>
  )
}

function DialogTrigger(props: ComponentProps<typeof DialogTriggerPrimitive>) {
  const id = useTriggerId()
  return <DialogTriggerPrimitive id={id} {...props} />
}

/** Closes the dialog. It can't be pressed while a form in the dialog saves. */
function DialogClose(props: ComponentProps<typeof DialogClosePrimitive>) {
  const saving = useLayerSaving()
  return (
    <DialogClosePrimitive
      {...(saving ? { 'aria-disabled': true, 'data-disabled': '' } : null)}
      {...props}
    />
  )
}

/**
 * The dim behind the dialog. A dialog opened from another one leaves its
 * dim out: the one below already dims the page, and steps back itself.
 */
function DialogBackdrop({
  className,
  ...props
}: Omit<ComponentProps<typeof DialogBackdropPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <DialogBackdropPrimitive
      className={cn(
        panelOverlayClassName,
        'data-nested:invisible has-[~[data-instant]]:transition-none',
        className,
      )}
      {...props}
    />
  )
}

/**
 * The centred dialog with its dim. When its content changes height while it
 * is open, the box resizes and the footer stays on its bottom edge.
 * `className` goes to the box; `children` are its parts, or a function of
 * its state that returns them, such as to read the `payload` a trigger
 * passed. With `bare`, it is the box alone, laid out by its own classes, for
 * a dialog that isn't centred over the page, such as a chat window in a
 * corner. With `data-instant`, it opens and closes at once, with its dim,
 * for a dialog a key opens many times a day, such as the Command menu.
 */
function DialogContent<Payload = unknown>({
  className,
  children,
  showCloseButton = true,
  bare = false,
  inline,
  ref,
  ...props
}: Omit<
  ComponentProps<typeof DialogContentPrimitive<Payload>>,
  'className' | 'children'
> & {
  className?: string
  children?: ReactNode | ((state: DialogContentState<Payload>) => ReactNode)
  showCloseButton?: boolean
  bare?: boolean
}) {
  const parts = (state: DialogContentState<Payload>) =>
    typeof children === 'function' ? children(state) : children
  if (bare) {
    return (
      <DialogContentPrimitive<Payload>
        ref={ref}
        inline={inline}
        className={cn('focus-visible:outline-hidden', className)}
        {...props}
      >
        {parts}
      </DialogContentPrimitive>
    )
  }
  return (
    <>
      <DialogBackdrop />
      <DialogContentPrimitive<Payload>
        ref={ref}
        inline={inline}
        className={cn(
          panelDialogClassName,
          !inline && panelAboveKeyboardClassName,
          panelFooterTint,
          'data-instant:transition-none',
          className,
        )}
        {...props}
      >
        {(state) => (
          <PanelSurface
            closeButton={
              showCloseButton ? (
                <DialogClose
                  render={
                    <Button
                      variant='ghost'
                      size='icon-sm'
                      className={panelCloseClassName}
                    />
                  }
                  aria-label='Close'
                >
                  <PanelCloseIcon />
                </DialogClose>
              ) : null
            }
          >
            {parts(state)}
          </PanelSurface>
        )}
      </DialogContentPrimitive>
    </>
  )
}

function DialogHeader({
  className,
  render,
  ...props
}: Omit<PartProps<'div'>, 'className'> & { className?: string }) {
  return renderElement(
    'div',
    {
      'data-slot': 'dialog-header',
      className: cn(panelHeaderClassName, className),
      ...props,
    },
    render,
  )
}

function DialogTitle({
  className,
  size,
  ...props
}: Omit<ComponentProps<typeof DialogTitlePrimitive>, 'className'> &
  VariantProps<typeof panelTitleVariants> & {
    className?: string
  }) {
  return (
    <DialogTitlePrimitive
      className={cn(panelTitleVariants({ size }), className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: Omit<ComponentProps<typeof DialogDescriptionPrimitive>, 'className'> & {
  className?: string
}) {
  return (
    <DialogDescriptionPrimitive
      className={cn(panelDescriptionClassName, className)}
      {...props}
    />
  )
}

/**
 * What scrolls when the dialog is taller than the screen, between the header
 * and the footer. `className` goes to its content, every other prop to the
 * element that scrolls. While it scrolls it takes focus, so the keyboard can
 * scroll it, as a region named by the dialog's title.
 */
function DialogBody({ className, children, ref, ...props }: ComponentProps<'div'>) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollRegion = useScrollRegion(scrollerRef, contentRef)
  const own = useMemo(() => mergeRefs(scrollerRef, ref), [ref])

  return (
    <div
      data-panel='body'
      className={cn(
        panelBodyFrameClassName,
        '[@container_(height<28rem)]:flex-none [@media(height<28rem)]:flex-none',
      )}
    >
      <div
        ref={own}
        data-slot='dialog-body'
        {...scrollRegion}
        className={cn(
          panelBodyClassName,
          '[@container_(height<28rem)]:flex-none [@container_(height<28rem)]:overflow-visible [@media(height<28rem)]:flex-none [@media(height<28rem)]:overflow-visible',
        )}
        {...props}
      >
        <div
          ref={contentRef}
          data-slot='dialog-body-content'
          className={cn(panelBodyContentClassName, className)}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

function DialogFooter({
  className,
  render,
  ...props
}: Omit<PartProps<'div'>, 'className'> & { className?: string }) {
  return renderElement(
    'div',
    {
      'data-slot': 'dialog-footer',
      'data-panel': 'footer',
      className: cn(panelFooterClassName, className),
      ...props,
    },
    render,
  )
}

export {
  Dialog,
  DialogBackdrop,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
}
