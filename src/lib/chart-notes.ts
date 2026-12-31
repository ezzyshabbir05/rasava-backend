import {
  addDays,
  addMonths,
  formatDate,
  formatDateRange,
  formatDateRangeEnds,
  isISODate,
  isISOMonth,
  isoInstant,
  lastOfMonth,
  readTime,
  unitLength,
  wallClock,
  zonedInstant,
} from '@/lib/dates'
import type { ReactNode } from 'react'

/*
 * What a chart's parts say of its stops, such as a launch on its date: each
 * note's time read on the axis's clock, and the stops it belongs to, which
 * the tooltip, the table and what is read out give it at. A note belongs to
 * the period it happened in: a row's period runs from its time for as long
 * as the chart's rows are usually apart, so a launch on 20 December is in
 * December's bar, and one in a stretch with no rows is at no stop.
 */

/** A thing said of a chart's times by a part inside it. */
interface ChartNote {
  /** Its own among its chart's. */
  key: string
  /** A calendar date, a moment, or ms, whichever way the rows hold theirs. */
  at: string | number | Date
  /** The last day or moment of one that lasts, such as an outage. */
  end?: string | number | Date
  text: string
  icon?: ReactNode
}

/** A note on its chart's axis. */
interface PlacedNote extends Pick<ChartNote, 'key' | 'text' | 'icon'> {
  /** When it starts, in ms on the axis. */
  start: number
  /** The last moment of one that lasts, in ms on the axis; null for one that doesn't. */
  end: number | null
  /** It was given an hour, among rows closer than days, so its date is written with one. */
  timed: boolean
  /** The first and the last of the stops it belongs to, by their place among the axis's `times`; null at none. */
  stops: readonly [first: number, last: number] | null
}

/** What placing a note needs of a chart's axis of times. */
interface NoteAxis {
  /** The time of every stop the tooltip reaches, in ms, in order. */
  times: readonly number[]
  /** How far apart the rows usually are (`usualGap`), or null when it isn't known. */
  gap: number | null
  /** Each row stands in a slot of its own, so a time with no row belongs to the row before it. */
  rows: boolean
  /** The rows hold moments, not calendar values. */
  instants: boolean
  /** The clock a moment is read on. */
  timeZone: string
}

const DAY = unitLength('day')
const MINUTE = unitLength('minute')
/** The shortest month, from which rows are counted in months. */
const MONTH = 28 * DAY
/** The calendar's average month, in days. */
const MONTH_DAYS = 30.44

/** The clock the axis's times are written on: UTC's for calendar values, which name no zone. */
const clockOf = ({ instants, timeZone }: NoteAxis) => (instants ? timeZone : 'UTC')

/** `value` in ms on the axis, or null when it holds no time. */
function timeOnAxis(value: ChartNote['at'], axis: NoteAxis): number | null {
  const read = readTime(value)
  if (!read) return null
  if (axis.instants) {
    // A calendar value is that day and hour on the chart's clock.
    return read.instant
      ? read.time
      : zonedInstant(isoInstant(read.time).slice(0, 19), axis.timeZone)
  }
  const clock = read.instant
    ? wallClock(read.time, axis.timeZone)
    : isoInstant(read.time).slice(0, 19)
  // Among days or longer rows, an hour would put it between two of them.
  const byDay = axis.gap === null || axis.gap >= DAY
  return readTime(byDay ? clock.slice(0, 10) : clock)!.time
}

/** Whether `value` is a day or a month, with no hour. */
const isDay = (value: ChartNote['at']) => isISODate(value) || isISOMonth(value)

/** The last moment `value` covers as an end, in ms on the axis: a day runs to its last, among rows closer than days. */
function endOnAxis(value: ChartNote['at'], axis: NoteAxis): number | null {
  const day = isISOMonth(value) ? lastOfMonth(value) : isISODate(value) ? value : null
  if (day === null) return timeOnAxis(value, axis)
  return axis.gap !== null && axis.gap < DAY
    ? timeOnAxis(addDays(day, 1), axis)! - 1
    : timeOnAxis(day, axis)
}

/** Where the period of the row at `time` ends, in ms: that moment starts the next. */
function periodEnd(time: number, axis: NoteAxis): number {
  const { gap } = axis
  if (gap === null) return time + 1
  if (gap < DAY) return time + gap
  const clock = clockOf(axis)
  const [date = '', hour = ''] = wallClock(time, clock).split('T')
  // On the calendar, so a month is as long as it is, and so is a day the clock changes.
  const next =
    gap >= MONTH
      ? addMonths(date, Math.round(gap / DAY / MONTH_DAYS))
      : addDays(date, Math.round(gap / DAY))
  return zonedInstant(`${next}T${hour}`, clock)
}

