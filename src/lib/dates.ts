import { numberFormatter } from '@/lib/number-format'
import { capitalise } from '@/lib/sentence'
import * as plain from '@ui-sdk/core/date'

/*
 * Every date calculation Kino makes, in one place: plain dates as
 * `yyyy-mm-dd` and months as `yyyy-mm`, with no time and no time zone, so a
 * date means the same day everywhere. The arithmetic runs in UTC, where no
 * day is ever 23 or 25 hours long; only `today` looks at a time zone. Names
 * and labels come from `Intl`, in any language, on the Gregorian calendar.
 * Pure, so every component that works with dates shares it and it is tested
 * without a DOM.
 */

/** A day of the week, as JavaScript counts it: 0 is Sunday, 6 is Saturday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

/** A date as its parts; a part not known yet is null, as while it is typed. */
export interface DateFields {
  year: number | null
  month: number | null
  day: number | null
}

export const EMPTY_DATE: DateFields = { year: null, month: null, day: null }

const ISO_MONTH = /^(\d{4})-(\d{2})$/

const pad = (value: number, length: number) => String(value).padStart(length, '0')

/** How many days `month` (1 to 12) has, in a leap year when the year isn't known yet. */
export function daysInMonth(month: number, year: number | null): number {
  // 2000 was a leap year.
  return plain.daysInMonth(year ?? 2000, month)
}

/** The date as `yyyy-mm-dd`, or null until every part holds a day that exists, from year 1 to 9999. */
export function toISODate(fields: DateFields): string | null {
  const { year, month, day } = fields
  if (year === null || month === null || day === null) return null
  return plain.isoDate(year, month, day) ?? null
}

/** The parts of a `yyyy-mm-dd` date, or all empty when it isn't a day that exists. */
export function fromISODate(value: string | null | undefined): DateFields {
  return plain.dateParts(value) ?? EMPTY_DATE
}

/** Whether `value` is a `yyyy-mm-dd` day that exists. */
export function isISODate(value: unknown): value is string {
  return plain.isISODate(value)
}

/** Whether `value` is a `yyyy-mm` month, from 0001-01 to 9999-12. */
export function isISOMonth(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = ISO_MONTH.exec(value)
  return (
    match !== null &&
    Number(match[1]) >= 1 &&
    Number(match[2]) >= 1 &&
    Number(match[2]) <= 12
  )
}

/** The date `count` days after `date` (before, when negative), held between years 1 and 9999. */
export function addDays(value: string, count: number): string {
  return plain.addDays(value, count)
}

/** How many days from `from` to `to`: 1 for the next day, -1 for the day before. */
export function daysBetween(from: string, to: string): number {
  return plain.daysBetween(from, to)
}

/** Its day of the week. */
export function weekday(value: string): Weekday {
  return plain.weekday(value) as Weekday
}

/** The month a date is in, as `yyyy-mm`. */
export function monthOf(value: string): string {
  return value.slice(0, 7)
}

/** A `yyyy-mm` month as its year and its number, 1 to 12. */
export function monthParts(month: string): { year: number; month: number } {
  if (!isISOMonth(month)) throw new RangeError(`Not a yyyy-mm month: ${String(month)}`)
  return { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) }
}

/** The month `count` months after `month` (before, when negative), held between 0001-01 and 9999-12. */
export function shiftMonth(month: string, count: number): string {
  return monthOf(plain.addMonths(firstOfMonth(month), count))
}

/** How many months from `from` to `to`, both `yyyy-mm`: 1 for the next month. */
export function monthsBetween(from: string, to: string): number {
  const a = monthParts(from)
  const b = monthParts(to)
  return (b.year - a.year) * 12 + (b.month - a.month)
}

/** The same day `count` months on, or that month's last day when it is shorter: 31 January and a month is 28 or 29 February. */
export function addMonths(value: string, count: number): string {
  return plain.addMonths(value, count)
}

/** The same day `count` years on; 29 February becomes 28 February outside a leap year. */
export function addYears(value: string, count: number): string {
  return plain.addYears(value, count)
}

/** The quarter a `yyyy-mm` month falls in, 1 to 4, and whether the month starts it. */
export function quarterOf(month: string): { quarter: number; first: boolean } {
  const { month: number } = monthParts(month)
  return { quarter: Math.floor((number - 1) / 3) + 1, first: (number - 1) % 3 === 0 }
}

/** The first `yyyy-mm` month of the quarter a month falls in. */
export function quarterStart(month: string): string {
  return shiftMonth(month, -((monthParts(month).month - 1) % 3))
}

/** The first day of a `yyyy-mm` month. */
export function firstOfMonth(month: string): string {
  monthParts(month)
  return `${month}-01`
}

/** The last day of a `yyyy-mm` month: 28 February 2026, 29 February 2028. */
export function lastOfMonth(month: string): string {
  return plain.endOfMonth(firstOfMonth(month))
}

/** The first day of the week `date` is in, for weeks that start on `first`. */
export function startOfWeek(value: string, first: Weekday): string {
  return plain.startOfWeek(value, first)
}

/** The last day of the week `date` is in, for weeks that start on `first`. */
export function endOfWeek(value: string, first: Weekday): string {
  return plain.endOfWeek(value, first)
}

/**
 * The number of the week `date` is in, for weeks that start on `first`. A
 * week starting on Monday is numbered as ISO 8601 does: week 1 holds the
 * year's first Thursday. Any other week is numbered as in the United States:
 * week 1 holds 1 January.
 */
export function weekOfYear(value: string, first: Weekday): number {
  // How many of a week's days must fall in a year for it to be that year's.
  const fewest = first === 1 ? 4 : 1
  const start = startOfWeek(value, first)
  const year = fromISODate(addDays(start, 7 - fewest)).year ?? 1
  const opening = startOfWeek(`${pad(year, 4)}-01-01`, first)
  const firstWeek =
    fromISODate(addDays(opening, 7 - fewest)).year === year
      ? opening
      : addDays(opening, 7)
  return daysBetween(firstWeek, start) / 7 + 1
}

/**
 * The weeks a month shows, each seven dates from `first`, with the days of
 * the months either side that share its first and last week. With
 * `fixedWeeks`, always six, so every month is as tall as the next.
 */
export function monthGrid(
  month: string,
  first: Weekday,
  { fixedWeeks = false }: { fixedWeeks?: boolean } = {},
): string[][] {
  return plain.monthGrid(firstOfMonth(month), {
    weekStartsOn: first,
    fixedWeeks,
  })
}

/** The date moved inside `min` and `max`, either of which may be missing. */
export function clampDate(
  value: string,
  min?: string | null,
  max?: string | null,
): string {
  return plain.clampDate(value, min, max)
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>()

/**
 * The formatter that reads an instant's date or time of day in `timeZone`,
 * made once per zone: a list of notifications reads hundreds of instants.
 */
function zoneFormatter(part: 'date' | 'time', timeZone: string | undefined) {
  const key = `${part}|${timeZone ?? ''}`
  let format = zoneFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(
      'en-US',
      part === 'date'
        ? {
            timeZone,
            calendar: 'gregory',
            numberingSystem: 'latn',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }
        : {
            timeZone,
            numberingSystem: 'latn',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hourCycle: 'h23',
          },
    )
    zoneFormats.set(key, format)
  }
  return format
}

/**
 * Today's date in `timeZone` (the visitor's own by default) at the instant
 * `now`, in milliseconds. Near midnight, two zones disagree: it is already
 * tomorrow in Auckland while it is still today in Honolulu.
 */
export function today(timeZone?: string, now: number = Date.now()): string {
  const parts = zoneFormatter('date', timeZone).formatToParts(now)
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return `${pad(value('year'), 4)}-${pad(value('month'), 2)}-${pad(value('day'), 2)}`
}

/**
 * The date `days` days before today in the visitor's own time zone, as
 * `addDays(today(), -days)` gives it, written to be inlined in a script that
 * runs before the first paint, such as the consent script's check of a
 * saved choice: it references nothing outside itself.
 */
export function daysAgoInline(days: number): string {
  const day = new Date()
  day.setDate(day.getDate() - days)
  return [
    String(day.getFullYear()).padStart(4, '0'),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0'),
  ].join('-')
}

/** The browser's own locale, which a field uses when it is given none. */
export function browserLocale(): string {
  return new Intl.DateTimeFormat().resolvedOptions().locale
}

/**
 * The date in text someone typed or pasted, in `locale`'s order with any
 * separator, as digits alone, with a month's name or as an ISO date, or
 * undefined when it isn't a real date. A missing year is `today`'s.
 */
export function parseDate(
  text: string,
  locale?: string,
  today?: string,
): string | undefined {
  return plain.parseDate(text, locale, today ? { referenceDate: today } : undefined)
}

/** How the locale writes an empty date to type, such as `DD/MM/YYYY` or `MM/DD/YYYY`. */
export function datePlaceholder(locale?: string): string {
  return plain.datePattern(locale).placeholder
}

// Regions whose week doesn't start on Monday (CLDR 48's weekData), for
// engines without `Intl.Locale`'s week info, such as Firefox. A test walks
// every region and compares this with the engine's own.
const SUNDAY_REGIONS = new Set(
  'AG AS BD BR BS BT BW BZ CA CO DM DO ET GT GU HK HN ID IL IN IS JM JP KE KH KR LA MH MM MO MT MX MZ NI NP PA PE PH PK PR PT PY SA SG SV TH TT TW UM US VE VI WS YE ZA ZW'.split(
    ' ',
  ),
)
const SATURDAY_REGIONS = new Set('AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY'.split(' '))
const FRIDAY_REGIONS = new Set(['MV'])

const FW_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** Where an engine keeps a locale's week: a method in most, a property in older Chromium and Safari. */
type WeekInfoLocale = Intl.Locale & {
  getWeekInfo?: () => { firstDay?: number }
  weekInfo?: { firstDay?: number }
}

/**
 * The day `locale`'s week starts on, from the tables above, for engines
 * without `Intl.Locale`'s week info: a `-u-fw-` extension's day, else its
 * region's.
 */
