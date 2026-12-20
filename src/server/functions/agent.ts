/**
 * Studio Agent server functions (spec `2026-12-20-studio-agent-design.md`).
 * The agent loop runs on the server (`services/agent/runner.ts`); the client
 * renders sessions from `/api/agent/stream` + these fns.
 */
import { createServerFn } from '@tanstack/react-start'
import { createLogger } from '../services/logger'
import {
  AGENT_SETTING_KEYS,
  getAgentConfig,
  writeAgentSetting,
} from '../services/agent/config'
import {
  createSession,
  deleteSession,
  getSession,
  listItems,
  listSessions,
  nowText,
  updateSession,
} from '../services/agent/store'
import { setLatestScreen } from '../services/agent/screen-state'
import type { AgentSessionRow, ScreenContext } from '@/lib/agent/types'

const log = createLogger('fn.agent')

// ─── Settings ──────────────────────────────────────────────────────────────

export interface AgentSettingsView {
  baseUrl: string
  model: string
  hasKey: boolean
  /** Last 4 chars of the key ('' when none) */
  keyPreview: string
  contextTokens: number
  vision: boolean
  expandReasoning: boolean
  autoScreen: boolean
  extraInstructions: string
}

export const getAgentSettings = createServerFn({ method: 'GET' }).handler(
  async (): Promise<AgentSettingsView> => {
    const c = getAgentConfig()
    return {
      baseUrl: c.baseUrl,
      model: c.model,
      hasKey: c.apiKey !== '',
      keyPreview: c.apiKey ? c.apiKey.slice(-4) : '',
      contextTokens: c.contextTokens,
      vision: c.vision,
      expandReasoning: c.expandReasoning,
      autoScreen: c.autoScreen,
      extraInstructions: c.extraInstructions,
    }
  },
)

export interface AgentSettingsInput {
  baseUrl?: string
  /** '' clears the key, undefined keeps it */
  apiKey?: string
  model?: string
  contextTokens?: number
  vision?: boolean
  expandReasoning?: boolean
  autoScreen?: boolean
  extraInstructions?: string
}

export const saveAgentSettings = createServerFn({ method: 'POST' })
  .inputValidator((d: AgentSettingsInput) => d)
  .handler(async ({ data }) => {
    const K = AGENT_SETTING_KEYS
    const str = (key: string, v: string | undefined) => {
      if (v === undefined) return
      const t = v.trim()
      writeAgentSetting(key, t === '' ? null : t)
    }
    const bool = (key: string, v: boolean | undefined) => {
      if (v !== undefined) writeAgentSetting(key, v ? '1' : '0')
    }
    str(K.baseUrl, data.baseUrl)
    str(K.apiKey, data.apiKey)
    str(K.model, data.model)
    if (data.contextTokens !== undefined) {
      const n = Math.round(Number(data.contextTokens))
      writeAgentSetting(
        K.contextTokens,
        Number.isFinite(n) && n >= 1000 ? String(n) : null,
      )
    }
    bool(K.vision, data.vision)
    bool(K.expandReasoning, data.expandReasoning)
    bool(K.autoScreen, data.autoScreen)
    if (data.extraInstructions !== undefined) {
      writeAgentSetting(K.extraInstructions, data.extraInstructions)
    }
    log.info('saveAgentSettings', 'Agent settings saved', {
      keys: Object.keys(data).map((k) => (k === 'apiKey' ? 'apiKey(***)' : k)),
    })
    return { success: true }
  })

// ─── Sessions ──────────────────────────────────────────────────────────────

export const listAgentSessions = createServerFn({ method: 'GET' })
  .inputValidator((d: { archived?: boolean } | undefined) => d ?? {})
  .handler(async ({ data }): Promise<Array<AgentSessionRow>> =>
    listSessions({ archived: !!data.archived }),
  )

export const createAgentSession = createServerFn({ method: 'POST' }).handler(
  async (): Promise<AgentSessionRow> => {
    const s = createSession()
    publishSessionChange(s.id)
    return s
  },
)

export const renameAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number; title: string }) => d)
  .handler(async ({ data }) => {
    const s = updateSession(data.id, { title: data.title.trim().slice(0, 120) })
    publishSessionChange(data.id)
    return s
  })

export const archiveAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number; archived: boolean }) => d)
  .handler(async ({ data }) => {
    const s = updateSession(data.id, {
      archivedAt: data.archived ? nowText() : null,
    })
    publishSessionChange(data.id)
    return s
  })

export const deleteAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number }) => d)
  .handler(async ({ data }) => {
    deleteSession(data.id)
    publishSessionChange(data.id)
    return { success: true }
  })

export const markAgentSessionSeen = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number }) => d)
  .handler(async ({ data }) => {
    const s = updateSession(data.id, { lastSeenAt: nowText() })
    publishSessionChange(data.id)
    return s
  })

export const listAgentItems = createServerFn({ method: 'GET' })
  .inputValidator((d: { sessionId: number; after?: number }) => d)
  .handler(async ({ data }) => ({
    items: listItems(data.sessionId, data.after ?? 0),
    session: getSession(data.sessionId),
  }))

// ─── Current screen ────────────────────────────────────────────────────────

/** The app tab reports what it shows (debounced); read by get_current_screen. */
export const reportScreen = createServerFn({ method: 'POST' })
  .inputValidator((d: ScreenContext) => d)
  .handler(async ({ data }) => {
    if (data && typeof data.route === 'string') setLatestScreen(data)
    return { ok: true }
  })

function publishSessionChange(_id: number) {
  // wired to the event bus in the runner task
}
