import { definePrimitive } from '@ui-sdk/core'

/*
 * A KPI as an agent reads it: the card, which `snapshot()` names by the
 * KPI's label, with its value and its change in the words a screen reader
 * hears, "98.1K" and "Up 12%". It has nothing to change, so no actions. A
 * KPI with no label is left out, since nothing would name it: a Metric
 * tile's radio says its label, value and change itself.
 */

type KpiAgentOptions = {
  /** The value as it is written, "No data" with none, or null while it loads. */
  value?: string | null
  /** The change in words, "Up 12%", or null with no change shown. */
  change?: string | null
  loading?: boolean
  /** Whether a label names the KPI. */
  labelled?: boolean
}

/** What a KPI tells an agent: whether it is loading, its value and its change, the last two only once they show. */
function kpiAgentState(options: KpiAgentOptions): {
  status: 'loading' | 'ready'
  value: string | null
  change: string | null
  labelled: boolean
} {
  const loading = options.loading ?? false
  return {
    status: loading ? 'loading' : 'ready',
    value: loading ? null : (options.value ?? null),
    change: loading ? null : (options.change ?? null),
    labelled: options.labelled ?? false,
  }
}

const kpi = definePrimitive({
  name: 'kpi',
  options: { value: 'string', change: 'string', loading: 'boolean', labelled: 'boolean' },
  controlled: ['status', 'value', 'change'],
  state: (options: KpiAgentOptions) => kpiAgentState(options),
  sync: (options) => kpiAgentState(options),
  api: () => ({}),
  slots: (slot) => ({ root: slot({}) }),
  agent: { actions: [], shown: (state) => state.labelled },
})

export { kpi }