export function tableWeekStart(locale: string): Weekday {
  const tag = new Intl.Locale(locale)
  const named = /-u(?:-[a-z0-9]{2,8})*?-fw-([a-z]{3})(?:-|$)/i.exec(tag.toString())?.[1]
  const day = FW_DAYS.indexOf(named?.toLowerCase() ?? '')
  if (day >= 0) return day as Weekday
  const region = tag.maximize().region ?? ''
  if (SUNDAY_REGIONS.has(region)) return 0
  if (SATURDAY_REGIONS.has(region)) return 6
  if (FRIDAY_REGIONS.has(region)) return 5
  return 1
}

/**
 * The day `locale`'s week starts on: Monday in en-GB, Sunday in en-US,
 * Saturday in ar-EG, or the day a `-u-fw-` extension names.
 */
export function weekStart(locale?: string): Weekday {
  let tag: WeekInfoLocale
  try {
    tag = new Intl.Locale(locale ?? browserLocale())
  } catch {
    return 1
  }
  // 1 is Monday and 7 is Sunday here.
  const first = (tag.getWeekInfo?.() ?? tag.weekInfo)?.firstDay
  if (first !== undefined && first >= 1 && first <= 7) return (first % 7) as Weekday
  return tableWeekStart(tag.toString())
}

const formats = new Map<string, Intl.DateTimeFormat>()

function formatter(locale: string | undefined, options: Intl.DateTimeFormatOptions) {
  const key = `${locale ?? ''}|${JSON.stringify(options)}`
  let format = formats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      ...options,
      calendar: 'gregory',
      timeZone: 'UTC',
    })
    formats.set(key, format)
  }
  return format
}

/**
 * The instant that formats in UTC as a date (its midnight), or as a date and
 * time (`yyyy-mm-ddTHH:mm` or `yyyy-mm-ddTHH:mm:ss`).
 */
function instant(value: string): number {
  const { date, time } = splitDateTime(value)
  if (date === null) throw new RangeError(`Not a date: ${value}`)
  const parts = time === null ? null : timeParts(time)
  const seconds = parts ? parts.hours * 3600 + parts.minutes * 60 + parts.seconds : 0
  const { year, month, day } = fromISODate(date)
  // `Date.UTC` reads years 0 to 99 as 1900 to 1999.
  const at = new Date(0)
  at.setUTCFullYear(year ?? 1, (month ?? 1) - 1, day ?? 1)
  return at.getTime() + seconds * 1000
}

/**
 * A date as `locale` writes it with `options` (`dateStyle: 'full'`: Friday
 * 27 November 2026), always the same day. Given a date and time
 * (`yyyy-mm-ddTHH:mm`), `options` can write its time too.
 */
export function formatDate(
  date: string,
  locale: string | undefined,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
): string {
  return formatter(locale, options).format(instant(date))
}

/** Two dates as `locale` writes a span of days, sharing what they have in common: 2–8 Nov 2026, 28 Nov – 3 Dec 2026. */
export function formatDateRange(
  start: string,
  end: string,
  locale: string | undefined,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
): string {
  return plainSpaces(formatter(locale, options).formatRange(instant(start), instant(end)))
}

/**
 * A range as `formatDateRange` writes it, cut at its dash, such as "10" and
 * "12 November", for words to be said between the two. Null when both ends
 * are written the same, as one date.
 */
export function formatDateRangeEnds(
  start: string,
  end: string,
  locale: string | undefined,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
): readonly [from: string, to: string] | null {
  const parts = formatter(locale, options).formatRangeToParts(
    instant(start),
    instant(end),
  )
  const last = parts.map(({ source }) => source === 'startRange').lastIndexOf(true)
  const next = parts.findIndex(({ source }) => source === 'endRange')
  if (last === -1 || next === -1) return null
  const written = (some: typeof parts) =>
    plainSpaces(some.map(({ value }) => value).join('')).trim()
  return [written(parts.slice(0, last + 1)), written(parts.slice(next))]
}

/**
 * Newer CLDR puts thin spaces around the dash and before AM and PM, and a
 * browser and Node seldom share a version: plain spaces, so a page's server
 * and browser agree.
 */
function plainSpaces(text: string) {
  return text.replace(/[\u2009\u202f]/g, ' ')
}

/** The parts of a formatted date, as `Intl.DateTimeFormat.formatToParts` gives them. */
export function formatDateToParts(
  date: string,
  locale: string | undefined,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
): Intl.DateTimeFormatPart[] {
  return formatter(locale, options).formatToParts(instant(date))
}

/**
 * The months' names in `locale`, January first: `short` (Nov) or `long`
 * (November), as they are written inside a whole date, so Japanese gives 11
 * beside its 月.
 */
export function monthNames(locale?: string, width: 'short' | 'long' = 'short'): string[] {
  return Array.from(
    { length: 12 },
    (_, index) =>
      formatDateToParts(`2000-${pad(index + 1, 2)}-01`, locale, {
        year: 'numeric',
        month: width,
        day: '2-digit',
        numberingSystem: 'latn',
      }).find((part) => part.type === 'month')?.value ?? String(index + 1),
  )
}

/** The week's days in the order the calendar shows them, from `first`. */
export function weekdayNames(
  locale: string | undefined,
  first: Weekday,
  width: 'narrow' | 'short' | 'long' = 'short',
): string[] {
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, index) =>
    formatDate(`2023-01-0${((first + index) % 7) + 1}`, locale, {
      weekday: width,
    }),
  )
}

/** A month as its heading reads: November 2026, or Nov 2026 with `short`. */
export function monthLabel(
  month: string,
  locale?: string,
  width: 'long' | 'short' | 'narrow' = 'long',
): string {
  return formatDate(`${month}-01`, locale, {
    month: width,
    year: 'numeric',
    numberingSystem: 'latn',
  })
}

/**
 * A point of a series counted by hour, day, week or month, as a chart writes
 * it: `long` in its tooltip (Mon 7 Dec, December 2026 for a month, Mon 7 Dec,
 * 2 PM – 3 PM for an hour), `short` on its axis (7 Dec, Dec, 2 PM). A week goes by its
 * first day, and an hour is a `yyyy-mm-ddTHH:mm` (`hourLabel`).
 */
export function pointLabel(
  date: string,
  unit: 'hour' | 'day' | 'week' | 'month',
  locale: string | undefined,
  width: 'long' | 'short',
): string {
  if (unit === 'hour') return hourLabel(date, locale, width)
  return formatDate(
    date,
    locale,
    unit === 'month'
      ? width === 'long'
        ? { month: 'long', year: 'numeric' }
        : { month: 'short' }
      : width === 'long'
        ? { weekday: 'short', day: 'numeric', month: 'short' }
        : { day: 'numeric', month: 'short' },
  )
}

/**
 * The hour a `yyyy-mm-ddTHH:mm` starts, on `locale`'s clock: `short` on a
 * chart's axis (2 PM, 14:00), `long` with its day and the hour it runs to
 * (Sat, Dec 19, 2 PM – 3 PM), so yesterday's hour reads apart from today's.
 * The time is read as written, in no time zone.
 */
export function hourLabel(
  at: string,
  locale: string | undefined,
  width: 'long' | 'short',
): string {
  const { time } = splitDateTime(at)
  const minute = minuteOfDay(time)
  if (minute === null) throw new RangeError(`Not a date and time: ${at}`)
  const hour = Math.floor(minute / 60)
  const start = formatClock(`${pad(hour, 2)}:00`, locale)
  if (width === 'short') return start
  const end = formatClock(`${pad((hour + 1) % 24, 2)}:00`, locale)
  return `${pointLabel(at, 'day', locale, 'long')}, ${start} – ${end}`
}

/** A day's number as a calendar's grid shows it: 7, in the same Latin digits as the Date input. */
export function dayLabel(date: string, locale?: string): string {
  return formatDate(date, locale, { day: 'numeric', numberingSystem: 'latn' })
}

/** A year as `locale` writes it on its own, in Latin digits: 2026, or 2026年. */
export function yearLabel(year: number, locale?: string): string {
  return formatDate(`${yearMonth(year, 1)}-01`, locale, {
    year: 'numeric',
    numberingSystem: 'latn',
  })
}

/** A quarter as an axis names it: Q1 2027, with the year as `locale` writes it. */
export function quarterLabel(month: string, locale?: string): string {
  const { year } = monthParts(month)
  return `Q${quarterOf(month).quarter} ${yearLabel(year, locale)}`
}

/** A month's short or long name on its own, as a picker of months shows it: Nov, or November. */
export function monthName(
  month: string,
  locale?: string,
  width: 'short' | 'long' = 'short',
): string {
  return formatDate(`${month}-01`, locale, { month: width })
}

/** The `yyyy-mm` month of `year` numbered `month`, 1 to 12. */
export function yearMonth(year: number, month: number): string {
  const value = `${pad(year, 4)}-${pad(month, 2)}`
  if (!isISOMonth(value)) throw new RangeError(`Not a month: ${year}, ${month}`)
  return value
}

/** The first of the `size` years a page of years shows around `year`, pages starting at year 1: 2017 for 2026 in twelves. */
export function yearPage(year: number, size: number): number {
  return year - ((((year - 1) % size) + size) % size)
}

/**
 * Dates that can't be picked, as data or a function: a `yyyy-mm-dd` date,
 * `{ from, to }` for the days between two, both included, `{ weekday: [0, 6] }`
 * for weekends, `{ before }` and `{ after }` (the day itself not included), a
 * function, or a list of any of these.
 */
export type DateMatcher =
  | string
  | { from: string; to: string }
  | { weekday: readonly Weekday[] }
  | { before: string }
  | { after: string }
  | ((date: string) => boolean)

export type DateMatchers = DateMatcher | readonly DateMatcher[]

/** Whether `date` is one of the dates `matchers` name. */
export function matchesDate(
  date: string,
  matchers: DateMatchers | null | undefined,
): boolean {
  if (!matchers) return false
  const list: readonly DateMatcher[] = Array.isArray(matchers) ? matchers : [matchers]
  return list.some((matcher) => {
    if (typeof matcher === 'string') return date === matcher
    if (typeof matcher === 'function') return matcher(date)
    if ('from' in matcher) return date >= matcher.from && date <= matcher.to
    if ('weekday' in matcher) return matcher.weekday.includes(weekday(date))
    if ('before' in matcher) return date < matcher.before
    return date > matcher.after
  })
}

