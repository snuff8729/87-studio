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
  getSession,
  listItems,
  listSessions,
  nowText,
  updateSession,
} from '../services/agent/store'
import { setLatestScreen } from '../services/agent/screen-state'
import { enrichScreen } from '../services/agent/screen-names'
import {
  claimClientAction as claimClientActionServer,
  completeClientAction as completeClientActionReply,
  noteTabActive,
} from '../services/agent/client-channel'
import { publishGlobal } from '../services/agent/events'
import {
  approveToolCall,
  cancelQueued,
  compactSession,
  deleteAgentSessionNow,
  editQueued,
  pubSession,
  recoverAgentSessions,
  rejectToolCall,
  retryTurn,
  sendMessage,
  sendQueuedNow,
  setSessionLocale,
  setSessionOptions,
  stopTurn,
} from '../services/agent/runner'
import { listModels, testConnection } from '../services/agent/llm-client'
import { listChanges } from '../services/agent/changes'
import { undoChange, undoSession } from '../services/agent/undo/engine'
import { saveAgentAttachment } from '../services/agent/attachments'
import type {
  AgentChange,
  AgentSessionRow,
  Attachment,
  JsonValue,
  ScreenContext,
  UndoOutcome,
} from '@/lib/agent/types'

import type { AgentEffort } from '@/lib/agent/options'
import type { AgentMode } from '@/lib/agent/modes'
import { isMode } from '@/lib/agent/modes'
import { imageThumbUrl } from '@/lib/agent/urls'
import { sessionOptions } from '@/lib/agent/options'
import {
  AgentInputError,
  bool,
  nonNegInt,
  obj,
  optBool,
  optPosInt,
  optStr,
  posInt,
  queuedId,
  str,
  attachments as vAttachments,
  screen as vScreen,
} from '@/lib/agent/validate'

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
  defaultMode: AgentMode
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
      defaultMode: c.defaultMode,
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
  defaultMode?: AgentMode
}

export const saveAgentSettings = createServerFn({ method: 'POST' })
  .inputValidator((d: AgentSettingsInput): AgentSettingsInput => {
    const o = obj(d)
    const ctx = o.contextTokens
    if (ctx !== undefined && typeof ctx !== 'number') {
      throw new AgentInputError('Invalid contextTokens')
    }
    if (o.defaultMode !== undefined && !isMode(o.defaultMode)) {
      throw new AgentInputError('Invalid defaultMode')
    }
    return {
      baseUrl: optStr(o.baseUrl, 'baseUrl', 2000),
      apiKey: optStr(o.apiKey, 'apiKey', 4000),
      model: optStr(o.model, 'model', 500),
      contextTokens: ctx,
      vision: optBool(o.vision, 'vision'),
      expandReasoning: optBool(o.expandReasoning, 'expandReasoning'),
      autoScreen: optBool(o.autoScreen, 'autoScreen'),
      extraInstructions: optStr(
        o.extraInstructions,
        'extraInstructions',
        20_000,
      ),
      defaultMode: o.defaultMode,
    }
  })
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
    if (data.defaultMode !== undefined) {
      writeAgentSetting(K.defaultMode, data.defaultMode)
    }
    log.info('saveAgentSettings', 'Agent settings saved', {
      keys: Object.keys(data).map((k) => (k === 'apiKey' ? 'apiKey(***)' : k)),
    })
    return { success: true }
  })

// ─── Sessions ──────────────────────────────────────────────────────────────

export const listAgentSessions = createServerFn({ method: 'GET' })
  .inputValidator((d: { archived?: boolean } | undefined) => ({
    archived: d == null ? false : !!optBool(obj(d).archived, 'archived'),
  }))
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
  .inputValidator((d: { id: number; title: string }) => {
    const o = obj(d)
    return { id: posInt(o.id), title: str(o.title, 'title', 1000) }
  })
  .handler(async ({ data }) => {
    const s = updateSession(data.id, { title: data.title.trim().slice(0, 120) })
    publishSessionChange(data.id)
    return s
  })

export const archiveAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number; archived: boolean }) => {
    const o = obj(d)
    return { id: posInt(o.id), archived: bool(o.archived, 'archived') }
  })
  .handler(async ({ data }) => {
    const s = updateSession(data.id, {
      archivedAt: data.archived ? nowText() : null,
    })
    publishSessionChange(data.id)
    return s
  })

