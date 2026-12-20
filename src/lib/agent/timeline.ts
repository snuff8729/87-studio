/** Timeline merging and grouping (pure). Spec §4.3. */
import type { AgentItem } from './types'

/** Verb of a tool row; phase 2 extends this with write verbs. */
export type RowVerb =
  | 'read'
  | 'query'
  | 'image'
  | 'screen'
  | 'search'
  | 'update'
  | 'create'
  | 'delete'
  | 'plan'

export type TimelineMode = 'full' | 'tools' | 'turns'

export type TimelineNode =
  | { type: 'item'; item: AgentItem }
  | { type: 'group'; items: Array<AgentItem> }
  | { type: 'turn'; user: AgentItem; items: Array<AgentItem> }

/** Upsert `incoming` into `list` by id (later copies win), sorted by seq. */
export function mergeItems(
  list: Array<AgentItem>,
  incoming: Array<AgentItem>,
): Array<AgentItem> {
  if (incoming.length === 0) return list
  const byId = new Map<number, AgentItem>()
  for (const i of list) byId.set(i.id, i)
  for (const i of incoming) byId.set(i.id, i)
  return [...byId.values()].sort((a, b) => a.seq - b.seq || a.id - b.id)
}

const isWork = (i: AgentItem) => i.kind === 'tool' || i.kind === 'reasoning'

function groupTools(items: Array<AgentItem>): Array<TimelineNode> {
  const out: Array<TimelineNode> = []
  let run: Array<AgentItem> = []
  const flush = () => {
    if (run.length >= 2) out.push({ type: 'group', items: run })
    else for (const i of run) out.push({ type: 'item', item: i })
    run = []
  }
  for (const i of items) {
    if (isWork(i)) {
      run.push(i)
    } else {
      flush()
      out.push({ type: 'item', item: i })
    }
  }
  flush()
  return out
}

/**
 * Turns mode: each user item becomes a `turn` node folding everything up to
 * the next user item, except the last assistant text (and dividers/notices,
 * which are system events) — those stay visible after the turn node.
 */
function groupTurns(items: Array<AgentItem>): Array<TimelineNode> {
  const out: Array<TimelineNode> = []
  let i = 0
  while (i < items.length && items[i].kind !== 'user') {
    out.push({ type: 'item', item: items[i] })
    i++
  }
  while (i < items.length) {
    const user = items[i]
    i++
    const rest: Array<AgentItem> = []
    while (i < items.length && items[i].kind !== 'user') {
      rest.push(items[i])
      i++
    }
    let finalIdx = -1
    for (let k = rest.length - 1; k >= 0; k--) {
      if (rest[k].kind === 'assistant') {
        finalIdx = k
        break
      }
    }
    const folded: Array<AgentItem> = []
    const visible: Array<AgentItem> = []
    rest.forEach((it, k) => {
      if (k === finalIdx || it.kind === 'divider' || it.kind === 'notice') {
        visible.push(it)
      } else {
        folded.push(it)
      }
    })
    out.push({ type: 'turn', user, items: folded })
    for (const v of visible) out.push({ type: 'item', item: v })
  }
  return out
}

export function groupTimeline(
  items: Array<AgentItem>,
  mode: TimelineMode,
): Array<TimelineNode> {
  if (mode === 'tools') return groupTools(items)
  if (mode === 'turns') return groupTurns(items)
  return items.map((item) => ({ type: 'item', item }))
}

/**
 * Per-verb counts of unique targets for a group sentence
 * ("Read 4, queried 2"). Reasoning is ignored; verbs keep first-appearance order.
 */
export function groupCounts(
  items: Array<AgentItem>,
  targetKeyOf: (i: AgentItem) => { verb: RowVerb; target: string } | null,
): Array<{ verb: RowVerb; count: number }> {
  const sets = new Map<RowVerb, Set<string>>()
  for (const i of items) {
    if (i.kind === 'reasoning') continue
    const k = targetKeyOf(i)
    if (!k) continue
    let s = sets.get(k.verb)
    if (!s) {
      s = new Set()
      sets.set(k.verb, s)
    }
    s.add(k.target)
  }
  return [...sets.entries()].map(([verb, s]) => ({ verb, count: s.size }))
}