/** The stop whose period holds `time`, by its place, or null. */
function stopHolding(time: number, axis: NoteAxis): number | null {
  const { times } = axis
  const at = times.map((stop) => stop <= time).lastIndexOf(true)
  if (at === -1) return null
  const inSlot = axis.rows && at < times.length - 1
  return inSlot || time < periodEnd(times[at]!, axis) ? at : null
}

/**
 * Each of `notes` on `axis`. One that lasts belongs to every stop from the
 * one its start is in to the last by its end. Throws, naming the note, on a
 * time it can't read and an end before its start.
 */
function placeNotes(notes: readonly ChartNote[], axis: NoteAxis): PlacedNote[] {
  return notes.map(({ key, at, end: until, text, icon }) => {
    const start = timeOnAxis(at, axis)
    const end = until === undefined ? null : endOnAxis(until, axis)
    if (start === null || (until !== undefined && end === null)) {
      throw new Error(
        `"${text}" has no date the chart can read: give \`at\` and \`end\` as an ISO date or instant, a \`Date\` or milliseconds.`,
      )
    }
    if (end !== null && end < start) throw new Error(`"${text}" ends before it starts.`)
    const hourly = axis.gap !== null && axis.gap < DAY
    const placed = {
      key,
      text,
      icon,
      start,
      end,
      timed: hourly && !(isDay(at) && (until === undefined || isDay(until))),
    }
    const own = stopHolding(start, axis)
    if (end === null) return { ...placed, stops: own === null ? null : [own, own] }
    const first = own ?? axis.times.findIndex((stop) => stop > start)
    const last = axis.times.map((stop) => stop <= end).lastIndexOf(true)
    return { ...placed, stops: first === -1 || last < first ? null : [first, last] }
  })
}

/** How a note's date is written. */
interface NoteDateOptions {
  axis: NoteAxis
  locale: string | undefined
  month?: 'long' | 'short'
  /** Says the two ends of a span in words, in place of the dash. */
  join?: (from: string, to: string) => string
}

/**
 * When a note is, or two notes and everything between them: 20 December,
 * 10–12 November, with its hour if it was given one among rows closer than
 * days, to the second among rows closer than a minute, and with its year when that isn't the one the chart ends in.
 */
function noteDate(
  { start, end, timed }: Pick<PlacedNote, 'start' | 'end' | 'timed'>,
  { axis, locale, month = 'long', join }: NoteDateOptions,
): string {
  const clock = clockOf(axis)
  const read = (time: number) => wallClock(time, clock).slice(0, timed ? 19 : 10)
  const from = read(start)
  const to = end === null ? from : read(end)
  const latest = axis.times.at(-1)
  const year = latest === undefined ? null : wallClock(latest, clock).slice(0, 4)
  const options: Omit<Intl.DateTimeFormatOptions, 'timeZone'> = {
    day: 'numeric',
    month,
    ...(from.slice(0, 4) === year && to.slice(0, 4) === year ? {} : { year: 'numeric' }),
    ...(timed ? { hour: 'numeric', minute: '2-digit' } : {}),
    ...(timed && axis.gap !== null && axis.gap < MINUTE ? { second: '2-digit' } : {}),
  }
  if (from === to) return formatDate(from, locale, options)
  const ends = join && formatDateRangeEnds(from, to, locale, options)
  return ends ? join(...ends) : formatDateRange(from, to, locale, options)
}

/**
 * Whether the stop at `time` is named by all a note's date says: its day
 * among days, its moment among rows closer than days. A week or a month is
 * named by its first day, or by no day, so it never is.
 */
function isNamedAt({ start, end, timed }: PlacedNote, time: number, axis: NoteAxis) {
  const { gap } = axis
  if (gap !== null && gap < DAY) return timed && end === null && start === time
  if (gap !== null && gap >= 2 * DAY) return false
  const dayOf = (each: number) => wallClock(each, clockOf(axis)).slice(0, 10)
  return dayOf(start) === dayOf(time) && dayOf(end ?? start) === dayOf(time)
}

/** A note at one stop, as the tooltip, the table and what is read out give it. */
interface StopNote extends Pick<ChartNote, 'text' | 'icon'> {
  /** Its own date, where the stop's name doesn't say it, such as a day in a month's bar; or null. */
  date: string | null
}

/** The notes at the stop at `index` of the axis's `times`, earliest first. */
function notesAt(
  notes: readonly PlacedNote[],
  index: number,
  options: NoteDateOptions,
): StopNote[] {
  const { axis } = options
  const time = axis.times[index]
  if (time === undefined) return []
  return notes
    .filter(({ stops }) => stops !== null && stops[0] <= index && index <= stops[1])
    .sort((a, b) => a.start - b.start)
    .map((note) => ({
      text: note.text,
      icon: note.icon,
      date: isNamedAt(note, time, axis) ? null : noteDate(note, options),
    }))
}

export {
  type ChartNote,
  type NoteAxis,
  noteDate,
  type NoteDateOptions,
  notesAt,
  type PlacedNote,
  placeNotes,
  type StopNote,
}
