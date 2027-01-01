'use client'

import { Badge } from '@/components/kino/badge'
import { IconPlaceholder } from '@/components/icon-placeholder'
import { Swap } from '@/lib/swap'
import { createContext, type ReactNode, use } from 'react'

import { cn } from '@/lib/utils'

/*
 * A change since the period before, as a badge: an arrow that turns to the
 * new direction and the change's size, which rolls, in green when it is good
 * news and red when it isn't, or a word such as "New" with nothing to compare
 * with. A KPI's change and a leaderboard's places moved share it.
 */

/** Which way it moved; none when there is nothing before to compare with. */
type ChangeDirection = 'up' | 'down' | 'flat' | 'none'

/** Whether the change is good news. */
type ChangeTone = 'positive' | 'warning' | 'negative' | 'neutral'

/**
 * The arrow's turn from pointing up and on: no change points on, down points
 * down and on. Mirrored in right to left, it turns the other way to do so.
 */
const ARROW_TURN: Record<ChangeDirection, string> = {
  up: 'rotate-0',
  flat: 'rotate-[calc(var(--dir)*45deg)]',
  down: 'rotate-[calc(var(--dir)*90deg)]',
  none: 'rotate-[calc(var(--dir)*45deg)]',
}

/** The Badge variant that shows each tone. */
const toneBadgeVariant: Record<
  ChangeTone,
  'success' | 'warning' | 'destructive' | 'secondary'
> = {
  positive: 'success',
  warning: 'warning',
  negative: 'destructive',
  neutral: 'secondary',
}

const SizeContext = createContext<{
  size: number | null
  render: (size: number) => ReactNode
}>({ size: null, render: () => null })

/**
 * The change's size. It takes no props, so the Swap around it sees the same
 * content as the size changes, and the number rolls instead.
 */
function ChangeSize() {
  const { size, render } = use(SizeContext)
  // Isolated, so right to left keeps the number before its word: "8.0 pts".
  return size === null ? null : <bdi>{render(size)}</bdi>
}

function ChangeBadge({
  direction,
  tone,
  words,
  size,
  renderSize,
  none,
}: {
  direction: ChangeDirection
  tone: ChangeTone
  /** The direction in words, read before the size: "Up". Unused with no size, where `none` says it, and left out where the badge is hidden and its words are said elsewhere. */
  words?: string
  /** How big the change is, never negative; null with nothing to compare with. */
  size: number | null
  /** Draws the size, rolling: an AnimatedNumber with its format. */
  renderSize: (size: number) => ReactNode
  /** In place of the size when there is none: "New". */
  none: ReactNode
}) {
  return (
    <Badge variant={toneBadgeVariant[tone]} className='gap-0.5 ps-1'>
      <IconPlaceholder
        lucide='ArrowUpRightIcon'
        tabler='IconArrowUpRight'
        hugeicons='ArrowUpRight01Icon'
        phosphor='ArrowUpRightIcon'
        remixicon='RiArrowRightUpLine'
        aria-hidden
        className={cn(
          // Up and on is up and to the reading end, so right to left mirrors it.
          'transition-[rotate] duration-(--motion-morph-duration) ease-(--motion-morph-easing) motion-reduce:transition-none [scale:var(--dir)_1]',
          ARROW_TURN[direction],
        )}
      />
      {size !== null && words !== undefined && <span className='sr-only'>{words} </span>}
      {/* From a number to "New" and back, the words crossfade and the badge's width glides. */}
      <SizeContext value={{ size, render: renderSize }}>
        <Swap>
          {size === null ? <span key='none'>{none}</span> : <ChangeSize key='size' />}
        </Swap>
      </SizeContext>
    </Badge>
  )
}

export { ChangeBadge, type ChangeDirection, type ChangeTone, toneBadgeVariant }
