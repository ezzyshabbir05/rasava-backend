export const MOTION_ROLES = [
  'press',
  'enter',
  'exit',
  'layout',
  'morph',
  'draw',
  'camera',
] as const

/**
 * What a movement is for; each has one spring in every feel.
 * - `press`: a control answering a press (buttons, toggles, thumbs).
 * - `enter`: something arriving (a menu, a popover, a toast, a new row).
 * - `exit`: something leaving. Faster than its entrance, and never bounces.
 * - `layout`: a size or position change (a panel opening, a list reordering).
 * - `morph`: one shape becoming another (a highlight moving to the picked tab).
 * - `draw`: a mark appearing along its length (a tick, a bar filling). Never
 *   bounces: an overshoot would cut the start of the mark.
 * - `camera`: the whole view moving to show another part of the same picture (a
 *   globe turning), far enough that a person has to follow it: the one role
 *   slower than 500ms. Never bounces, and never a panel, a card or a page.
 *
 * Every role also has a fade easing, the same curve held at its end, for
 * colours: an overshoot would carry a colour past its end, to another colour.
 */
export type MotionRole = (typeof MOTION_ROLES)[number]

export interface MotionSpring {
  /** Seconds until it looks settled; any bounce happens after. */
  visualDuration: number
  /** 0 settles without overshoot; 0.25 overshoots a little. Below 1. */
  bounce: number
}

/**
 * The physical spring a feel's spring stands for, which CSS and ui-sdk both
 * move on: its period, in seconds, is 1.2 times the visual duration, so it
 * looks settled by then, and its damping ratio is `1 - bounce`, kept at 0.05
 * or more so it always settles.
 */
export function springOf({ visualDuration, bounce }: MotionSpring) {
  return { period: visualDuration * 1.2, dampingRatio: Math.max(1 - bounce, 0.05) }
}

/** How far from its end, and how slow, a spring may be and count as at rest. */
const REST_DELTA = 0.005
const REST_SPEED = 0.01
/**
 * The same speed over one of the spring's own periods, so a slow spring ends
 * as near as a quick one: `camera` stopped a pixel or two short, then jumped.
 */
const REST_PACE = 0.006
/** The step, in ms, at which a spring is checked for rest. */
const REST_STEP = 50
/** About how many ms apart the points of a `linear()` easing sit. */
const EASING_STEP = 30

/**
 * Where a feel's spring from 0 to 1 is, and how fast it moves per second,
 * `t` ms in, on the physical spring `springOf` gives.
 */
export function springAt(spring: MotionSpring, t: number) {
  const { period, dampingRatio: zeta } = springOf(spring)
  const omega = (2 * Math.PI) / period / 1000
  if (zeta < 1) {
    const decay = zeta * omega
    const angular = omega * Math.sqrt(1 - zeta * zeta)
    const a = decay / angular
    const envelope = Math.exp(-decay * t)
    const sin = Math.sin(angular * t)
    const cos = Math.cos(angular * t)
    return {
      value: 1 - envelope * (a * sin + cos),
      velocity:
        envelope * ((decay * a + angular) * sin + (decay - a * angular) * cos) * 1000,
    }
  }
  const envelope = Math.exp(-omega * t)
  return {
    value: 1 - envelope * (1 + omega * t),
    velocity: envelope * omega * omega * t * 1000,
  }
}

/** A spring as a CSS duration and `linear()` easing, from settle time to rest. */
export function cssTiming(spring: MotionSpring) {
  const restSpeed = Math.min(REST_SPEED, REST_PACE / springOf(spring).period)
  const at = (t: number) => {
    const { value, velocity } = springAt(spring, t)
    return Math.abs(velocity) <= restSpeed && Math.abs(1 - value) <= REST_DELTA
      ? 1
      : value
  }
  let duration = 0
  while (at(duration) !== 1) duration += REST_STEP
  const count = Math.max(Math.round(duration / EASING_STEP), 2)
  const points = Array.from(
    { length: count },
    (_, i) => Math.round(at((duration * i) / (count - 1)) * 10000) / 10000,
  )
  return { duration: `${duration}ms`, easing: `linear(${points.join(', ')})` }
}