export const deleteAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number }) => ({ id: posInt(obj(d).id) }))
  .handler(async ({ data }) => {
    await deleteAgentSessionNow(data.id)
    publishGlobal({ type: 'session', sessionId: data.id })
    return { success: true }
  })

/**
 * Per-session model / effort / mode (spec §9, §4.5). `model: null` = the
 * settings model, `effort: null` = default (not sent), `mode: null` = the
 * settings default mode. Omitted keys stay unchanged. A mode change in a
 * conversation adds a `mode-switch` divider.
 */
export const setAgentSessionOptions = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: {
      sessionId: number
      model?: string | null
      effort?: AgentEffort | null
      mode?: AgentMode | null
    }) => {
      const o = obj(d)
      return {
        sessionId: posInt(o.sessionId, 'session id'),
        ...sessionOptions(o),
      }
    },
  )
  .handler(async ({ data }) => {
    const { sessionId, ...opts } = data
    const s = setSessionOptions(sessionId, opts)
    if (!s) throw new AgentInputError('Session not found')
    return s
  })

export const markAgentSessionSeen = createServerFn({ method: 'POST' })
  .inputValidator((d: { id: number }) => ({ id: posInt(obj(d).id) }))
  .handler(async ({ data }) => {
    const s = updateSession(data.id, { lastSeenAt: nowText() })
    publishSessionChange(data.id)
    return s
  })

export const listAgentItems = createServerFn({ method: 'GET' })
  .inputValidator((d: { sessionId: number; after?: number }) => {
    const o = obj(d)
    return {
      sessionId: posInt(o.sessionId, 'session id'),
      after: o.after == null ? 0 : nonNegInt(o.after, 'after'),
    }
  })
  .handler(async ({ data }) => {
    recoverAgentSessions()
    return {
      items: listItems(data.sessionId, data.after),
      session: getSession(data.sessionId),
    }
  })

// ─── Current screen ────────────────────────────────────────────────────────

/** The app tab reports what it shows (debounced); read by get_current_screen. */
export const reportScreen = createServerFn({ method: 'POST' })
  .inputValidator((d: ScreenContext & { tabId?: string }) => {
    const { tabId, ...rest } = obj(d) as unknown as ScreenContext & {
      tabId?: unknown
    }
    return {
      screen: vScreen(rest),
      tabId: optStr(tabId, 'tab id', 80) ?? null,
    }
  })
  .handler(async ({ data }) => {
    setLatestScreen(enrichScreen(data.screen))
    if (data.tabId) noteTabActive(data.tabId)
    return { ok: true }
  })

const TAB_ID_RE = /^[\w-]{8,80}$/

function tabIdOf(v: unknown): string {
  if (typeof v !== 'string' || !TAB_ID_RE.test(v))
    throw new AgentInputError('Bad tab id')
  return v
}

/** A tab is about to apply a client action: false = not (or no longer) its to apply. */
export const claimClientAction = createServerFn({ method: 'POST' })
  .inputValidator((d: { actionId: string; tabId: string }) => {
    const o = obj(d)
    const actionId = optStr(o.actionId, 'action id', 80)
    if (!actionId) throw new AgentInputError('Missing action id')
    return { actionId, tabId: tabIdOf(o.tabId) }
  })
  .handler(async ({ data }) => ({
    ok: claimClientActionServer(data.actionId, data.tabId),
  }))

/** A tab's answer to a client action (Quick Generate / reserve values). */
export const completeClientAction = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: {
      actionId: string
      tabId: string
      ok: boolean
      before?: JsonValue
      after?: JsonValue
      error?: string
    }) => {
      const o = obj(d)
      const actionId = optStr(o.actionId, 'action id', 80)
      if (!actionId) throw new AgentInputError('Missing action id')
      return {
        actionId,
        tabId: tabIdOf(o.tabId),
        ok: o.ok === true,
        before: (o.before ?? null) as JsonValue,
        after: (o.after ?? null) as JsonValue,
        error: optStr(o.error, 'error', 2000) ?? undefined,
      }
    },
  )
  .handler(async ({ data }) => ({ ok: completeClientActionReply(data) }))