/** A range of days, start first, both included. */
export type DateRange = readonly [start: string, end: string]

/** What a range must keep to. Lengths count both ends: a day to itself is 1 day. */
export interface RangeRules {
  minDays?: number
  maxDays?: number
  /** Lets a range hold unavailable days, which still can't be its ends. */
  allowUnavailable?: boolean
  unavailable?: DateMatchers | null
}

/** The range from two days picked in either order. */
export function orderRange(a: string, b: string): DateRange {
  return a <= b ? [a, b] : [b, a]
}

/** How many days a range covers, both ends included. */
export function rangeLength([start, end]: DateRange): number {
  return daysBetween(start, end) + 1
}

/** Whether a range keeps to `rules`. */
export function isAllowedRange(range: DateRange, rules: RangeRules): boolean {
  const [start, end] = range
  if (start > end) return false
  const length = rangeLength(range)
  if (rules.minDays !== undefined && length < rules.minDays) return false
  if (rules.maxDays !== undefined && length > rules.maxDays) return false
  if (matchesDate(start, rules.unavailable) || matchesDate(end, rules.unavailable))
    return false
  if (!rules.allowUnavailable && rules.unavailable) {
    for (let day = addDays(start, 1); day < end; day = addDays(day, 1)) {
      if (matchesDate(day, rules.unavailable)) return false
    }
  }
  return true
}

/*
 * Years, months and days as one kind of value, and times beside them. A
 * value is as fine as its granularity: a year is `yyyy`, a month `yyyy-mm`,
 * a day `yyyy-mm-dd`, and anything finer is a date and a time,
 * `yyyy-mm-ddTHH:mm` or `yyyy-mm-ddTHH:mm:ss`, as a native
 * `datetime-local` input gives it. Times are wall-clock times with no time
 * zone, as dates are: 09:30 is 09:30 wherever it is read.
 */

/** The smallest unit a date holds: a year (`yyyy`), a month (`yyyy-mm`) or a day (`yyyy-mm-dd`). */
export type DateGranularity = 'year' | 'month' | 'day'

/** The smallest unit a time holds: `HH:00`, `HH:mm` or `HH:mm:ss`. */
export type TimeGranularity = 'hour' | 'minute' | 'second'

/** The smallest unit a value holds, from a year to a second. Finer than a day, it is a date and a time. */
export type Granularity = DateGranularity | TimeGranularity

const ISO_YEAR = /^\d{4}$/

/** Whether `value` is a `yyyy` year, from 0001 to 9999. */
export function isISOYear(value: unknown): value is string {
  return typeof value === 'string' && ISO_YEAR.test(value) && Number(value) >= 1
}

/** The date part of a granularity: a day for anything finer, whose time is held apart. */
export function dateGranularity(granularity: Granularity): DateGranularity {
  return granularity === 'year' || granularity === 'month' ? granularity : 'day'
}

/** The time part of a granularity, or null for a year, a month or a day, which hold no time. */
export function timeGranularity(granularity: Granularity): TimeGranularity | null {
  return granularity === 'hour' || granularity === 'minute' || granularity === 'second'
    ? granularity
    : null
}

/**
 * A date's parts as a value of `granularity`: 2026, 2026-11 or 2026-11-14.
 * Null until it holds the parts that granularity needs, and parts that
 * exist; the parts finer than it don't count.
 */
export function toDateValue(
  fields: DateFields,
  granularity: DateGranularity,
): string | null {
  if (granularity === 'day') return toISODate(fields)
  const { year, month } = fields
  if (year === null || year < 1 || year > 9999) return null
  if (granularity === 'year') return pad(year, 4)
  if (month === null || month < 1 || month > 12) return null
  return yearMonth(year, month)
}

/** The parts of a `yyyy`, `yyyy-mm` or `yyyy-mm-dd` value; the parts it doesn't hold, or all of them when it isn't one, are null. */
export function fromDateValue(value: string | null | undefined): DateFields {
  if (isISOYear(value)) return { year: Number(value), month: null, day: null }
  if (isISOMonth(value)) {
    const { year, month } = monthParts(value)
    return { year, month, day: null }
  }
  return fromISODate(value)
}

/** The granularity a date value is written in, or null when it isn't a year, a month or a day. */
export function granularityOf(value: unknown): DateGranularity | null {
  if (isISOYear(value)) return 'year'
  if (isISOMonth(value)) return 'month'
  return isISODate(value) ? 'day' : null
}

/**
 * The first and last days a year, a month or a day covers: 2028 runs from
 * 2028-01-01 to 2028-12-31, and 2028-02 from 2028-02-01 to 2028-02-29.
 * Null when `value` isn't one of the three.
 */
export function dateSpan(value: string): DateRange | null {
  if (isISOYear(value)) return [`${value}-01-01`, `${value}-12-31`]
  if (isISOMonth(value)) return [firstOfMonth(value), lastOfMonth(value)]
  return isISODate(value) ? [value, value] : null
}

const ISO_TIME = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/

/** The hours, minutes and seconds of an `HH:mm` or `HH:mm:ss` time, or null when it isn't one. */
export function timeParts(
  value: string | null | undefined,
): { hours: number; minutes: number; seconds: number } | null {
  const match = value ? ISO_TIME.exec(value) : null
  if (!match) return null
  const [hours, minutes, seconds] = [match[1], match[2], match[3] ?? '0'].map(Number)
  if (hours > 23 || minutes > 59 || seconds > 59) return null
  return { hours, minutes, seconds }
}

/** Whether `value` is an `HH:mm` or `HH:mm:ss` time of day. */
export function isISOTime(value: unknown): value is string {
  return typeof value === 'string' && timeParts(value) !== null
}

/**
 * A time of day as a value of `granularity`: `HH:mm`, with `second`
 * `HH:mm:ss`, and with `hour` `HH:00`, its minutes left at the hour.
 */
export function timeValue(
  hours: number,
  minutes: number,
  seconds: number,
  granularity: TimeGranularity = 'minute',
): string | null {
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  if (seconds < 0 || seconds > 59) return null
  const time = `${pad(hours, 2)}:${pad(granularity === 'hour' ? 0 : minutes, 2)}`
  return granularity === 'second' ? `${time}:${pad(seconds, 2)}` : time
}

/** Minutes in a day: minute 1440 is the next midnight, where a day ends. */
export const DAY_MINUTES = 1440

/** An `HH:mm` or `HH:mm:ss` time's minutes since midnight, its seconds dropped, or null when it isn't a time. */
export function minuteOfDay(value: string | null | undefined): number | null {
  const time = timeParts(value)
  return time ? time.hours * 60 + time.minutes : null
}

/** The `HH:mm` a minute of the day reads, from 0 to 1439, or null outside the day. */
export function timeOfMinute(minute: number): string | null {
  return Number.isInteger(minute)
    ? timeValue(Math.floor(minute / 60), minute % 60, 0)
    : null
}

/** A time in seconds since midnight, or null when it isn't one. */
function secondsOf(value: string): number | null {
  const time = timeParts(value)
  return time ? time.hours * 3600 + time.minutes * 60 + time.seconds : null
}

/**
 * Whether a time falls outside `min` and `max`, each `HH:mm` or `HH:mm:ss`.
 * A `min` later than `max` runs over midnight, as a native time input's
 * does: 22:00 to 06:00 is the night.
 */
export function timeOutOfRange(
  value: string | null,
  min?: string,
  max?: string,
): boolean {
  const time = value === null ? null : secondsOf(value)
  if (time === null) return false
  const from = min === undefined ? null : secondsOf(min)
  const to = max === undefined ? null : secondsOf(max)
  if (from !== null && to !== null && from > to) return time < from && time > to
  return (from !== null && time < from) || (to !== null && time > to)
}

/** The time it is now in `timeZone` (the visitor's own by default) as `HH:mm:ss`, at `now` in milliseconds. */
export function currentTime(timeZone?: string, now: number = Date.now()): string {
  const parts = zoneFormatter('time', timeZone).formatToParts(now)
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return `${pad(value('hour'), 2)}:${pad(value('minute'), 2)}:${pad(value('second'), 2)}`
}

/** A clock of 12 hours with AM and PM, or of 24. */
export type HourCycle = 12 | 24

const hourCycles = new Map<string, HourCycle>()

/** The clock `locale` tells the time by: 12 hours in en-US, 24 in de-DE. Worked out once per locale. */
export function localeHourCycle(locale?: string): HourCycle {
  const known = hourCycles.get(locale ?? '')
  if (known) return known
  const { hourCycle } = new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
  }).resolvedOptions()
  const cycle = hourCycle === 'h11' || hourCycle === 'h12' ? 12 : 24
  hourCycles.set(locale ?? '', cycle)
  return cycle
}

/** What `locale` calls the morning and the afternoon on a 12-hour clock: AM and PM, 午前 and 午後. */
export function dayPeriodNames(locale?: string): [string, string] {
  const name = (time: string, fallback: string) =>
    formatDateToParts(`2000-01-01T${time}`, locale, {
      hour: 'numeric',
      hourCycle: 'h12',
    }).find((part) => part.type === 'dayPeriod')?.value ?? fallback
  return [name('01:00', 'AM'), name('13:00', 'PM')]
}

/** How `locale` writes an `HH:mm` or `HH:mm:ss` time on `hourCycle`: 9:00 AM, 09:00. Its seconds show when it has any, or always with `seconds`, for a list of times that keeps one length. */
export function formatTime(
  value: string,
  locale: string | undefined,
  hourCycle: HourCycle,
  seconds = false,
): string {
  const time = timeParts(value)
  if (!time) return value
  return formatDate(`2000-01-01T${value}`, locale, {
    // A 24-hour clock pads its hour itself: left to the locale, Node and the
    // browsers write it differently ("09:40", "9:40"), and a page rendered
    // on the server fails to hydrate.
    hour: hourCycle === 12 ? 'numeric' : '2-digit',
    minute: '2-digit',
    ...(seconds || time.seconds ? { second: '2-digit' } : {}),
    hourCycle: hourCycle === 12 ? 'h12' : 'h23',
  })
}

