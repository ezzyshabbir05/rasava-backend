import { matchRanges } from '@ui-sdk/core/text-match'

/** How well a text matches what was typed, best last. */
export const MATCH = { none: 0, inside: 1, word: 2, start: 3, whole: 4 } as const

/**
 * How well `text` matches `query`, ignoring case and accents as ui-sdk's
 * lists do: all of it, its start, the start of a word in it, or only letters
 * inside one. A list lights its best match by it, so Enter after "project"
 * runs Projects, not the Move to project above it.
 */
export function matchScore(text: string, query: string): number {
  const label = text.trim()
  const typed = query.trim()
  let best: number = MATCH.none
  let from = 0
  for (;;) {
    const [range] = matchRanges(label.slice(from), typed, 'contains')
    if (!range) return best
    const start = from + range.start
    const end = from + range.end
    if (start === 0) return end === label.length ? MATCH.whole : MATCH.start
    if (!/[\p{L}\p{N}]/u.test(label.charAt(start - 1))) return MATCH.word
    best = MATCH.inside
    from = start + 1
  }
}
