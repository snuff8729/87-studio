/** Studio Agent connection/behaviour settings (`settings` table, `agent_*` keys). */
import { eq } from 'drizzle-orm'
import { db } from '../../db'
import { settings } from '../../db/schema'
import type { AgentMode } from '@/lib/agent/modes'
import { effectiveMode } from '@/lib/agent/modes'

export interface AgentConfig {
  baseUrl: string
  apiKey: string
  model: string
  contextTokens: number
  vision: boolean
  expandReasoning: boolean
  autoScreen: boolean
  extraInstructions: string
  /** Mode of sessions without their own (`agent_default_mode`, default confirm-risky) */
  defaultMode: AgentMode
}

export const AGENT_SETTING_KEYS = {
  baseUrl: 'agent_base_url',
  apiKey: 'agent_api_key',
  model: 'agent_model',
  contextTokens: 'agent_context_tokens',
  vision: 'agent_vision',
  expandReasoning: 'agent_expand_reasoning',
  autoScreen: 'agent_auto_screen',
  extraInstructions: 'agent_extra_instructions',
  defaultMode: 'agent_default_mode',
} as const

export const DEFAULT_CONTEXT_TOKENS = 128000

export function readAgentSetting(key: string): string | null {
  return (
    db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null
  )
}

export function writeAgentSetting(key: string, value: string | null): void {
  if (value === null) {
    db.delete(settings).where(eq(settings.key, key)).run()
    return
  }
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run()
}

function flag(v: string | undefined, dflt: boolean): boolean {
  if (v === undefined) return dflt
  return v === '1' || v === 'true'
}

export function getAgentConfig(): AgentConfig {
  const all = new Map(
    db
      .select()
      .from(settings)
      .all()
      .filter((r) => r.key.startsWith('agent_'))
      .map((r) => [r.key, r.value] as const),
  )
  const get = (k: string) => all.get(k)
  const ctx = Number(get(AGENT_SETTING_KEYS.contextTokens))
  return {
    baseUrl: (get(AGENT_SETTING_KEYS.baseUrl) ?? '').trim(),
    apiKey: (get(AGENT_SETTING_KEYS.apiKey) ?? '').trim(),
    model: (get(AGENT_SETTING_KEYS.model) ?? '').trim(),
    contextTokens:
      Number.isFinite(ctx) && ctx >= 1000
        ? Math.round(ctx)
        : DEFAULT_CONTEXT_TOKENS,
    vision: flag(get(AGENT_SETTING_KEYS.vision), true),
    expandReasoning: flag(get(AGENT_SETTING_KEYS.expandReasoning), false),
    autoScreen: flag(get(AGENT_SETTING_KEYS.autoScreen), true),
    extraInstructions: get(AGENT_SETTING_KEYS.extraInstructions) ?? '',
    defaultMode: effectiveMode(null, get(AGENT_SETTING_KEYS.defaultMode)),
  }
}

export function isAgentConfigured(c: AgentConfig): boolean {
  return c.baseUrl.trim() !== '' && c.model.trim() !== ''
}
