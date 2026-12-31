import { numberFormatter as madeOnce } from '@ui-sdk/core/number'

/** Where a press along a scale lands, and on which step, as ui-sdk's own Slider works it out. */
export { scrubTo, valueAt } from '@ui-sdk/core/number'

/** The number in text typed or pasted in `locale`'s format, its currency, percent and unit text included, or null. */
export { parseNumber } from '@ui-sdk/core/number'

/** The highest step of a scale that starts at `min`, at or under its `max`. */
export { maxOnGrid } from '@ui-sdk/core/number'

/*
 * One `Intl.NumberFormat` for each locale and set of options, however often
 * they are passed anew, so every part that writes numbers (a rolling number,
 * a chart's axis and tooltip) writes them the same way without making a
 * formatter each render. ui-sdk's Number module makes each one once; this
 * adds what it lacks: the options a formatter was made with, as given, a
 * file's size as a file manager writes it, and lists, made once the same way.
 */

const optionsOf = new WeakMap<Intl.NumberFormat, Intl.NumberFormatOptions | undefined>()

/** The formatter for `locale` and `format`, made once. */
export function numberFormatter(
  locale: Intl.LocalesArgument,
  format?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  // ui-sdk takes one tag: a list or an `Intl.Locale` gives the one `Intl` would pick from it.
  const tag =
    typeof locale === 'string' || locale === undefined
      ? locale
      : Intl.NumberFormat.supportedLocalesOf(locale)[0]
  if (format && DURATION in format) return durationFormatter(tag, format)
  const formatter = madeOnce(tag, format)
  if (!optionsOf.has(formatter)) optionsOf.set(formatter, format)
  return formatter
}

const listFormats = new Map<string, Intl.ListFormat>()

/** The list formatter for `locale` and `options`, made once: "PDF, PNG or SVG", "Domain and Account". */
export function listFormatter(
  locale?: Intl.LocalesArgument,
  options?: Intl.ListFormatOptions,
): Intl.ListFormat {
  const tag =
    typeof locale === 'string' || locale === undefined
      ? locale
      : Intl.ListFormat.supportedLocalesOf(locale)[0]
  const key = `${tag ?? ''}|${options?.type ?? ''}|${options?.style ?? ''}`
  let formatter = listFormats.get(key)
  if (!formatter) {
    formatter = new Intl.ListFormat(tag, options)
    listFormats.set(key, formatter)
  }
  return formatter
}

/** The options a formatter from `numberFormatter` was made with, as given. */
export function formatOptionsOf(
  formatter: Intl.NumberFormat,
): Intl.NumberFormatOptions | undefined {
  return optionsOf.get(formatter)
}

const DURATION = Symbol.for('kino.duration')

/**
 * How a time in seconds is written as a duration, in whole hours, minutes
 * and seconds: `45s`, `2m 14s`, `1h 5m`. Pass it as the `format` of any part
 * that writes numbers (a KPI, a rolling number, a chart); spread it to add
 * `signDisplay`. A part that reads the options gets seconds with no decimals.
 */
export function durationFormat(): Intl.NumberFormatOptions {
  return {
    style: 'unit',
    unit: 'second',
    unitDisplay: 'narrow',
    maximumFractionDigits: 0,
    [DURATION]: true,
  } as Intl.NumberFormatOptions
}

const SPANS = [
  ['hour', 3600],
  ['minute', 60],
  ['second', 1],
] as const

/** Whole hours, minutes and seconds in `seconds`, rounded to the second, leaving out each that is zero but the last. */
export function durationSpans(seconds: number): [unit: string, size: number][] {
  let left = Math.round(Math.abs(seconds))
  const spans: [string, number][] = []
  for (const [unit, size] of SPANS) {
    const count = Math.floor(left / size)
    left -= count * size
    if (count > 0) spans.push([unit, count])
  }
  return spans.length > 0 ? spans : [['second', 0]]
}

const durations = new Map<string, Intl.NumberFormat>()

/**
 * A formatter that writes durations as `Intl.NumberFormat` writes numbers,
 * parts included, so a rolling number rolls each unit's digits. Its sign
 * follows `signDisplay`, and each unit is written in the locale's narrow form.
 */
