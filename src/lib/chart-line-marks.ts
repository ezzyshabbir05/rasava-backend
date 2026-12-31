import type { MarkKind, SeriesSpans } from '@/lib/chart-frame'
import { numberOf, type SeriesValueOf, type Span } from '@/lib/chart-math'
import { type Band, bandCentre, type NumberScale } from '@/lib/chart-scale'
import type { LinePoint } from '@/lib/line-path'

/*
 * Lines: each series' line runs through its values, one for each category,
 * and never stacks. Its span in a row is its value at both ends. The points
 * a line or an area is drawn through, as fractions of the plot, come from
 * here too.
 */

const lineMarks: MarkKind = {
  mark: 'line',
  stacks: false,
  runsOn: true,
  stands: 'point',
  spans: ({ count, valueOf, series, shown }) => ({
    spans: valueSpans(count, valueOf, series),
    extent: valueExtent(count, valueOf, shown),
  }),
}

/** Each series' value at each of `count` stops, as a span from it to itself, null where it is missing. */
function valueSpans(
  count: number,
  valueOf: SeriesValueOf,
  series: readonly string[],
): SeriesSpans {
  return Object.fromEntries(
    series.map((key) => [
      key,
      Array.from({ length: count }, (_, at): Span | null => {
        const value = numberOf(valueOf(key, at))
        return value === null ? null : [value, value]
      }),
    ]),
  )
}

/** The lowest and highest values of `keys` at each of `count` stops, or null with none. */
function valueExtent(
  count: number,
  valueOf: SeriesValueOf,
  keys: readonly string[],
): Span | null {
  const values = Array.from({ length: count }, (_, at) =>
    keys.flatMap((key) => {
      const value = numberOf(valueOf(key, at))
      return value === null ? [] : [value]
    }),
  ).flat()
  return values.length === 0 ? null : [Math.min(...values), Math.max(...values)]
}

/**
 * A series' points through `categories`, as fractions of the plot from the
 * reading start and the top: the line at the far end of its span, and with
 * `withBase`, an area's baseline at the near end. Where it has no value,
 * and all along when it lies `flat`, they sit on `baseline`, the fraction of
 * the value axis marks grow from.
 */
function seriesPoints(
  categories: readonly { key: string; index: number; band: Band }[],
  spans: readonly (Span | null)[],
  scale: NumberScale,
  baseline: number,
  flat: boolean,
  withBase: boolean,
): LinePoint[] {
  const rest = 1 - baseline
  return categories.map((category) => {
    const own = spans[category.index] ?? null
    const span = flat ? null : own
    return {
      key: category.key,
      // At the band's centre, so a line runs through the middle of the bars beside it.
      x: bandCentre(category.band),
      y: span ? 1 - scale.place(span[1]) : rest,
      ...(withBase ? { base: span ? 1 - scale.place(span[0]) : rest } : {}),
      defined: own !== null,
    }
  })
}

export { lineMarks, seriesPoints, valueExtent, valueSpans }