/**
 * A time of day as a list of hours writes it, such as a calendar's time
 * column or a chart's categories: on a 12-hour
 * clock an hour by its name alone, 11 AM, and any other time whole, 2:36 PM;
 * on a 24-hour clock always whole, 11:00.
 */
export function formatClock(
  value: string,
  locale: string | undefined,
  hourCycle: HourCycle = localeHourCycle(locale),
): string {
  const time = timeParts(value)
  if (hourCycle === 24 || !time || time.minutes !== 0 || time.seconds !== 0) {
    return formatTime(value, locale, hourCycle)
  }
  return formatDate(`2000-01-01T${value}`, locale, {
    hour: 'numeric',
    hourCycle: 'h12',
  })
}

/**
 * A date and time's two halves: `2026-11-14T09:30` is the day and the time.
 * Either half can be missing while it is entered (`2026-11-14T` has no time
 * yet, `T09:30` no day); a plain date has no time. A half that isn't a day
 * or a time is null.
 */
export function splitDateTime(value: string | null | undefined): {
  date: string | null
  time: string | null
} {
  if (!value) return { date: null, time: null }
  const at = value.indexOf('T')
  const date = at === -1 ? value : value.slice(0, at)
  const time = at === -1 ? '' : value.slice(at + 1)
  return {
    date: isISODate(date) ? date : null,
    time: isISOTime(time) ? time : null,
  }
}

/**
 * A day and a time as one value, `yyyy-mm-ddTHH:mm`. With one half missing,
 * the half that is in, marked as half (`2026-11-14T` or `T09:30`); null with
 * neither.
 */
export function joinDateTime(date: string | null, time: string | null): string | null {
  if (date === null && time === null) return null
  return `${date ?? ''}T${time ?? ''}`
}

/** Whether `value` holds both a day and a time, `yyyy-mm-ddTHH:mm` or `yyyy-mm-ddTHH:mm:ss`. */
export function isISODateTime(value: string | null | undefined): boolean {
  if (!value?.includes('T')) return false
  const { date, time } = splitDateTime(value)
  return date !== null && time !== null
}

/**
 * A value of any granularity as `locale` writes it: 2026, November 2026,
 * 14 Nov 2026, or 14 Nov 2026, 09:30 with its time, and its seconds when
 * it has any. Null when it isn't
 * one. `hourCycle` sets the clock; the locale's by default.
 */
export function formatValue(
  value: string,
  locale: string | undefined,
  hourCycle?: HourCycle,
): string | null {
  if (isISOYear(value)) return yearLabel(Number(value), locale)
  if (isISOMonth(value)) return monthLabel(value, locale)
  if (isISODate(value)) return formatDate(value, locale, { dateStyle: 'medium' })
  if (!isISODateTime(value)) return null
  const seconds = timeParts(splitDateTime(value).time)?.seconds
  return formatDate(value, locale, {
    dateStyle: 'medium',
    timeStyle: seconds ? 'medium' : 'short',
    ...(hourCycle ? { hourCycle: hourCycle === 12 ? 'h12' : 'h23' } : {}),
  })
}

/** A value's first and last moments, as text that sorts in time: a year's, month's or day's first and last seconds, or a date and time's own. */
function momentsOf(value: string): [string, string] | null {
  if (isISODateTime(value)) {
    const { date, time } = splitDateTime(value)
    const parts = timeParts(time)
    if (!parts || date === null) return null
    const at = `${date}T${timeValue(parts.hours, parts.minutes, parts.seconds, 'second')}`
    return [at, at]
  }
  const span = dateSpan(value)
  return span && [`${span[0]}T00:00:00`, `${span[1]}T23:59:59`]
}

/**
 * Whether a value falls wholly before `min` or after `max`. Each can be a
 * year, a month, a day or a date and time, and they needn't match: a month
 * is in range while any of its days is, and a date and time is in range on
 * the day `max` names. A value that isn't whole is never out of range.
 */
export function outsideBounds(
  value: string | null,
  min?: string | null,
  max?: string | null,
): boolean {
  const own = value === null ? null : momentsOf(value)
  if (!own) return false
  const low = min ? momentsOf(min) : null
  const high = max ? momentsOf(max) : null
  return (low !== null && own[1] < low[0]) || (high !== null && own[0] > high[1])
}

/**
 * The first (`start`) or last (`end`) day a bound of any granularity
 * allows: 2026 starts on 2026-01-01 and ends on 2026-12-31, and a date and
 * time allows its own day. Undefined when it isn't a year, a month, a day or
 * a date and time.
 */
export function boundDay(
  value: string | null | undefined,
  side: 'start' | 'end',
): string | undefined {
  if (!value) return undefined
  const day = splitDateTime(value).date
  const span = isISODateTime(value) && day ? dateSpan(day) : dateSpan(value)
  return span ? span[side === 'start' ? 0 : 1] : undefined
}

/*
 * Instants: a moment, such as when a notification was sent, written as an
 * ISO instant (`2026-11-17T09:42:00Z`) or as milliseconds. They are read
 * on the wall clock of a time zone, the visitor's own by default.
 */

/** An instant in milliseconds. */
function instantTime(instant: string | number): number {
  const time = typeof instant === 'number' ? instant : Date.parse(instant)
  if (Number.isNaN(time)) throw new RangeError(`Not an instant: ${instant}`)
  return time
}

/** A moment in milliseconds as an ISO instant: `2026-11-17T09:42:00.000Z`. */
export function isoInstant(time: number): string {
  return new Date(instantTime(time)).toISOString()
}

/** Which of two instants comes first, for sorting: negative when `a` does. */
export function compareInstants(a: string | number, b: string | number): number {
  return instantTime(a) - instantTime(b)
}

/** An instant as the wall clock in `timeZone` reads it: `2026-11-17T09:42:00`. */
export function wallClock(instant: string | number, timeZone?: string): string {
  const time = instantTime(instant)
  return `${today(timeZone, time)}T${currentTime(timeZone, time)}`
}

/** The day `instant` falls on in `timeZone` (the visitor's own by default), `yyyy-mm-dd`. */
export function dayOf(instant: string | number, timeZone?: string): string {
  return today(timeZone, instantTime(instant))
}

/** The time `instant` reads on the wall clock in `timeZone` (the visitor's own by default), `HH:mm`. */
export function timeOf(instant: string | number, timeZone?: string): string {
  return wallClock(instant, timeZone).slice(11, 16)
}

/** The instant `minutes` after `instant` (epoch ms), or before when negative: a booking's end from its start. */
export function instantAfter(instant: number, minutes: number): number {
  return instant + minutes * MINUTE_MS
}

/** Items that fall on one day (`yyyy-mm-dd`), in the order given. */
export interface DayGroup<Item> {
  day: string
  items: Item[]
}

/**
 * `items` split into the days they fall on in `timeZone`: each day once,
 * where its first item comes, and the items in the order given, so a list
 * newest first gives its days newest first, and one oldest first oldest
 * first.
 */
export function byDay<Item extends { at: string | number }>(
  items: readonly Item[],
  timeZone?: string,
): DayGroup<Item>[] {
  const groups = new Map<string, DayGroup<Item>>()
  for (const item of items) {
    const day = dayOf(item.at, timeZone)
    const group = groups.get(day)
    if (group) group.items.push(item)
    else groups.set(day, { day, items: [item] })
  }
  return [...groups.values()]
}

/**
 * The instant `timeZone`'s wall clock reads as `dateTime` (`yyyy-mm-ddTHH:mm`):
 * 10:00 on 3 December in Los Angeles is 18:00 UTC. A time the clock skips
 * when it goes forward lands an hour on; one it reads twice when it goes
 * back is the first, as calendars (RFC 5545) and `Temporal` read it.
 */
export function zonedInstant(dateTime: string, timeZone?: string): number {
  const wanted = instant(dateTime)
  const offset = (at: number) => instant(wallClock(at, timeZone)) - at
  // The zone's offsets half a day either side: one, or the two a change of
  // the clocks lies between. Each that reads `dateTime` back is a reading of
  // it, and the earlier is the first; with none, the clock skipped it, and
  // the offset before the change lands it an hour on.
  const before = wanted - offset(wanted - HALF_DAY_MS)
  const after = wanted - offset(wanted + HALF_DAY_MS)
  if (before === after) return before
  const read = [before, after].filter((at) => at + offset(at) === wanted)
  return read.length > 0 ? Math.min(...read) : before
}

const HALF_DAY_MS = 43_200_000

/*
 * Times of day to pick from, and ranges from one date and time to another.
 * A time is `HH:mm` and a date and time `yyyy-mm-ddTHH:mm`, wall-clock
 * values with the time zone beside them, as every date here is. A range
 * holds every moment from its start up to its end, not the end itself, so
 * 09:00 to 10:00 is an hour.
 */

/** From one date and time to another, start first. The end is when it ends, so 09:00 to 10:00 is an hour. */
export type DateTimeRange = readonly [start: string, end: string]

/**
 * Times that can't be picked: a time every day (`'12:00'`) or one moment
 * (`'2026-11-12T12:00'`), a span (`{ from, to }`: both times, which run over
 * midnight when `from` is later, or both date-times; `from` included, `to`
 * not), `{ before }` and `{ after }` (date-times, the moment itself not
 * included), a function asked about one moment, or a list of these.
 */
export type TimeMatcher =
  | string
  | { from: string; to: string }
  | { before: string }
  | { after: string }
  | ((dateTime: string) => boolean)

export type TimeMatchers = TimeMatcher | readonly TimeMatcher[]

/** A date and time to the minute, `yyyy-mm-ddTHH:mm`, so values with and without seconds compare as text. */
function toMinute(dateTime: string): string {
  return dateTime.slice(0, 16)
}

function matcherList(matchers: TimeMatchers | null | undefined): readonly TimeMatcher[] {
  if (!matchers) return []
  return typeof matchers === 'object' && Array.isArray(matchers)
    ? (matchers as readonly TimeMatcher[])
    : [matchers as TimeMatcher]
}

/**
 * A date and time (`yyyy-mm-ddTHH:mm`) `minutes` on, or back when negative,
 * on the wall clock with no time zone, as `addDays` counts days: a preset's
 * "Last hour" is `[addMinutes(now, -60), now]`.
 */