function durationFormatter(
  tag: string | undefined,
  format: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = `${tag}|${format.signDisplay ?? 'auto'}`
  const made = durations.get(key)
  if (made) return made
  const sign = madeOnce(tag, { signDisplay: format.signDisplay })
  const unit = (name: string) =>
    madeOnce(tag, { style: 'unit', unit: name, unitDisplay: 'narrow' })
  const formatToParts = (value: number | bigint): Intl.NumberFormatPart[] => {
    const seconds = Math.round(Number(value))
    const signs = sign
      .formatToParts(Math.sign(seconds))
      .filter((part) => part.type === 'minusSign' || part.type === 'plusSign')
    const spans = durationSpans(seconds).flatMap(([name, count], at) => [
      ...(at > 0 ? [{ type: 'literal' as const, value: ' ' }] : []),
      ...unit(name).formatToParts(count),
    ])
    return [...signs, ...spans]
  }
  const formatter = {
    format: (value: number | bigint) =>
      formatToParts(value)
        .map((part) => part.value)
        .join(''),
    formatToParts,
    resolvedOptions: () => ({
      ...unit('second').resolvedOptions(),
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
      signDisplay: format.signDisplay ?? 'auto',
    }),
  } as unknown as Intl.NumberFormat
  optionsOf.set(formatter, format)
  durations.set(key, formatter)
  return formatter
}

/** How much text a field holds, against its limit when it has one: `73 of 5,000 characters`, `1 character`. */
export function formatCharacterCount(length: number, limit?: number, locale?: string) {
  const numbers = numberFormatter(locale)
  if (limit !== undefined)
    return `${numbers.format(length)} of ${numbers.format(limit)} characters`
  return `${numbers.format(length)} ${length === 1 ? 'character' : 'characters'}`
}

const UNITS = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const

/** A file's size the way a file manager writes it, in steps of 1,000: `820 B`, `2.4 MB`. */
export function formatFileSize(bytes: number, locale?: string) {
  if (bytes < 1000) {
    return numberFormatter(locale, {
      style: 'unit',
      unit: 'byte',
      unitDisplay: 'narrow',
    })
      .format(bytes)
      .replace(/(\d)B$/, '$1 B')
  }
  let size = bytes / 1000
  let unit = 0
  // Up a unit once the rounded number would read 1,000.
  const digits = (value: number) => (value < 9.95 ? 1 : 0)
  const rounded = (value: number) => Number(value.toFixed(digits(value)))
  while (rounded(size) >= 1000 && unit < UNITS.length - 1) {
    size /= 1000
    unit += 1
  }
  return numberFormatter(locale, {
    style: 'unit',
    unit: UNITS[unit],
    unitDisplay: 'short',
    maximumFractionDigits: digits(size),
  }).format(size)
}

/**
 * A share from 0 to 1 as a whole percent: 0.6 is `60%`. `down` is for work
 * under way, so 99.7% done never reads 100% before it ends.
 */
export function formatPercent(
  share: number,
  locale?: Intl.LocalesArgument,
  round: 'nearest' | 'down' = 'nearest',
) {
  // Nudged up, so 29% worked out as 28.999… still reads as 29%.
  const shown = round === 'down' ? Math.floor(share * 100 + 1e-9) / 100 : share
  return numberFormatter(locale, { style: 'percent', maximumFractionDigits: 0 }).format(
    shown,
  )
}

/**
 * A time in seconds as a player's clock writes it, rounded down to the
 * second: `0:09`, `4:51`, `1:02:05`, and `-23:45` for a time left. The
 * minutes take two digits once there are hours, and the seconds always do.
 */
export function formatClock(seconds: number, locale?: string) {
  const whole = Math.floor(Math.abs(seconds))
  const two = numberFormatter(locale, {
    minimumIntegerDigits: 2,
    useGrouping: false,
  })
  const one = numberFormatter(locale, { useGrouping: false })
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const clock = [
    ...(hours > 0 ? [one.format(hours), two.format(minutes)] : [one.format(minutes)]),
    two.format(whole % 60),
  ].join(':')
  return seconds <= -1 ? `-${clock}` : clock
}

/**
 * A time in seconds as a screen reader should say it, in whole hours,
 * minutes and seconds with their names written out: `4 minutes, 3 seconds`.
 * A clock's `4:03` is read out as a ratio or a time of day.
 */
export function spokenTime(seconds: number, locale?: string) {
  const spans = durationSpans(Math.floor(Math.abs(seconds))).map(([unit, count]) =>
    numberFormatter(locale, {
      style: 'unit',
      unit,
      unitDisplay: 'long',
    }).format(count),
  )
  return listFormatter(locale, { type: 'unit', style: 'long' }).format(spans)
}

/** How long a request took, from its milliseconds: `96ms`, `1.2s`, `15s`. */
export function formatLatency(ms: number, locale?: string) {
  const whole = Math.round(ms)
  // Seconds to a tenth under 10, so a slow answer still tells 1.2 from 1.8.
  const tenths = Math.round(ms / 100) / 10
  const [value, unit, digits] =
    whole < 1000
      ? [whole, 'millisecond', 0]
      : tenths < 10
        ? [tenths, 'second', 1]
        : [Math.round(ms / 1000), 'second', 0]
  return numberFormatter(locale, {
    style: 'unit',
    unit,
    unitDisplay: 'narrow',
    maximumFractionDigits: digits,
  }).format(value)
}
