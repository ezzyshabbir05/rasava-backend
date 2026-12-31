'use client'

import { AnimatedNumber } from '@/components/kino/animated-number'
import type { ChartFormat } from '@/lib/chart-root'
import { Swap } from '@/lib/swap'
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

/*
 * The words in the middle of a chart drawn round a centre, such as the
 * Donut's: a value that rolls to each new one, or words in its place where
 * there is none, over a caption that swaps in place and wraps, both sized
 * to the hole they sit in, `--centre-hole`, set by the layer around them.
 */

function ChartCentreText({
  value,
  missing,
  caption,
  format,
  locale,
  className,
}: (
  | { value: number; missing?: never }
  | {
      /** The value, or null for one that isn't there, which writes `missing` in its place. */
      value: number | null
      /** The words in the value's place while it is null, such as "No data". */
      missing: string
    }
) & {
  caption: ReactNode
  format?: ChartFormat
  locale: Intl.LocalesArgument
  /** The value's own classes, such as a colour for a warning. */
  className?: string
}) {
  // Sized to the hole, between the body text and the size of a page's figure.
  const size =
    'text-[clamp(1rem,calc(var(--centre-hole)*0.2),1.875rem)] font-medium tracking-tight'
  return (
    // As wide as most of the hole, so the text never reaches the ring.
    <div className='flex w-[calc(var(--centre-hole)*0.78)] min-w-0 flex-col items-center gap-0.5 text-center'>
      {/*
       * One swap for the value and the words in its place, so each rolls to the other; a number
       * counts to the next under the same id.
       */}
      <span
        className={cn(
          size,
          'max-w-full tabular-nums',
          value === null ? 'text-muted-foreground' : className,
        )}
      >
        <Swap
          roll
          id={
            value === null
              ? `missing ${missing}`
              : typeof format === 'function'
                ? format(value)
                : 'value'
          }
        >
          {value === null ? (
            missing
          ) : typeof format === 'function' ? (
            <bdi>{format(value)}</bdi>
          ) : (
            <AnimatedNumber
              value={value}
              locale={locale}
              format={format}
              className='max-w-full'
            />
          )}
        </Swap>
      </span>
      {/*
       * The caption wraps rather than cutting, since nothing around it can show it whole, and
       * steps aside in a hole too small for a word.
       */}
      <div className='@container w-full'>
        <span className='text-muted-foreground hidden max-w-full justify-center text-center text-xs text-balance [overflow-wrap:anywhere] @min-[3.5rem]:flex'>
          <Swap block>{caption}</Swap>
        </span>
      </div>
    </div>
  )
}

export { ChartCentreText }