/**
 * When one of a row of marks that draw one after another starts, and for how
 * long, as CSS: `along` is 0 for the first and 1 for the last, which starts
 * at 40% of `draw`, so every mark lands within one `draw`.
 */
export function drawStagger(along: number) {
  return {
    delay: `calc(var(--motion-draw-duration) * ${0.4 * along})`,
    span: `calc(var(--motion-draw-duration) * ${1 - 0.4 * along})`,
  }
}

export type Feel = Record<MotionRole, MotionSpring>

export const feels = {
  /** Slower and soft, for calm products and long reads. */
  calm: {
    press: { visualDuration: 0.24, bounce: 0 },
    enter: { visualDuration: 0.36, bounce: 0 },
    exit: { visualDuration: 0.24, bounce: 0 },
    layout: { visualDuration: 0.45, bounce: 0 },
    morph: { visualDuration: 0.48, bounce: 0 },
    draw: { visualDuration: 0.4, bounce: 0 },
    camera: { visualDuration: 1.2, bounce: 0 },
  },
  /** Quick with no overshoot. The default. */
  crisp: {
    press: { visualDuration: 0.18, bounce: 0 },
    enter: { visualDuration: 0.26, bounce: 0 },
    exit: { visualDuration: 0.18, bounce: 0 },
    layout: { visualDuration: 0.34, bounce: 0 },
    morph: { visualDuration: 0.38, bounce: 0 },
    draw: { visualDuration: 0.3, bounce: 0 },
    camera: { visualDuration: 0.9, bounce: 0 },
  },
  /** Quicker than Crisp, with an overshoot you can see on everything that arrives or changes shape. */
  lively: {
    press: { visualDuration: 0.16, bounce: 0.4 },
    enter: { visualDuration: 0.24, bounce: 0.3 },
    exit: { visualDuration: 0.2, bounce: 0 },
    layout: { visualDuration: 0.3, bounce: 0.25 },
    morph: { visualDuration: 0.34, bounce: 0.35 },
    draw: { visualDuration: 0.26, bounce: 0 },
    camera: { visualDuration: 0.8, bounce: 0 },
  },
} as const satisfies Record<string, Feel>

export type FeelName = keyof typeof feels

/**
 * How far a pressed control shrinks, as a scale: 0.97 is 3% smaller. A small
 * target such as an icon button presses deeper, or the press can't be seen.
 */
export const pressScales = {
  calm: 0.98,
  crisp: 0.97,
  lively: 0.96,
} as const satisfies Record<FeelName, number>

export const FEEL_NAMES = Object.keys(feels) as FeelName[]

export const DEFAULT_FEEL: FeelName = 'crisp'

/** The control points of CSS's easing keywords, as `cubic-bezier()` takes them. */
const KEYWORD_CURVES = new Map<string, readonly [number, number, number, number]>([
  ['ease', [0.25, 0.1, 0.25, 1]],
  ['ease-in', [0.42, 0, 1, 1]],
  ['ease-out', [0, 0, 0.58, 1]],
  ['ease-in-out', [0.42, 0, 0.58, 1]],
])

/** The numbers inside a CSS function's brackets, split at commas: `steps(4, jump-end)` is `['4', 'jump-end']`. */
function cssArguments(value: string): string[] {
  return value
    .slice(value.indexOf('(') + 1, value.lastIndexOf(')'))
    .split(',')
    .map((item) => item.trim())
}

/** `cubic-bezier(x1, y1, x2, y2)` as a function of time: x is solved for `t`, then y read there. */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const along = (a: number, b: number, s: number) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3
  return (t: number) => {
    let low = 0
    let high = 1
    let s = t
    for (let step = 0; step < 24; step++) {
      const x = along(x1, x2, s)
      if (Math.abs(x - t) < 1e-6) break
      if (x < t) low = s
      else high = s
      s = (low + high) / 2
    }
    return along(y1, y2, s)
  }
}