// ─── Turns ─────────────────────────────────────────────────────────────────

/** Send a message (creates a session when `sessionId` is null). Queued while a turn runs. */
export const sendAgentMessage = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: {
      sessionId: number | null
      text: string
      attachments: Array<Attachment>
      locale?: string
      /** Model / effort / mode picked before the session existed (applied to a new or still empty session) */
      model?: string | null
      effort?: AgentEffort | null
      mode?: AgentMode | null
    }) => {
      const o = obj(d)
      return {
        sessionId: optPosInt(o.sessionId, 'session id'),
        text: str(o.text, 'text'),
        attachments: vAttachments(o.attachments),
        locale: optStr(o.locale, 'locale', 20),
        options: sessionOptions(o),
      }
    },
  )
  .handler(async ({ data }) => {
    recoverAgentSessions()
    let sessionId = data.sessionId
    if (sessionId == null || !getSession(sessionId)) {
      sessionId = createSession().id
      publishSessionChange(sessionId)
    }
    if (data.locale) setSessionLocale(sessionId, data.locale)
    if (
      Object.keys(data.options).length > 0 &&
      !listItems(sessionId).some((i) => i.kind === 'user')
    ) {
      setSessionOptions(sessionId, data.options)
    }
    await sendMessage(sessionId, {
      text: data.text,
      attachments: data.attachments.map((a) =>
        a.type === 'screen' ? { ...a, screen: enrichScreen(a.screen) } : a,
      ),
    })
    return { sessionId }
  })

// ─── Approvals (phase 2) ───────────────────────────────────────────────────

/**
 * Approve an `awaiting` write call or plan card. Idempotent: `ok: false`
 * when the item is no longer awaiting (already decided) or a turn runs.
 */
export const approveAgentTool = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; itemId: number }) => {
    const o = obj(d)
    return {
      sessionId: posInt(o.sessionId, 'session id'),
      itemId: posInt(o.itemId, 'item id'),
    }
  })
  .handler(async ({ data }) => {
    recoverAgentSessions()
    return { ok: approveToolCall(data.sessionId, data.itemId) }
  })

/** Reject an `awaiting` call / plan (optional reason for the model). Idempotent. */
export const rejectAgentTool = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: { sessionId: number; itemId: number; reason?: string }) => {
      const o = obj(d)
      return {
        sessionId: posInt(o.sessionId, 'session id'),
        itemId: posInt(o.itemId, 'item id'),
        reason: optStr(o.reason, 'reason', 4000),
      }
    },
  )
  .handler(async ({ data }) => {
    recoverAgentSessions()
    return {
      ok: rejectToolCall(data.sessionId, data.itemId, data.reason),
    }
  })

// ─── Changes / undo (phase 2) ──────────────────────────────────────────────

/** Change records of a session (undo buttons, `undone` state). */
export const listAgentChanges = createServerFn({ method: 'GET' })
  .inputValidator((d: { sessionId: number }) => ({
    sessionId: posInt(obj(d).sessionId, 'session id'),
  }))
  .handler(
    async ({ data }): Promise<Array<AgentChange>> =>
      listChanges(data.sessionId),
  )

/** Undo one change (skipped when the value changed since or the target is in use). */
export const undoAgentChange = createServerFn({ method: 'POST' })
  .inputValidator((d: { changeId: number }) => ({
    changeId: posInt(obj(d).changeId, 'change id'),
  }))
  .handler(async ({ data }): Promise<UndoOutcome> => undoChange(data.changeId))

/** Undo every change of a session, newest first. */
export const undoAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number }) => ({
    sessionId: posInt(obj(d).sessionId, 'session id'),
  }))
  .handler(
    async ({ data }): Promise<Array<UndoOutcome>> =>
      undoSession(data.sessionId),
  )

export const stopAgentTurn = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number }) => ({
    sessionId: posInt(obj(d).sessionId, 'session id'),
  }))
  .handler(async ({ data }) => {
    stopTurn(data.sessionId)
    return { ok: true }
  })

