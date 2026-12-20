/**
 * Per-session modes and tool grades (spec §4.5, §5.1). Pure.
 *
 * - plan: read only; changes are proposed with `propose_plan`. An approved
 *   plan is carried out with the confirm-risky rule.
 * - confirm-all: every write / delete / cost tool asks first.
 * - confirm-risky (default): only delete / cost tools ask.
 * - auto: nothing asks — except irreversible changes, which always ask.
 */

export const MODES = ['plan', 'confirm-all', 'confirm-risky', 'auto'] as const
export type AgentMode = (typeof MODES)[number]

export const DEFAULT_MODE: AgentMode = 'confirm-risky'

export type ToolGrade = 'read' | 'write' | 'delete' | 'cost'

export function isMode(v: unknown): v is AgentMode {
  return (MODES as ReadonlyArray<unknown>).includes(v)
}

/** Stored value → mode (unknown / empty = null). */
export function parseMode(v: unknown): AgentMode | null {
  return isMode(v) ? v : null
}

/** The mode a session runs in: its own, else the settings default, else confirm-risky. */
export function effectiveMode(
  sessionMode: string | null | undefined,
  settingsMode: string | null | undefined,
): AgentMode {
  return parseMode(sessionMode) ?? parseMode(settingsMode) ?? DEFAULT_MODE
}

/**
 * Whether a tool call needs the user's approval. `irreversible` always asks
 * (auto included); while an approved plan runs, the confirm-risky rule applies.
 */
export function needsApproval(
  mode: AgentMode,
  grade: ToolGrade,
  irreversible: boolean,
  executingPlan: boolean,
): boolean {
  if (grade === 'read') return false
  if (irreversible) return true
  const m: AgentMode = executingPlan ? 'confirm-risky' : mode
  switch (m) {
    case 'auto':
      return false
    case 'confirm-risky':
      return grade === 'delete' || grade === 'cost'
    case 'confirm-all':
    case 'plan':
      return true
  }
}

/** Which grades the model may call: plan mode without an approved plan = reads only. */
export function toolsExposed(
  mode: AgentMode,
  executingPlan: boolean,
): (grade: ToolGrade) => boolean {
  if (mode === 'plan' && !executingPlan) return (g) => g === 'read'
  return () => true
}

const ALIASES: Record<string, AgentMode> = {
  plan: 'plan',
  'confirm-all': 'confirm-all',
  all: 'confirm-all',
  'confirm-risky': 'confirm-risky',
  risky: 'confirm-risky',
  auto: 'auto',
  계획: 'plan',
  모두: 'confirm-all',
  모두확인: 'confirm-all',
  생성삭제: 'confirm-risky',
  생성삭제만: 'confirm-risky',
  자동: 'auto',
  전부자동: 'auto',
}

/** `/mode <arg>`: ids, short forms (all / risky) and Korean words. */
export function parseModeArg(arg: string): AgentMode | null {
  const k = arg
    .trim()
    .toLowerCase()
    .replace(/[\s·・.]+/g, '')
  if (!k) return null
  return ALIASES[k] ?? ALIASES[arg.trim().toLowerCase()] ?? null
}

/** Ctrl/Cmd+Shift+M cycle order. */
export function nextMode(m: AgentMode): AgentMode {
  return MODES[(MODES.indexOf(m) + 1) % MODES.length]
}

/** Divider for a mode change: only in a conversation, only when the effective mode changes. */
export function modeSwitchDivider(opts: {
  before: string | null | undefined
  after: string | null | undefined
  settingsMode: string | null | undefined
  hasConversation: boolean
}): { from: AgentMode; to: AgentMode } | null {
  if (!opts.hasConversation) return null
  const from = effectiveMode(opts.before, opts.settingsMode)
  const to = effectiveMode(opts.after, opts.settingsMode)
  return from === to ? null : { from, to }
}

/**
 * Approve time: the change no longer looks like the card the user approved
 * (it became irreversible, the target / summary or the shown diff differs).
 * Then the card is shown again instead of applying.
 */
export function previewChanged(
  shown:
    | {
        display: unknown
        ui: unknown
        irreversible: boolean
        irreversibleReason?: string
      }
    | undefined,
  fresh: {
    display: unknown
    ui: unknown
    irreversible: boolean
    irreversibleReason?: string
  },
): boolean {
  if (!shown) return true
  if (fresh.irreversible && !shown.irreversible) return true
  if ((fresh.irreversibleReason ?? '') !== (shown.irreversibleReason ?? ''))
    return true
  return (
    stableJson(fresh.display) !== stableJson(shown.display) ||
    stableJson(fresh.ui) !== stableJson(shown.ui)
  )
}

function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : x,
  )
}