export function addMinutes(dateTime: string, minutes: number): string {
  return toMinute(isoInstant(instant(dateTime) + minutes * MINUTE_MS))
}

/** Wall-clock minutes from `from` to `to`, both date-times. */
function wallMinutes(from: string, to: string): number {
  return Math.round((instant(to) - instant(from)) / MINUTE_MS)
}

/** Whether one matcher names the moment `dateTime`. */
function matchesMoment(dateTime: string, matcher: TimeMatcher): boolean {
  const at = toMinute(dateTime)
  if (typeof matcher === 'function') return matcher(at)
  if (typeof matcher === 'string') {
    return isISOTime(matcher)
      ? at.slice(11) === matcher.slice(0, 5)
      : at === toMinute(matcher)
  }
  if ('before' in matcher) return at < toMinute(matcher.before)
  if ('after' in matcher) return at > toMinute(matcher.after)
  if (isISOTime(matcher.from)) {
    const minute = minuteOfDay(at.slice(11)) ?? 0
    const from = minuteOfDay(matcher.from) ?? 0
    const to = minuteOfDay(matcher.to) ?? 0
    return from <= to ? minute >= from && minute < to : minute >= from || minute < to
  }
  return at >= toMinute(matcher.from) && at < toMinute(matcher.to)
}

/**
 * Whether a range from `start` to `end` holds a moment `matchers` name: a
 * span that overlaps it, or a moment inside it. A function is asked about
 * every minute the range holds.
 */
function holdsTaken(
  start: string,
  end: string,
  matchers: readonly TimeMatcher[],
): boolean {
  const from = toMinute(start)
  const to = toMinute(end)
  if (from >= to) return false
  const minutes = wallMinutes(from, to)
  return matchers.some((matcher) => {
    if (typeof matcher === 'function') {
      for (let minute = 0; minute < minutes; minute += 1) {
        if (matcher(addMinutes(from, minute))) return true
      }
      return false
    }
    if (typeof matcher === 'object' && 'before' in matcher) {
      return from < toMinute(matcher.before)
    }
    if (typeof matcher === 'object' && 'after' in matcher) {
      // Only minutes after it are taken, so a range may end a minute past it.
      return to > addMinutes(toMinute(matcher.after), 1)
    }
    // A time every day, or a span every day: in the range when the range
    // starts inside it, or it starts inside the range.
    const daily =
      typeof matcher === 'string' ? isISOTime(matcher) : isISOTime(matcher.from)
    if (daily) {
      if (minutes >= DAY_MINUTES) return true
      const begins = typeof matcher === 'string' ? matcher : matcher.from
      const first = `${from.slice(0, 10)}T${begins.slice(0, 5)}`
      const next = addMinutes(first, DAY_MINUTES)
      return (
        matchesMoment(from, matcher) || [first, next].some((at) => at >= from && at < to)
      )
    }
    if (typeof matcher === 'string') {
      const at = toMinute(matcher)
      return at >= from && at < to
    }
    return toMinute(matcher.from) < to && from < toMinute(matcher.to)
  })
}

/**
 * Whether `dateTime` is taken for a range's start (or end): a start can't sit
 * on a taken moment, and an end can't close a range whose last minute is taken.
 * So an end may touch a taken span's start: a meeting can end at 12:00 when
 * 12:00 to 13:00 is taken.
 */
export function matchesTime(
  dateTime: string,
  matchers: TimeMatchers | null | undefined,
  side: 'start' | 'end' = 'start',
): boolean {
  const list = matcherList(matchers)
  if (side === 'start') return list.some((matcher) => matchesMoment(dateTime, matcher))
  return holdsTaken(addMinutes(dateTime, -1), dateTime, list)
}

/** Whether a time slot can be picked: `taken` is struck, as a booked time; `outside` is past `min` or `max`, or out of a range's reach. */
export type SlotState = 'open' | 'taken' | 'outside'

/** A time of day to pick, `HH:mm`, and whether it can be. */
export interface TimeSlot {
  time: string
  state: SlotState
}

/** Which times a day offers, and which of them can be picked. */
export interface SlotRules {
  /** Minutes between slots: a divisor of 60, or of 1440 above 60. */
  step: number
  /** The day's first and last slots, `HH:mm`. All day by default. */
  from?: string
  to?: string
  /** Any granularity, as `outsideBounds` reads them: past them a slot is `outside`. */
  min?: string | null
  max?: string | null
  /** A slot in one is `taken`. */
  unavailable?: TimeMatchers | null
  /** Which end of a range the slots are for: an end may touch a taken span's start. */
  side?: 'start' | 'end'
  /**
   * While an end is picked: the start. Slots at or before it are
   * `outside`, and so are slots past the first taken time after it, since a
   * range never holds a taken time.
   */
  after?: string | null
  /** Times off the step that still get a row, such as a preset's 14:12 or a typed 09:07. */
  include?: readonly string[]
  /** Times the clocks skip that day are left out; an hour that repeats shows once. */
  timeZone?: string
}

/** Whether `step` cuts the day into equal slots: a divisor of 60, or of 1440 above 60. */
function isSlotStep(step: number): boolean {
  if (!Number.isInteger(step) || step < 1) return false
  return step <= 60 ? 60 % step === 0 : DAY_MINUTES % step === 0
}

/**
 * The slots `date` (`yyyy-mm-dd`) offers, in order: one every `step`
 * minutes from `from` to `to`, and each time in `include`, each with its
 * state.
 */
export function daySlots(date: string, rules: SlotRules): TimeSlot[] {
  if (!isSlotStep(rules.step)) {
    throw new RangeError(`A slot step divides the hour or the day: ${rules.step}`)
  }
  const first = minuteOfDay(rules.from) ?? 0
  const last = minuteOfDay(rules.to) ?? DAY_MINUTES - 1
  const minutes = new Set<number>()
  for (let minute = first; minute <= last; minute += rules.step) minutes.add(minute)
  for (const time of rules.include ?? []) {
    const minute = minuteOfDay(time)
    if (minute !== null) minutes.add(minute)
  }
  const unavailable = matcherList(rules.unavailable)
  const after = rules.after ? toMinute(rules.after) : null
  const side = rules.side ?? 'start'
  // Once a range from `after` holds a taken time, every later end is out of reach.
  let reach = after
  let blocked = false
  const slots: TimeSlot[] = []
  for (const minute of [...minutes].sort((a, b) => a - b)) {
    const time = timeOfMinute(minute) ?? '00:00'
    const at = `${date}T${time}`
    if (
      rules.timeZone &&
      toMinute(wallClock(zonedInstant(at, rules.timeZone), rules.timeZone)) !== at
    ) {
      continue
    }
    slots.push({ time, state: slotState(at) })
  }
  return slots

  function slotState(at: string): SlotState {
    if (outsideBounds(at, rules.min, rules.max)) return 'outside'
    if (after === null || reach === null) {
      return matchesTime(at, unavailable, side) ? 'taken' : 'open'
    }
    if (at <= after || blocked) return 'outside'
    blocked = holdsTaken(reach, at, unavailable)
    reach = at
    if (!blocked) return 'open'
    return matchesTime(at, unavailable, 'end') ? 'taken' : 'outside'
  }
}

/**
 * A time moved onto a `step` of minutes from midnight: down (`floor`), up
 * (`ceil`) or to the nearer (`nearest`, up from half way). A time the step
 * can't reach before midnight takes the day's last slot.
 */
export function snapTime(
  time: string,
  step: number,
  to: 'floor' | 'ceil' | 'nearest' = 'nearest',
): string {
  const minute = minuteOfDay(time)
  if (minute === null || !isSlotStep(step)) return time
  const round = to === 'floor' ? Math.floor : to === 'ceil' ? Math.ceil : Math.round
  const snapped = Math.min(round(minute / step) * step, DAY_MINUTES - step)
  return timeOfMinute(snapped) ?? time
}

/** Real minutes between the ends, across a change of clocks in `timeZone`; on the wall clock without one. */
export function rangeMinutes([start, end]: DateTimeRange, timeZone?: string): number {
  if (!timeZone) return wallMinutes(start, end)
  return Math.round(
    (zonedInstant(end, timeZone) - zonedInstant(start, timeZone)) / MINUTE_MS,
  )
}

/** The range between two date-times picked in either order. */
export function orderDateTimeRange(a: string, b: string): DateTimeRange {
  return toMinute(a) <= toMinute(b) ? [a, b] : [b, a]
}

/**
 * Whether a range keeps to `rules`. False for an end at or before its
 * start, an end outside `min` or `max`, a length outside `minMinutes` and
 * `maxMinutes`, or a taken time inside the range, its last minute included.
 */
export function isAllowedDateTimeRange(
  range: DateTimeRange,
  rules: {
    minMinutes?: number
    maxMinutes?: number
    min?: string | null
    max?: string | null
    unavailable?: TimeMatchers | null
    timeZone?: string
  },
): boolean {
  const [start, end] = range
  if (toMinute(end) <= toMinute(start)) return false
  if (
    outsideBounds(start, rules.min, rules.max) ||
    outsideBounds(end, rules.min, rules.max)
  )
    return false
  const length = rangeMinutes(range, rules.timeZone)
  if (rules.minMinutes !== undefined && length < rules.minMinutes) return false
  if (rules.maxMinutes !== undefined && length > rules.maxMinutes) return false
  return !holdsTaken(start, end, matcherList(rules.unavailable))
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>()

/** Words for a time before or after now, as `locale` writes them, made once each. */
function relativeFormatter(locale: string | undefined, style: 'long' | 'narrow') {
  const key = `${locale ?? ''}|${style}`
  let format = relativeFormats.get(key)
  if (!format) {
    format = new Intl.RelativeTimeFormat(locale, { style, numeric: 'auto' })
    relativeFormats.set(key, format)
  }
  return format
}

/**
 * A day as a list of what happened heads it, seen from `now` (both
 * `yyyy-mm-dd`): Today, Yesterday, the weekday for the rest of the last
 * week, then the date, with its year once it isn't this year's. A day after
 * `now`, from a clock that runs ahead, is Today.
 */
export function dayHeading(date: string, now: string, locale?: string): string {
  const ago = daysBetween(date, now)
  if (ago <= 1) {
    const words = relativeFormatter(locale, 'long')
    return capitalise(words.format(-Math.max(0, ago), 'day'), locale)
  }
  if (ago < 7) return capitalise(formatDate(date, locale, { weekday: 'long' }), locale)
  return dayAndMonth(date, now, locale)
}

/** The day a row of a log shows (both `yyyy-mm-dd`): Today, Yesterday or Tomorrow, else as `shortDay`, which is all it can say with no `now`, as on the server. */
export function logDay(date: string, now: string | null, locale?: string): string {
  const near = now === null ? null : nearDay(date, now, locale)
  return near === null ? shortDay(date, now, locale) : capitalise(near, locale)
}

/** A day with its weekday, for a narrow column: “Mon 7 Dec”, with its year once it isn't `now`'s. */
export function shortDay(date: string, now: string | null, locale?: string): string {
  return formatDate(date, locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(now === null || date.slice(0, 4) === now.slice(0, 4) ? {} : { year: 'numeric' }),
  })
}

