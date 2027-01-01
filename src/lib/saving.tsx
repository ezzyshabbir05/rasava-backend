import {
  createContext,
  type RefObject,
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

/*
 * A layer that a form sits in stays open while the form saves: closed, its
 * answer would come back to nobody, and a failure would never be read. The
 * Form says it is saving, the Dialog around it refuses to be closed until it
 * settles, and its Close parts can't be pressed.
 */

interface SavingLayer {
  /** Whether a form in the layer is saving. */
  saving: boolean
  /** The same, for an event to read. */
  savingRef: RefObject<number>
  /** Marks one form in the layer as saving, and returns what marks it done. */
  hold: () => () => void
}

export const SavingLayerContext = createContext<SavingLayer | null>(null)

/** A layer's side: its value for `SavingLayerContext`, which goes around what it holds. */
export function useSavingLayer(): SavingLayer {
  const savingRef = useRef(0)
  const [saving, setSaving] = useState(false)
  const hold = useCallback(() => {
    savingRef.current += 1
    setSaving(true)
    return () => {
      savingRef.current -= 1
      setSaving(savingRef.current > 0)
    }
  }, [])
  return useMemo(() => ({ saving, savingRef, hold }), [saving, hold])
}

/** A form's side: holds the layer around it, if there is one, while `saving`. */
export function useHoldLayer(saving: boolean) {
  const hold = use(SavingLayerContext)?.hold
  useLayoutEffect(() => (saving ? hold?.() : undefined), [saving, hold])
}

/** Holds the layer around it while `saving`, for a dialog that saves from a plain Button, with no Form. */
export function HoldLayer({ saving }: { saving: boolean }) {
  useHoldLayer(saving)
  return null
}

/** Whether the layer around it holds a form that is saving. */
export function useLayerSaving(): boolean {
  return use(SavingLayerContext)?.saving ?? false
}
