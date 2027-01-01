import type { MarkKind } from '@/lib/chart-frame'
import { valueExtent, valueSpans } from '@/lib/chart-line-marks'
import { numberExtent } from '@/lib/chart-scale'

/*
 * Points: each series' value in a row is a point, as a scatter's are. A
 * value axis that only points stand on fits them with no room to spare,
 * and a single value sits in the middle of a range around it.
 */

const pointMarks: MarkKind = {
  mark: 'point',
  stacks: false,
  runsOn: false,
  stands: 'point',
  spans: ({ count, valueOf, series, shown }) => {
    const reached = valueExtent(count, valueOf, shown)
    return {
      spans: valueSpans(count, valueOf, series),
      extent: reached && numberExtent(reached),
    }
  },
}

export { pointMarks }