/** A day as its day and month, with its year once it isn't `now`'s (24 Nov, 3 Mar 2025). */
export function dayAndMonth(date: string, now: string, locale?: string): string {
  return formatDate(date, locale, {
    day: 'numeric',
    month: 'short',
    ...(date.slice(0, 4) === now.slice(0, 4) ? {} : { year: 'numeric' }),
  })
}

/** A day with its weekday, and its year once it isn't `now`'s (Mon, 21 Dec; Mon, 5 Jan 2026). */
export function weekdayAndDate(date: string, now: string, locale?: string): string {
  return formatDate(date, locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(date.slice(0, 4) === now.slice(0, 4) ? {} : { year: 'numeric' }),
  })
}

/** Days from `start` to `end` as their days and months, with the year once either isn't in `now`'s (12 – 18 Dec). */
export function dayAndMonthRange(
  start: string,
  end: string,
  now: string,
  locale?: string,
): string {
  const year = now.slice(0, 4)
  return formatDateRange(start, end, locale, {
    day: 'numeric',
    month: 'short',
    ...(start.slice(0, 4) === year && end.slice(0, 4) === year
      ? {}
      : { year: 'numeric' }),
  })
}

/**
 * A day near `now` as a sentence writes it (both `yyyy-mm-dd`): yesterday,
 * today or tomorrow in `locale`'s words, and null for any other day, which
 * reads better as its date.
 */
export function nearDay(date: string, now: string, locale?: string): string | null {
  const ahead = -daysBetween(date, now)
  if (Math.abs(ahead) > 1) return null
  return relativeFormatter(locale, 'long').format(ahead, 'day')
}

/** A count of days in words: 1 day, 6 days. */
export function dayCount(days: number, locale?: string): string {
  return numberFormatter(locale, {
    style: 'unit',
    unit: 'day',
    unitDisplay: 'long',
  }).format(days)
}

/** A day seen from `now` (both `yyyy-mm-dd`): tomorrow, in 16 days, yesterday, 3 days ago, today. */
export function relativeDay(date: string, now: string, locale?: string): string {
  return relativeFormatter(locale, 'long').format(daysBetween(now, date), 'day')
}

function agoIn(
  style: 'narrow' | 'long',
  instant: string | number,
  now: number,
  locale?: string,
): string | null {
  const seconds = Math.max(0, (now - instantTime(instant)) / 1000)
  const words = relativeFormatter(locale, style)
  if (seconds < 60) return words.format(0, 'second')
  if (seconds < 3600) return words.format(-Math.floor(seconds / 60), 'minute')
  if (seconds < 86_400) return words.format(-Math.floor(seconds / 3600), 'hour')
  return null
}

/**
 * How far ahead a day is from `now` (both `yyyy-mm-dd`), as a list of what is
 * coming heads it: Today, Tomorrow, In 3 days, then whole weeks from two
 * weeks on and whole months from two months on, in `locale`'s words. A day
 * before `now` is Today.
 */
export function dayAhead(date: string, now: string, locale?: string): string {
  const days = Math.max(0, daysBetween(now, date))
  const words = relativeFormatter(locale, 'long')
  if (days < 14) return capitalise(words.format(days, 'day'), locale)
  if (days < 60) return capitalise(words.format(Math.floor(days / 7), 'week'), locale)
  let months = monthsBetween(now.slice(0, 7), date.slice(0, 7))
  if (addMonths(now, months) > date) months -= 1
  return capitalise(words.format(months, 'month'), locale)
}

/**
 * How long ago `instant` was at `now`, in a word or two: now, 5m ago, 2h ago,
 * as `locale` writes it narrow. Null once it was a day or more ago, when a
 * clock time reads better.
 */
export function timeAgo(
  instant: string | number,
  now: number,
  locale?: string,
): string | null {
  return agoIn('narrow', instant, now, locale)
}

/**
 * When `instant` was, in the fewest characters, as a list's rows end with
 * it: now, 5m, 2h, then the weekday for the rest of the last week, then the
 * date, with its year once it isn't this year's (Sun, 24 Nov, 3 Mar 2025).
 * Days are read on `timeZone`'s calendar.
 */
export function shortAge(
  instant: string | number,
  now: number,
  locale?: string,
  timeZone?: string,
): string {
  const seconds = Math.max(0, (now - instantTime(instant)) / 1000)
  if (seconds < 60) return relativeFormatter(locale, 'narrow').format(0, 'second')
  const unit = (value: number, of: 'minute' | 'hour') =>
    numberFormatter(locale, {
      style: 'unit',
      unit: of,
      unitDisplay: 'narrow',
    }).format(value)
  if (seconds < 3600) return unit(Math.floor(seconds / 60), 'minute')
  if (seconds < 86_400) return unit(Math.floor(seconds / 3600), 'hour')
  const day = dayOf(instant, timeZone)
  const on = today(timeZone, now)
  if (daysBetween(day, on) < 7) return formatDate(day, locale, { weekday: 'short' })
  return dayAndMonth(day, on, locale)
}

/**
 * When `instant` was, as a comment's header says it: now, 5m ago, 2h ago
 * under a day, then Yesterday, then the day and month, with the year once it
 * isn't this year's. Days are read on `timeZone`'s calendar.
 */
export function agoOrDate(
  instant: string | number,
  now: number,
  locale?: string,
  timeZone?: string,
): string {
  const ago = timeAgo(instant, now, locale)
  if (ago) return ago
  const day = dayOf(instant, timeZone)
  const on = today(timeZone, now)
  if (daysBetween(day, on) <= 1) return dayHeading(day, on, locale)
  return dayAndMonth(day, on, locale)
}

/**
 * The same moment as an English sentence ends with it: just now, 5 minutes
 * ago, 2 hours ago under a day, then yesterday, then on 19 Sept, with the
 * year once it isn't this year's.
 */
export function agoInSentence(
  instant: string | number,
  now: number,
  locale?: string,
  timeZone?: string,
): string {
  if (now - instantTime(instant) < 60_000) return 'just now'
  const ago = agoIn('long', instant, now, locale)
  if (ago) return ago
  const day = dayOf(instant, timeZone)
  const on = today(timeZone, now)
  return nearDay(day, on, locale) ?? `on ${dayAndMonth(day, on, locale)}`
}

/** The time of day `instant` falls on in `timeZone`, as `locale` tells it: 2:05 PM, 14:05. */
export function clockTime(
  instant: string | number,
  locale?: string,
  timeZone?: string,
): string {
  return formatTime(timeOf(instant, timeZone), locale, localeHourCycle(locale))
}

/** Where and how a part writes its instants. */
export interface Clock {
  /** Epoch ms. */
  now: number
  locale?: string
  timeZone?: string
}

