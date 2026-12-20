/**
 * Studio Agent server functions (spec `2026-12-20-studio-agent-design.md`).
 * The agent loop runs on the server (`services/agent/runner.ts`); the client
 * renders sessions from `/api/agent/stream` + these fns.
 */
import { createServerFn } from '@tanstack/react-start'
import { inArray } from 'drizzle-orm'
import { db } from '../db'
import { generatedImages } from '../db/schema'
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
import { publishGlobal } from '../services/agent/events'
import {
  cancelQueued,
  compactSession,
  editQueued,
  pubSession,
  recoverAgentSessions,
  retryTurn,
  sendMessage,
  sendQueuedNow,
  setSessionLocale,
  stopTurn,
  whenIdle,
} from '../services/agent/runner'
import { listModels, testConnection } from '../services/agent/llm-client'
import { saveAgentAttachment } from '../services/agent/attachments'
import type {
  AgentSessionRow,
  Attachment,
  ScreenContext,
} from '@/lib/agent/types'

import { imageThumbUrl } from '@/lib/agent/urls'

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
  .handler(async ({ data }): Promise<Array<AgentSessionRow>> => {
    recoverAgentSessions()
    return listSessions({ archived: !!data.archived })
  })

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
    stopTurn(data.id)
    await whenIdle(data.id)
    deleteSession(data.id)
    publishGlobal({ type: 'session', sessionId: data.id })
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
  .handler(async ({ data }) => {
    recoverAgentSessions()
    return {
      items: listItems(data.sessionId, data.after ?? 0),
      session: getSession(data.sessionId),
    }
  })

// ─── Current screen ────────────────────────────────────────────────────────

/** The app tab reports what it shows (debounced); read by get_current_screen. */
export const reportScreen = createServerFn({ method: 'POST' })
  .inputValidator((d: ScreenContext) => d)
  .handler(async ({ data }) => {
    if (data && typeof data.route === 'string') setLatestScreen(data)
    return { ok: true }
  })

// ─── Turns ─────────────────────────────────────────────────────────────────

/** Send a message (creates a session when `sessionId` is null). Queued while a turn runs. */
export const sendAgentMessage = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: {
      sessionId: number | null
      text: string
      attachments: Array<Attachment>
      locale?: string
    }) => d,
  )
  .handler(async ({ data }) => {
    recoverAgentSessions()
    let sessionId = data.sessionId
    if (sessionId == null || !getSession(sessionId)) {
      sessionId = createSession().id
      publishSessionChange(sessionId)
    }
    if (data.locale) setSessionLocale(sessionId, data.locale)
    await sendMessage(sessionId, {
      text: data.text,
      attachments: data.attachments ?? [],
    })
    return { sessionId }
  })

export const stopAgentTurn = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number }) => d)
  .handler(async ({ data }) => {
    stopTurn(data.sessionId)
    return { ok: true }
  })

export const retryAgentTurn = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: { sessionId: number; userSeq: number; locale?: string }) => d,
  )
  .handler(async ({ data }) => {
    if (data.locale) setSessionLocale(data.sessionId, data.locale)
    retryTurn(data.sessionId, data.userSeq)
    return { ok: true }
  })

/** `/compact [instruction]`; `ok: false` while a turn runs or nothing to compact. */
export const compactAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; instruction?: string }) => d)
  .handler(async ({ data }) => {
    const ok = await compactSession(
      data.sessionId,
      data.instruction?.trim() || undefined,
    )
    return { ok }
  })

export const editAgentQueued = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; id: string; text: string }) => d)
  .handler(async ({ data }) => {
    editQueued(data.sessionId, data.id, data.text)
    return { ok: true }
  })

export const cancelAgentQueued = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; id: string }) => d)
  .handler(async ({ data }) => {
    cancelQueued(data.sessionId, data.id)
    return { ok: true }
  })

export const sendAgentQueuedNow = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; id: string }) => d)
  .handler(async ({ data }) => {
    sendQueuedNow(data.sessionId, data.id)
    return { ok: true }
  })

// ─── Connection ────────────────────────────────────────────────────────────

export interface AgentConnectionOverride {
  baseUrl?: string
  /** undefined = saved key */
  apiKey?: string
  model?: string
}

function connectionConfig(o: AgentConnectionOverride | undefined) {
  const c = getAgentConfig()
  return {
    baseUrl: o?.baseUrl?.trim() || c.baseUrl,
    apiKey: o?.apiKey !== undefined ? o.apiKey.trim() : c.apiKey,
    model: o?.model?.trim() || c.model,
  }
}

/** One request with a `ping` tool → reachable / tool calls supported / error kind. */
export const testAgentConnection = createServerFn({ method: 'POST' })
  .inputValidator((d: AgentConnectionOverride | undefined) => d ?? {})
  .handler(async ({ data }) => {
    const cfg = connectionConfig(data)
    if (!cfg.baseUrl || !cfg.model) {
      return {
        ok: false,
        toolCalls: false,
        error: 'not-configured' as const,
        message: '',
      }
    }
    return testConnection(cfg)
  })

/** Model ids from `GET {baseUrl}/models` ([] when unsupported). */
export const listAgentModels = createServerFn({ method: 'POST' })
  .inputValidator((d: AgentConnectionOverride | undefined) => d ?? {})
  .handler(async ({ data }) => {
    const cfg = connectionConfig(data)
    if (!cfg.baseUrl) return []
    return listModels(cfg)
  })

// ─── Attachments ───────────────────────────────────────────────────────────

/**
 * Upload a pasted/dropped image (PNG/JPEG/WebP → PNG, long side ≤ 2048).
 * `sessionId: null` creates a session first. Use the result as
 * `{type:'upload', path, width, height}`; the file is served at
 * `/api/agent-attachments/<sessionId>/<file>.png`.
 */
export const uploadAgentAttachment = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: { sessionId: number | null; dataBase64: string; mime: string }) => d,
  )
  .handler(async ({ data }) => {
    let sessionId = data.sessionId
    if (sessionId == null || !getSession(sessionId)) {
      sessionId = createSession().id
      publishSessionChange(sessionId)
    }
    const saved = await saveAgentAttachment(
      sessionId,
      data.dataBase64,
      data.mime,
    )
    return { ...saved, sessionId }
  })

function publishSessionChange(id: number) {
  pubSession(id)
}

// ─── Image thumbnails (user-bubble attachments) ────────────────────────────

/** Thumbnail URLs of gallery images attached to messages (missing ids are left out). */
export const getAgentImageThumbs = createServerFn({ method: 'GET' })
  .inputValidator((d: { ids: Array<number> }) => d)
  .handler(async ({ data }) => {
    const ids = [...new Set(data.ids)]
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 64)
    if (ids.length === 0) return []
    return db
      .select({
        id: generatedImages.id,
        thumbnailPath: generatedImages.thumbnailPath,
        filePath: generatedImages.filePath,
      })
      .from(generatedImages)
      .where(inArray(generatedImages.id, ids))
      .all()
      .map((r) => ({
        id: r.id,
        thumb: imageThumbUrl(r.thumbnailPath, r.filePath),
      }))
  })
