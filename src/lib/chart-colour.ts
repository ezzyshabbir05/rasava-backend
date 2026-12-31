export function chartColor(slot: number): string {
  return `var(--chart-${(slot % 5) + 1})`
}

/**
 * The variable a series' colour is kept in, `--color-<key>`. A key can be a
 * name from the data, so what CSS can't have in a name, such as a space, a
 * dot or a `<`, is escaped, and no two keys share a variable.
 */
export function seriesVariable(key: string): string {
  const name = key.replace(
    // Letters, digits, `-`, `_` and anything past ASCII stand as they are.
    /[\0-,./:-@[-^`{-\x7f]/g,
    (character) => `\\${character.charCodeAt(0).toString(16)} `,
  )
  return `--color-${name}`
}

/** `color`, unless it holds what no colour does and would end its rule or its `<style>`. */
export function ruleColor(color: string | undefined): string | undefined {
  return color && /[<{};]/.test(color) ? undefined : color
}