/** The day `instant` falls on, written out as a sentence holds it: 22 March 2027. */
export function fullDay(instant: string | number, { locale, timeZone }: Clock): string {
  return formatDate(dayOf(instant, timeZone), locale, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

/** A moment to the minute, after a word of the sentence's own such as “by” or “since”: tomorrow at 14:20, 29 Dec at 14:20. */
export function bareMoment(
  instant: string | number,
  { now, locale, timeZone }: Clock,
): string {
  const day = dayOf(instant, timeZone)
  const on = today(timeZone, now)
  const date = nearDay(day, on, locale) ?? dayAndMonth(day, on, locale)
  return `${date} at ${clockTime(instant, locale, timeZone)}`
}

/** A moment as briefly as it stays clear, after a word of the sentence's own: 14:20 today, else tomorrow at 14:20, 29 Dec at 14:20. */
export function shortMoment(instant: string | number, clock: Clock): string {
  const { now, locale, timeZone } = clock
  return dayOf(instant, timeZone) === today(timeZone, now)
    ? clockTime(instant, locale, timeZone)
    : bareMoment(instant, clock)
}

/** When something happens, to the minute, as an English sentence holds it: tomorrow at 14:20, on 29 Dec at 14:20. */
export function momentWords(instant: string | number, clock: Clock): string {
  const { now, locale, timeZone } = clock
  const near = nearDay(dayOf(instant, timeZone), today(timeZone, now), locale)
  return `${near ? '' : 'on '}${bareMoment(instant, clock)}`
}

/** How long something lasts, to the minute, as an English sentence holds it: until tomorrow at 14:20, until 29 Dec at 14:20. */
export function untilWords(instant: string | number, clock: Clock): string {
  return `until ${bareMoment(instant, clock)}`
}

/** `instant` in full on `timeZone`'s wall clock: 17 Nov 2026, 09:42. */
export function instantLabel(
  instant: string | number,
  locale?: string,
  timeZone?: string,
): string {
  return formatDate(wallClock(instant, timeZone).slice(0, 16), locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

/*
 * Times along a chart's axis. A time is an instant in milliseconds, read
 * once from what the data holds. A calendar value (`yyyy-mm-dd`, `yyyy-mm`,
 * or a date and time with no zone) means the same day and hour everywhere,
 * so it is read on a UTC calendar, where no day is 23 or 25 hours long, and
 * written there. An instant (an ISO string with `Z` or an offset, a `Date`,
 * or milliseconds) is one moment, written on the wall clock of a time zone.
 * Ticks fall on that clock's boundaries: midnights, firsts of the month,
 * whole hours, and are placed at the instant they fall on, so a day the
 * clock changes is as long as it really is.
 */

/** A calendar unit a time can fall on, coarsest last. */
export type TimeUnit = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year'

/** A time read from data: its instant in ms, and whether it was a moment rather than a calendar value. */
export interface ReadTime {
  time: number
  instant: boolean
}

const ZONED = /(?:Z|[+-]\d{2}:?\d{2})$/i
const SECOND_MS = 1000
const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000

/**
 * The time `value` holds, or null when it holds none: a `yyyy-mm-dd` day or a
 * `yyyy-mm` month at its first midnight, a `yyyy-mm-ddTHH:mm[:ss]` date and
 * time, each on a UTC calendar; an ISO instant with `Z` or an offset, a
 * valid `Date`, or a finite number of milliseconds, each a moment.
 */
export function readTime(value: unknown): ReadTime | null {
  if (typeof value === 'number')
    return Number.isFinite(value) ? { time: value, instant: true } : null
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isNaN(time) ? null : { time, instant: true }
  }
  if (typeof value !== 'string') return null
  const text: string = value
  const day = text.slice(0, 10)
  if (isISOMonth(text)) return { time: instant(firstOfMonth(text)), instant: false }
  if (isISODate(text)) return { time: instant(text), instant: false }
  if (ZONED.test(text)) {
    const time = Date.parse(text)
    return Number.isNaN(time) || !isISODate(day) ? null : { time, instant: true }
  }
  const { date, time } = splitDateTime(text)
  if (date === null || time === null) return null
  const parts = timeParts(time)
  if (!parts) return null
  return { time: instant(`${date}T${time.slice(0, 8)}`), instant: false }
}

/** A time's fields on the wall clock of a zone. */
interface WallFields {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

const wallFormats = new Map<string, Intl.DateTimeFormat>()

/** `time`'s fields on `timeZone`'s wall clock; on UTC's, worked out with no formatter. */
function wallFields(time: number, timeZone: string): WallFields {
  if (timeZone === 'UTC') {
    const at = new Date(time)
    return {
      year: at.getUTCFullYear(),
      month: at.getUTCMonth() + 1,
      day: at.getUTCDate(),
      hour: at.getUTCHours(),
      minute: at.getUTCMinutes(),
      second: at.getUTCSeconds(),
    }
  }
  let format = wallFormats.get(timeZone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hourCycle: 'h23',
    })
    wallFormats.set(timeZone, format)
  }
  const fields: Record<string, number> = {}
  for (const part of format.formatToParts(time)) fields[part.type] = Number(part.value)
  return {
    year: fields.year ?? 1970,
    month: fields.month ?? 1,
    day: fields.day ?? 1,
    // Some engines write midnight as 24 even with `h23`.
    hour: (fields.hour ?? 0) % 24,
    minute: fields.minute ?? 0,
    second: fields.second ?? 0,
  }
}

/** The wall clock `fields` names, as milliseconds on a UTC calendar. */
function wallTime({ year, month, day, hour, minute, second }: WallFields): number {
  const at = new Date(0)
  at.setUTCFullYear(year, month - 1, day)
  at.setUTCHours(hour, minute, second, 0)
  return at.getTime()
}

/** How far `timeZone`'s wall clock is ahead of UTC at `time`, in ms. */
function offsetMs(time: number, timeZone: string): number {
  if (timeZone === 'UTC') return 0
  const whole = Math.floor(time / SECOND_MS) * SECOND_MS
  return wallTime(wallFields(whole, timeZone)) - whole
}

/**
 * The instant `timeZone`'s wall clock shows `fields`. A time the clock skips
 * as it springs forward lands just after the change; one it shows twice as
 * it falls back is the first.
 */
function zonedTime(fields: WallFields, timeZone: string): number {
  const wall = wallTime(fields)
  if (timeZone === 'UTC') return wall
  const first = wall - offsetMs(wall, timeZone)
  const second = wall - offsetMs(first, timeZone)
  if (first === second) return first
  // Across a change, the earlier reading that shows this wall time, else the later one.
  const earlier = Math.min(first, second)
  return wallTime(wallFields(earlier, timeZone)) === wall
    ? earlier
    : Math.max(first, second)
}

/** The visitor's own time zone. */
export function browserTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC'
}

/** How far `zone`'s wall clock is ahead of UTC at `at`, in minutes; null for a name `Intl` doesn't know. */
export function zoneOffset(zone: string, at: number = Date.now()): number | null {
  try {
    return Math.round(offsetMs(at, zone) / MINUTE_MS)
  } catch {
    return null
  }
}

/** An offset in minutes as people write it: GMT+1, GMT+5:30, GMT−3 (with a true minus), GMT for none. */
export function offsetLabel(minutes: number): string {
  if (minutes === 0) return 'GMT'
  const whole = Math.abs(minutes)
  const hours = Math.floor(whole / 60)
  const rest = whole % 60
  return `GMT${minutes < 0 ? '−' : '+'}${hours}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`
}

const nameFormats = new Map<string, Intl.DateTimeFormat>()

/**
 * What `locale` calls `zone` at `at`: its `long` name, "British Summer
 * Time", or its `generic` one, "United Kingdom Time". Null where `Intl` has
 * no name for it, only an offset, and for a name it doesn't know.
 */
export function zoneName(
  zone: string,
  at: number = Date.now(),
  locale?: string,
  style: 'long' | 'generic' = 'long',
): string | null {
  const read = (timeZoneName: 'long' | 'longGeneric' | 'longOffset') => {
    const key = `${locale ?? ''}|${zone}|${timeZoneName}`
    let format = nameFormats.get(key)
    if (!format) {
      format = new Intl.DateTimeFormat(locale, {
        timeZone: zone,
        timeZoneName,
      })
      nameFormats.set(key, format)
    }
    return format.formatToParts(at).find((part) => part.type === 'timeZoneName')?.value
  }
  try {
    const name = read(style === 'long' ? 'long' : 'longGeneric')
    // With no name of its own, `Intl` writes the offset, as "GMT+03:00".
    if (!name || name === read('longOffset') || /^(GMT|UTC)[+−-]\d/.test(name))
      return null
    return name
  } catch {
    return null
  }
}

/** A zone's place, the last part of its IANA name: Port of Spain for America/Port_of_Spain. */
export function zoneCity(zone: string): string {
  return (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ')
}

/** Which clock times are in, by its place: London time. */
export function zoneWords(zone: string): string {
  return `${zoneCity(zone)} time`
}

/** One step between ticks: a unit, so many of it. */
export interface TimeInterval {
  unit: TimeUnit
  step: number
}

const DAY_LENGTH = 24 * HOUR_MS
const UNIT_MS: Record<TimeUnit, number> = {
  second: SECOND_MS,
  minute: MINUTE_MS,
  hour: HOUR_MS,
  day: DAY_LENGTH,
  week: 7 * DAY_LENGTH,
  // The Gregorian calendar's average month and year.
  month: (365.2425 / 12) * DAY_LENGTH,
  year: 365.2425 * DAY_LENGTH,
}

// d3-time's tick intervals: a step a person counts in, from a second to a year.
const INTERVALS: readonly TimeInterval[] = [
  { unit: 'second', step: 1 },
  { unit: 'second', step: 5 },
  { unit: 'second', step: 15 },
  { unit: 'second', step: 30 },
  { unit: 'minute', step: 1 },
  { unit: 'minute', step: 5 },
  { unit: 'minute', step: 15 },
  { unit: 'minute', step: 30 },
  { unit: 'hour', step: 1 },
  { unit: 'hour', step: 3 },
  { unit: 'hour', step: 6 },
  { unit: 'hour', step: 12 },
  { unit: 'day', step: 1 },
  { unit: 'day', step: 2 },
  { unit: 'week', step: 1 },
  { unit: 'month', step: 1 },
  { unit: 'month', step: 3 },
  { unit: 'year', step: 1 },
]

const intervalLength = ({ unit, step }: TimeInterval) => UNIT_MS[unit] * step

/**
 * The intervals of d3's list, then round numbers of years, that mark at
 * least one and at most `most` ticks over `span` ms, coarsest first: the
 * steps an axis of times chooses among by the room it has.
 */
export function timeIntervals(span: number, most = 40): TimeInterval[] {
  const years: TimeInterval[] = []
  for (let power = 1; power <= 1e4; power *= 10) {
    for (const share of [1, 2, 5]) {
      if (power * share > 1) years.push({ unit: 'year', step: power * share })
    }
  }
  return [...INTERVALS, ...years]
    .filter((interval) => {
      const count = span / intervalLength(interval)
      return count <= most && count >= 0.5
    })
    .reverse()
}

/** The first of `fields`' boundaries of `unit` at or before it, on its wall clock. */
function floorFields(fields: WallFields, unit: TimeUnit, firstDay: Weekday): WallFields {
  const { year, month, day } = fields
  switch (unit) {
    case 'second':
      return fields
    case 'minute':
      return { ...fields, second: 0 }
    case 'hour':
      return { ...fields, minute: 0, second: 0 }
    case 'day':
      return { year, month, day, hour: 0, minute: 0, second: 0 }
    case 'week': {
      const date = startOfWeek(toISODate({ year, month, day }) ?? '1970-01-01', firstDay)
      const parts = fromISODate(date)
      return {
        year: parts.year ?? year,
        month: parts.month ?? month,
        day: parts.day ?? day,
        hour: 0,
        minute: 0,
        second: 0,
      }
    }
    case 'month':
      return { year, month, day: 1, hour: 0, minute: 0, second: 0 }
    case 'year':
      return { year, month: 1, day: 1, hour: 0, minute: 0, second: 0 }
  }
}

/** `fields` moved on by one `unit` of the calendar. */
function nextFields(fields: WallFields, unit: TimeUnit): WallFields {
  switch (unit) {
    case 'second':
    case 'minute':
    case 'hour':
      return fields
    case 'day':
    case 'week': {
      const date = addDays(toISODate(fields) ?? '1970-01-01', unit === 'day' ? 1 : 7)
      const parts = fromISODate(date)
      return {
        ...fields,
        year: parts.year ?? fields.year,
        month: parts.month ?? fields.month,
        day: parts.day ?? fields.day,
      }
    }
    case 'month':
      return fields.month === 12
        ? { ...fields, year: fields.year + 1, month: 1 }
        : { ...fields, month: fields.month + 1 }
    case 'year':
      return { ...fields, year: fields.year + 1 }
  }
}

/** Whether a boundary of `interval` is one its ticks mark: every `step`th, counted from the unit above. */
function marks(fields: WallFields, { unit, step }: TimeInterval): boolean {
  if (step === 1) return true
  switch (unit) {
    case 'second':
      return fields.second % step === 0
    case 'minute':
      return fields.minute % step === 0
    case 'hour':
      return fields.hour % step === 0
    case 'day':
      return (fields.day - 1) % step === 0
    case 'week':
      return true
    case 'month':
      return (fields.month - 1) % step === 0
    case 'year':
      return fields.year % step === 0
  }
}

/**
 * The ticks of `interval` from `domain[0]` to `domain[1]`, both instants in
 * ms, on `timeZone`'s wall clock: its whole seconds, minutes and hours, its
 * midnights, the starts of its weeks (on `firstDay`), months and years.
 * Seconds, minutes and hours count on in real time, so an hour the clock
 * repeats is marked once each time it passes; longer units count on the
 * calendar, each at the instant its midnight falls on.
 */
export function timeTicks(
  domain: readonly [number, number],
  interval: TimeInterval,
  timeZone: string,
  firstDay: Weekday = 1,
): number[] {
  const [low, high] = domain
  if (!(high >= low) || !Number.isFinite(low) || !Number.isFinite(high)) return []
  const { unit } = interval
  const ticks: number[] = []
  // A guard against a span far longer than the interval suits, which would mark thousands.
  const limit = 1000
  if (unit === 'second' || unit === 'minute') {
    // A zone's offset is a whole number of minutes, so these steps fall on the wall clock's own.
    const length = UNIT_MS[unit] * interval.step
    const offset = offsetMs(low, timeZone)
    for (
      let time = Math.ceil((low + offset) / length) * length - offset;
      time <= high && ticks.length < limit;
      time += length
    ) {
      ticks.push(time)
    }
    return ticks
  }
  if (unit === 'hour') {
    // Hours count on in real time, each marked by the hour the wall clock shows then.
    let time = zonedTime(
      floorFields(wallFields(low, timeZone), 'hour', firstDay),
      timeZone,
    )
    if (time > low) time -= HOUR_MS
    for (; time <= high && ticks.length < limit; time += HOUR_MS) {
      if (time >= low && marks(wallFields(time, timeZone), interval)) ticks.push(time)
    }
    return ticks
  }
  let fields = floorFields(wallFields(low, timeZone), unit, firstDay)
  for (let count = 0; count < limit * interval.step * 31; count += 1) {
    const time = zonedTime(fields, timeZone)
    if (time > high || ticks.length >= limit) break
    if (time >= low && marks(fields, interval)) ticks.push(time)
    fields = nextFields(fields, unit)
  }
  return ticks
}

/** The coarsest unit `time` falls on the boundary of, on `timeZone`'s wall clock, weeks aside. */
export function boundaryOf(time: number, timeZone: string): TimeUnit {
  const { month, day, hour, minute, second } = wallFields(time, timeZone)
  if (time % SECOND_MS !== 0 || second !== 0) return 'second'
  if (minute !== 0) return 'minute'
  // A zone that springs forward at midnight starts that day at 1:00.
  if (hour !== 0 && wallFields(time - 1, timeZone).day === day) return 'hour'
  if (day !== 1) return 'day'
  if (month !== 1) return 'month'
  return 'year'
}

/**
 * The coarsest unit whose boundary `timeZone`'s wall clock crosses after
 * `after` and by `time`, weeks aside: Mon 2 Feb after Fri 30 Jan crosses a
 * month. The time after the one before it on an axis of rows says what
 * changed at it, as `boundaryOf` does on an axis of time.
 */
export function boundaryBetween(after: number, time: number, timeZone: string): TimeUnit {
  const before = wallFields(after, timeZone)
  const at = wallFields(time, timeZone)
  if (at.year !== before.year) return 'year'
  if (at.month !== before.month) return 'month'
  if (at.day !== before.day) return 'day'
  if (at.hour !== before.hour) return 'hour'
  if (at.minute !== before.minute) return 'minute'
  return 'second'
}

/**
 * The finest unit any of `times` holds on `timeZone`'s wall clock: `year`
 * when each is the start of one, `day` when each is a midnight, `second`
 * when any has seconds. A tick's or a row's label is written that fine.
 */
export function timeUnitOf(
  times: readonly number[],
  timeZone: string,
): Exclude<TimeUnit, 'week'> {
  const order = ['second', 'minute', 'hour', 'day', 'month', 'year'] as const
  let finest = order.length - 1
  for (const time of times) {
    finest = Math.min(
      finest,
      order.indexOf(boundaryOf(time, timeZone) as (typeof order)[number]),
    )
    if (finest === 0) break
  }
  return order[finest]!
}

const instantFormats = new Map<string, Intl.DateTimeFormat>()

/** An instant, in milliseconds or ISO, as `locale` writes it with `options` on `timeZone`'s wall clock. */
export function formatInstant(
  time: string | number,
  locale: Intl.LocalesArgument,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
  timeZone: string,
): string {
  return instantFormatter(locale, options, timeZone).format(instantTime(time))
}

function instantFormatter(
  locale: Intl.LocalesArgument,
  options: Omit<Intl.DateTimeFormatOptions, 'timeZone'>,
  timeZone: string,
): Intl.DateTimeFormat {
  const key = `${String(locale ?? '')}|${timeZone}|${JSON.stringify(options)}`
  let format = instantFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      ...options,
      calendar: 'gregory',
      timeZone,
    })
    instantFormats.set(key, format)
  }
  return format
}

