/**
 * Per-session model / effort (spec §9). Pure: request body mapping, the
 * "effort not supported" detection, model-switch divider decision and input
 * validation for `setAgentSessionOptions`.
 */
import { AgentInputError } from './validate'
import { isMode } from './modes'
import type { AgentMode } from './modes'

export const AGENT_EFFORTS = ['low', 'medium', 'high'] as const
export type AgentEffort = (typeof AGENT_EFFORTS)[number]

export function isEffort(v: unknown): v is AgentEffort {
  return (AGENT_EFFORTS as ReadonlyArray<unknown>).includes(v)
}

/** Stored value → effort (anything unknown = default / null). */
export function parseEffort(v: unknown): AgentEffort | null {
  return isEffort(v) ? v : null
}

/** Adds `reasoning_effort` for a chosen effort; default (null) omits the key. */
export function applyEffort(
  body: Record<string, unknown>,
  effort: AgentEffort | null | undefined,
): Record<string, unknown> {
  if (effort) body.reasoning_effort = effort
  else delete body.reasoning_effort
  return body
}

/**
 * A 400 whose body mentions `reasoning_effort` / `reasoning` = the server or
 * model rejects the effort parameter (retry once without it).
 */
export function isEffortUnsupported(status: number, body: string): boolean {
  return status === 400 && /reasoning(_effort)?/i.test(body)
}

/** Cache key for "effort unsupported" warnings (one per server + model). */
export function effortKey(baseUrl: string, model: string): string {
  return `${baseUrl.trim().replace(/\/+$/, '').toLowerCase()}|${model.trim()}`
}

/** The model a session sends: its own, else the settings model. */
export function effectiveModel(
  sessionModel: string | null | undefined,
  settingsModel: string,
): string {
  const own = sessionModel?.trim()
  return own ? own : settingsModel.trim()
}

/**
 * Divider for a model change: only when the session already has a
 * conversation and the effective model actually changes.
 */
export function modelSwitchDivider(opts: {
  before: string | null | undefined
  after: string | null | undefined
  settingsModel: string
  hasConversation: boolean
}): { from: string; to: string } | null {
  if (!opts.hasConversation) return null
  const from = effectiveModel(opts.before, opts.settingsModel)
  const to = effectiveModel(opts.after, opts.settingsModel)
  if (from === to) return null
  return { from, to }
}

export interface SessionOptionsInput {
  /** undefined = unchanged, null = follow settings */
  model?: string | null
  /** undefined = unchanged, null = default (omit) */
  effort?: AgentEffort | null
  /** undefined = unchanged, null = follow the settings default mode */
  mode?: AgentMode | null
}

/** Validates `{model?, effort?, mode?}` (model ≤ 500 chars; '' = null). */
export function sessionOptions(
  o: Record<string, unknown>,
): SessionOptionsInput {
  const out: SessionOptionsInput = {}
  if (o.model !== undefined) {
    if (o.model === null) out.model = null
    else if (typeof o.model === 'string' && o.model.length <= 500) {
      out.model = o.model.trim() || null
    } else throw new AgentInputError('Invalid model')
  }
  if (o.effort !== undefined) {
    if (o.effort === null) out.effort = null
    else if (isEffort(o.effort)) out.effort = o.effort
    else throw new AgentInputError('Invalid effort')
  }
  if (o.mode !== undefined) {
    if (o.mode === null) out.mode = null
    else if (isMode(o.mode)) out.mode = o.mode
    else throw new AgentInputError('Invalid mode')
  }
  return out
}
