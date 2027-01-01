import type { ChangeDirection, ChangeTone } from '@/lib/change-badge'
import { numberFormatter } from '@/lib/number-format'

/*
 * How a number changed since the one before it: how much, which way, and
 * whether that is good news. The KPI draws it, and a block's model works it
 * out on a server, so nothing here reaches React.
 */

/** Which way of moving is good news: higher for revenue, lower for churn, neither for a count of sessions. */
type KpiBetter = 'higher' | 'lower' | 'neither'

/**
 * How a change is measured: as a share of the value before (`percent`), as
 * the difference itself (`amount`), or, for a value that is a rate such as
 * 2.1%, the difference in percentage points (`points`), since a rate going
 * from 2.1% to 1.8% fell 0.3 points, not 14%.
 */
type KpiChangeKind = 'percent' | 'amount' | 'points'

/** The decimals a change is written with below 10%, where a tenth still matters. */
const CHANGE_DECIMALS = 1

/**
 * The size of the change from `previous` to `value`, measured as `kind`
 * says, which way it went, and whether that is good news. A change too small
 * to show at the decimals it is written with is flat, so a badge never reads
 * "0.0%" in red or "$0" in green. With nothing to compare with (no value
 * before, or a zero before a share), the size is null and the direction
 * `none`; a zero that stays a zero is flat. A share means nothing across zero,
 * so there the change is the difference: "Up $740", from -$260 to $480.
 * `kind` is the one the size is written in.
 */
function kpiChange(
  value: number | null,
  previous: number | null,
  measure: KpiChangeKind,
  better: KpiBetter,
  /** How the values are written, which sets the decimals an amount's change is written with. */
  format: Intl.NumberFormatOptions | undefined,
) {
  const kind = measure === 'percent' && crossesZero(value, previous) ? 'amount' : measure
  const exact =
    value === null || previous === null
      ? null
      : kind === 'percent'
        ? previous === 0
          ? value === 0
            ? 0
            : null
          : (value - previous) / Math.abs(previous)
        : kind === 'points'
          ? kpiDifference(value, previous, kind, format) * 100
          : kpiDifference(value, previous, kind, format)
  const decimals =
    exact === null
      ? 0
      : kind === 'percent'
        ? Math.abs(exact) < 0.1
          ? 3
          : 2
        : kind === 'amount'
          ? amountDecimals(format)
          : // Points are written to a tenth, and to a hundredth below a tenth (pointsFormat).
            Math.abs(exact) < 0.1
            ? 2
            : CHANGE_DECIMALS
  const size =
    exact === null
      ? null
      : (Math.sign(exact) * Math.round(Math.abs(exact) * 10 ** decimals)) / 10 ** decimals
  const direction: ChangeDirection =
    size === null ? 'none' : size > 0 ? 'up' : size < 0 ? 'down' : 'flat'
  const tone: ChangeTone =
    better === 'neither' || direction === 'flat' || direction === 'none'
      ? 'neutral'
      : (direction === 'up') === (better === 'higher')
        ? 'positive'
        : 'negative'
  return { size, kind, direction, tone }
}

/** Whether the value turned from a loss to a gain, or the other way: -260 to 480. */
function crossesZero(value: number | null, previous: number | null) {
  return value !== null && previous !== null && value * previous < 0
}

/**
 * `value` less `previous` as they are written, so the change subtracts on
 * screen: $19,574 against $18,996 is $578, whatever the cents. A format that
 * writes only a number's first digits, such as a compact one, keeps the exact
 * difference, and so do points from a rate written with no decimals: both say
 * more than the values beside them.
 */
function kpiDifference(
  value: number,
  previous: number,
  kind: KpiChangeKind,
  format: Intl.NumberFormatOptions | undefined,
) {
  const decimals = amountDecimals(format)
  if (
    format?.notation === 'compact' ||
    format?.minimumSignificantDigits !== undefined ||
    format?.maximumSignificantDigits !== undefined ||
    (kind === 'points' && (format?.style !== 'percent' || decimals < 3))
  )
    return value - previous
  // Intl's own rounding, since `toFixed` writes 1.005 as 1.00.
  const plain = numberFormatter('en-US', {
    maximumFractionDigits: decimals,
    useGrouping: false,
  })
  const written = (number: number) => Number(plain.format(number))
  return written(written(value) - written(previous))
}

/** The decimals an amount's change is written with: its format's, two more for a percentage, whose values are shares. */
function amountDecimals(format: Intl.NumberFormatOptions | undefined) {
  const { maximumFractionDigits = 0 } = numberFormatter(
    undefined,
    amountFormat(format),
  ).resolvedOptions()
  return format?.style === 'percent' ? maximumFractionDigits + 2 : maximumFractionDigits
}

/** The KPI's own format, written as a difference: the same unit and currency, with no sign, since the arrow says it. */
function amountFormat(
  format: Intl.NumberFormatOptions | undefined,
): Intl.NumberFormatOptions {
  return { ...format, signDisplay: 'never' }
}

export { amountFormat, CHANGE_DECIMALS, kpiChange, kpiDifference }
export type { KpiBetter, KpiChangeKind }