const TICK_FORMATS: Record<Exclude<TimeUnit, 'week'>, Intl.DateTimeFormatOptions> = {
  second: { hour: 'numeric', minute: '2-digit', second: '2-digit' },
  minute: { hour: 'numeric', minute: '2-digit' },
  hour: { hour: 'numeric', minute: '2-digit' },
  day: { day: 'numeric', month: 'short' },
  month: { month: 'short' },
  year: { year: 'numeric' },
}

/**
 * A tick's label, as short as the boundary it falls on lets it be, as d3's
 * multi-scale format writes it: 14:05:30, 14:05, 14:00, 17 Nov, Dec, 2027.
 * Each tick says only what changed at it, so the months after a year's
 * tick read Feb, Mar, and the tick at midnight names its day. `unit` is
 * that boundary, when the axis knows it better, as an axis of rows does.
 */
export function timeTickLabel(
  time: number,
  locale: Intl.LocalesArgument,
  timeZone: string,
  unit: TimeUnit = boundaryOf(time, timeZone),
): string {
  return formatInstant(
    time,
    locale,
    TICK_FORMATS[unit as Exclude<TimeUnit, 'week'>],
    timeZone,
  )
}

/**
 * A time as a tooltip, the data table and a screen reader name it, as fine
 * as `unit`, the finest its chart's times hold: 2026, Nov 2026, 17 Nov
 * 2026, 17 Nov 2026, 14:05, or the time of day alone when `oneDay`, every
 * time the chart shows being on one day.
 */
export function timeLabel(
  time: number,
  unit: Exclude<TimeUnit, 'week'>,
  locale: Intl.LocalesArgument,
  timeZone: string,
  oneDay = false,
): string {
  return formatInstant(time, locale, timeLabelOptions(unit, oneDay), timeZone)
}

/**
 * Two times as `timeLabel` names each, sharing what they have in common:
 * 2–8 Nov 2026, Oct – Dec 2026, 10 Nov, 6:00 – 12 Nov 2026, 7:00.
 */
export function timeRangeLabel(
  start: number,
  end: number,
  unit: Exclude<TimeUnit, 'week'>,
  locale: Intl.LocalesArgument,
  timeZone: string,
  oneDay = false,
): string {
  const options = timeLabelOptions(unit, oneDay)
  const format = instantFormatter(locale, options, timeZone)
  const range = format.formatRangeToParts(start, end)
  // Times of day on two days share nothing in a range, so it writes one year twice.
  const years = range.filter(({ type }) => type === 'year')
  if (years.length === 2 && years[0]!.value === years[1]!.value) {
    const order = format.formatToParts(end).map(({ type }) => type)
    const dayAndTime = { ...options, year: undefined }
    const isYearFirst = order.indexOf('year') < order.indexOf('day')
    const between = range.filter(({ source }) => source === 'shared')
    return [
      formatInstant(start, locale, isYearFirst ? options : dayAndTime, timeZone),
      plainSpaces(between.map(({ value }) => value).join('')),
      formatInstant(end, locale, isYearFirst ? dayAndTime : options, timeZone),
    ].join('')
  }
  const hourOf = (time: number) =>
    format.formatToParts(time).find(({ type }) => type === 'hour')?.value
  // A range pads its hours where a time alone doesn't: 06:00 beside 6:00 in British English.
  const parts = range.map(({ type, value, source }) =>
    type === 'hour' ? (hourOf(source === 'endRange' ? end : start) ?? value) : value,
  )
  return plainSpaces(parts.join(''))
}

function timeLabelOptions(
  unit: Exclude<TimeUnit, 'week'>,
  oneDay: boolean,
): Intl.DateTimeFormatOptions {
  const date: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }
  const clock: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    ...(unit === 'second' ? { second: '2-digit' } : {}),
  }
  if (unit === 'year') return { year: 'numeric' }
  if (unit === 'month') return { month: 'short', year: 'numeric' }
  if (unit === 'day') return date
  return oneDay ? clock : { ...date, ...clock }
}

/** Whether every one of `times` falls on one day of `timeZone`'s wall clock. */
export function onOneDay(times: readonly number[], timeZone: string): boolean {
  const [first] = times
  if (first === undefined) return true
  const day = (time: number) => {
    const { year, month, day } = wallFields(time, timeZone)
    return `${year}-${month}-${day}`
  }
  const firstDay = day(first)
  return times.every((time) => day(time) === firstDay)
}

/** About how long one `unit` lasts, in ms: a month and a year as the calendar's averages. */
export function unitLength(unit: TimeUnit): number {
  return UNIT_MS[unit]
}