export const retryAgentTurn = createServerFn({ method: 'POST' })
  .inputValidator(
    (d: { sessionId: number; userSeq: number; locale?: string }) => {
      const o = obj(d)
      return {
        sessionId: posInt(o.sessionId, 'session id'),
        userSeq: posInt(o.userSeq, 'userSeq'),
        locale: optStr(o.locale, 'locale', 20),
      }
    },
  )
  .handler(async ({ data }) => {
    if (data.locale) setSessionLocale(data.sessionId, data.locale)
    // false: busy, or a newer message exists (stale Retry)
    return { ok: retryTurn(data.sessionId, data.userSeq) }
  })

/** `/compact [instruction]`; `ok: false` while a turn runs or nothing to compact. */
export const compactAgentSession = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; instruction?: string }) => {
    const o = obj(d)
    return {
      sessionId: posInt(o.sessionId, 'session id'),
      instruction: optStr(o.instruction, 'instruction', 4000),
    }
  })
  .handler(async ({ data }) => {
    const ok = await compactSession(
      data.sessionId,
      data.instruction?.trim() || undefined,
    )
    return { ok }
  })

export const editAgentQueued = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; id: string; text: string }) => {
    const o = obj(d)
    return {
      sessionId: posInt(o.sessionId, 'session id'),
      id: queuedId(o.id),
      text: str(o.text, 'text'),
    }
  })
  .handler(async ({ data }) => {
    editQueued(data.sessionId, data.id, data.text)
    return { ok: true }
  })

export const cancelAgentQueued = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; id: string }) => {
    const o = obj(d)
    return { sessionId: posInt(o.sessionId, 'session id'), id: queuedId(o.id) }
  })
  .handler(async ({ data }) => {
    cancelQueued(data.sessionId, data.id)
    return { ok: true }
  })

export const sendAgentQueuedNow = createServerFn({ method: 'POST' })
  .inputValidator((d: { sessionId: number; id: string }) => {
    const o = obj(d)
    return { sessionId: posInt(o.sessionId, 'session id'), id: queuedId(o.id) }
  })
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

const sameBase = (a: string, b: string) =>
  a.trim().replace(/\/+$/, '').toLowerCase() ===
  b.trim().replace(/\/+$/, '').toLowerCase()

/**
 * Override → effective connection. The saved key is only used for the saved
 * base URL: testing another server without typing a key sends no key, so it
 * never leaks to a different provider.
 */
function connectionConfig(o: AgentConnectionOverride) {
  const c = getAgentConfig()
  const baseUrl = o.baseUrl?.trim() || c.baseUrl
  const typed = o.apiKey?.trim()
  return {
    baseUrl,
    apiKey: typed ? typed : sameBase(baseUrl, c.baseUrl) ? c.apiKey : '',
    model: o.model?.trim() || c.model,
  }
}

function connectionInput(d: unknown): AgentConnectionOverride {
  if (d == null) return {}
  const o = obj(d)
  return {
    baseUrl: optStr(o.baseUrl, 'baseUrl', 2000),
    apiKey: optStr(o.apiKey, 'apiKey', 4000),
    model: optStr(o.model, 'model', 500),
  }
}

/** One request with a `ping` tool → reachable / tool calls supported / error kind. */
export const testAgentConnection = createServerFn({ method: 'POST' })
  .inputValidator((d: AgentConnectionOverride | undefined) =>
    connectionInput(d),
  )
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
  .inputValidator((d: AgentConnectionOverride | undefined) =>
    connectionInput(d),
  )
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
    (d: { sessionId: number | null; dataBase64: string; mime: string }) => {
      const o = obj(d)
      return {
        sessionId: optPosInt(o.sessionId, 'session id'),
        dataBase64: str(o.dataBase64, 'image data', 40 * 1024 * 1024),
        mime: str(o.mime, 'mime', 100),
      }
    },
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
  .inputValidator((d: { ids: Array<number> }) => {
    const ids = obj(d).ids
    if (!Array.isArray(ids)) throw new AgentInputError('Invalid ids')
    return { ids: ids.slice(0, 200) as Array<unknown> }
  })
  .handler(async ({ data }) => {
    const ids = [...new Set(data.ids)]
      .filter((n): n is number => Number.isSafeInteger(n) && (n as number) > 0)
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