/** `steps(count, position)` as a function of time. */
function stepsCurve(count: number, position: string) {
  const jumps =
    position === 'jump-none' ? count - 1 : position === 'jump-both' ? count + 1 : count
  const first =
    position === 'jump-start' || position === 'start' || position === 'jump-both'
  return (t: number) => {
    if (t >= 1) return 1
    const step = Math.floor(t * count) + (first ? 1 : 0)
    return Math.min(1, Math.max(0, step / Math.max(1, jumps)))
  }
}

/**
 * `linear(…)` as a function of time, as CSS Easing 2 reads it: each stop is
 * an output with up to two input percentages; the first input is 0% and the
 * last 100% when left out, an input below one before it is raised to it, and
 * stops with no input share the space between those that have one.
 */
function linearCurve(value: string) {
  const stops: { output: number; input: number | null }[] = []
  for (const item of cssArguments(value)) {
    const [output, ...inputs] = item.split(/\s+/)
    const number = Number(output)
    if (!Number.isFinite(number)) continue
    if (inputs.length === 0) stops.push({ output: number, input: null })
    for (const input of inputs)
      stops.push({ output: number, input: Number.parseFloat(input) / 100 })
  }
  if (stops.length === 0) return (t: number) => t
  const first = stops[0]
  const last = stops.at(-1)
  if (first && first.input === null) first.input = 0
  if (last && last.input === null) last.input = 1
  let highest = 0
  for (const stop of stops) {
    if (stop.input === null) continue
    highest = Math.max(highest, stop.input)
    stop.input = highest
  }
  for (let index = 0; index < stops.length; index++) {
    if (stops[index]?.input !== null) continue
    const before = index - 1
    let after = index
    while (stops[after]?.input === null) after++
    const from = stops[before]?.input ?? 0
    const to = stops[after]?.input ?? 1
    for (let gap = index; gap < after; gap++) {
      const stop = stops[gap]
      if (stop) stop.input = from + ((to - from) * (gap - before)) / (after - before)
    }
  }
  const inputs = stops.map((stop) => stop.input ?? 0)
  const outputs = stops.map((stop) => stop.output)
  return (t: number) => {
    if (t <= (inputs[0] ?? 0)) return outputs[0] ?? 0
    for (let index = 1; index < inputs.length; index++) {
      const to = inputs[index] ?? 1
      if (t > to) continue
      const from = inputs[index - 1] ?? 0
      const low = outputs[index - 1] ?? 0
      const high = outputs[index] ?? 1
      return to > from ? low + ((high - low) * (t - from)) / (to - from) : high
    }
    return outputs.at(-1) ?? 1
  }
}

const easings = new Map<string, (t: number) => number>()

/**
 * Any CSS easing, such as a role's `linear(…)` from the feel, a keyword or a
 * `cubic-bezier()`, as a function from time to progress, time from 0 to 1;
 * progress may pass 1 where the easing overshoots. An easing it can't read
 * runs straight.
 */
export function easingOf(css: string): (t: number) => number {
  const value = css.trim()
  const known = easings.get(value)
  if (known) return known
  const keyword = KEYWORD_CURVES.get(value)
  const numbers = () => cssArguments(value).map(Number)
  let curve: (t: number) => number = (t) => t
  if (keyword) curve = cubicBezier(...keyword)
  else if (value.startsWith('linear(')) curve = linearCurve(value)
  else if (value.startsWith('cubic-bezier(')) {
    const [x1 = 0, y1 = 0, x2 = 1, y2 = 1] = numbers()
    curve = cubicBezier(x1, y1, x2, y2)
  } else if (value.startsWith('steps(')) {
    const [count = '1', position = 'jump-end'] = cssArguments(value)
    curve = stepsCurve(Math.max(1, Number.parseInt(count, 10) || 1), position)
  } else if (value === 'step-start') curve = stepsCurve(1, 'jump-start')
  else if (value === 'step-end') curve = stepsCurve(1, 'jump-end')
  easings.set(value, curve)
  return curve
}
