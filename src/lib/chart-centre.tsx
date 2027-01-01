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

function estimateTextLength(
  value: number | null,
  missing: string | undefined,
  format: ChartFormat | undefined,
  locale: Intl.LocalesArgument,
): number {
  if (value === null) return (missing ?? '').length
  if (typeof format === 'function') return format(value).length
  try {
    return new Intl.NumberFormat(locale, format).format(value).length
  } catch {
    return String(value).length
  }
}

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
  const charCount = Math.max(3, estimateTextLength(value, missing, format, locale))
  // Scale font size dynamically to BOTH the inner hole diameter and rendered character count
  // so wide geometric fonts (e.g. Montserrat) and currency strings never cross the donut ring.
  const widthFactor = (0.78 / (charCount * 0.68)).toFixed(4)
  const fontSizeExpr = `clamp(0.75rem, min(calc(var(--centre-hole) * 0.17), calc(var(--centre-hole) * ${widthFactor})), 1.5rem)`

  return (
    <div className='flex w-[calc(var(--centre-hole)*0.82)] max-w-[calc(var(--centre-hole)*0.82)] min-w-0 flex-col items-center gap-0.5 overflow-hidden text-center'>
      <span
        style={{ fontSize: fontSizeExpr }}
        className={cn(
          'max-w-full leading-tight font-semibold tracking-tight whitespace-nowrap tabular-nums',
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
      <div className='@container w-full min-w-0'>
        <span className='text-muted-foreground hidden max-w-full justify-center text-center text-xs text-balance [overflow-wrap:anywhere] @min-[3.5rem]:flex'>
          <Swap block>{caption}</Swap>
        </span>
      </div>
    </div>
  )
}

export { ChartCentreText }
