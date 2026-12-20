/**
 * Studio Agent runner: one in-memory turn loop per session (spec §6.1).
 * Every timeline entry is an `agent_items` row, published to the session's
 * stream as it changes. Turns survive closing the window; a server restart
 * marks running sessions `interrupted` (`recoverAgentSessions`).
 *
 * Phase 2: a write call that needs the user's approval (or a `propose_plan`
 * card) gets status `awaiting`, the later calls of its step `waiting`, and
 * the turn SUSPENDS (session `needs-input`, no in-memory state). Approve /
 * reject / a new message / Stop resume or end it from the DB, so a restart
 * in between is safe.
 */
import { randomUUID } from 'node:crypto'
import { createLogger } from '../logger'
import { getAgentConfig, isAgentConfigured } from './config'
import { publish, publishGlobal } from './events'
import {
  completeChat as realCompleteChat,
  streamChat as realStreamChat,
} from './llm-client'
import { lastLocale, noteLocale } from './locale'
import { getLatestScreen } from './screen-state'
import {
  appendItem,
  deleteSession as deleteSessionRow,
  getItem,
  getSession,
  listItems,
  listItemsByStatus,
  listRunningItems,
  listSessions,
  updateItem,
  updateSession,
} from './store'
import { buildSystemPrompt } from './system-prompt'
import { loadImageDataUrl } from './tools/images'
import {
  ToolError,
  findTool,
  getTools,
  isWriteTool,
  toOpenAiTools,
  toolsForMode,
  truncateForLlm,
} from './tools/registry'
import {
  PROPOSE_PLAN,
  parsePlanArgs,
  planApprovedText,
  planKinds,
} from './tools/plan-tool'
import { recordChanges } from './changes'
import { broadcastChanged } from './client-channel'
import type { ChangeRecordInput, WriteTool } from './tools/write-types'
import type { AgentMode } from '@/lib/agent/modes'
import type {
  AgentItem,
  AgentItemPayload,
  AgentSessionRow,
  Attachment,
  ChangedTarget,
  JsonValue,
  NoticePayload,
  PlanKind,
  PlanStatus,
  QueuedMessage,
  ScreenContext,
  ToolPayload,
} from '@/lib/agent/types'
import type { AgentConfig } from './config'
import type { LlmEvent } from './llm-client'
import type { ChatMessage } from '@/lib/agent/openai-types'
import type { AgentEffort, SessionOptionsInput } from '@/lib/agent/options'
import {
  effectiveMode,
  modeSwitchDivider,
  needsApproval,
  previewChanged,
  toolsExposed,
} from '@/lib/agent/modes'
import {
  MAX_HISTORY_IMAGES,
  buildLlmMessages,
  collectImageRefs,
  imageKey,
} from '@/lib/agent/history'
import {
  IMAGE_TOKENS,
  estimateTokens,
  shouldAutoCompact,
} from '@/lib/agent/context'
import { LlmError } from '@/lib/agent/sse'
import { hasLaterUser } from '@/lib/agent/retry'
import {
  effectiveModel,
  effortKey,
  modelSwitchDivider,
} from '@/lib/agent/options'

const log = createLogger('agent.runner')

export const MAX_TOOL_ROUNDS = 40
const FLUSH_MS = 250
const KEEP_USER_TURNS = 2
/** Cap for older tool results after a failed compaction (context fallback) */
const TRIMMED_TOOL_RESULT = 2000

// ─── injectable LLM (tests) ────────────────────────────────────────────────

export interface LlmImpl {
  streamChat: (opts: {
    config: Pick<AgentConfig, 'baseUrl' | 'apiKey' | 'model'>
    messages: Array<ChatMessage>
    tools: ReturnType<typeof toOpenAiTools>
    effort?: AgentEffort | null
    signal?: AbortSignal
  }) => AsyncGenerator<LlmEvent>
  completeChat: (opts: {
    config: Pick<AgentConfig, 'baseUrl' | 'apiKey' | 'model'>
    messages: Array<ChatMessage>
    maxTokens?: number
    signal?: AbortSignal
  }) => Promise<string>
}

const realLlm: LlmImpl = {
  streamChat: realStreamChat,
  completeChat: realCompleteChat,
}

// ─── in-memory state (globalThis: survives Vite dev re-imports) ────────────

interface RunState {
  abort: AbortController
  /** Resolves when the turn (and the queue chain it starts) has settled */
  done: Promise<void>
  /** Message to send right after this turn instead of the queue head */
  next?: QueuedMessage
}

interface RunnerGlobals {
  runs: Map<number, RunState>
  locales: Map<number, string>
  /** Sessions whose older tool results are trimmed (failed compaction) */
  trimmed: Set<number>
  /** Sessions being deleted: nothing new may start (no queued follow-ups) */
  deleting: Set<number>
  /** `effortKey(baseUrl, model)` that rejected reasoning_effort (warned once, not sent again) */
  effortUnsupported: Set<string>
  recovered: boolean
  llm: LlmImpl
}

const g = globalThis as { __studioAgentRunner?: RunnerGlobals }
const state: RunnerGlobals = (g.__studioAgentRunner ??= {
  runs: new Map(),
  locales: new Map(),
  trimmed: new Set(),
  deleting: new Set(),
  effortUnsupported: new Set(),
  recovered: false,
  llm: realLlm,
})

/** Settings + the session's own model (spec §9). */
function sessionConfig(sessionId: number): AgentConfig {
  const cfg = getAgentConfig()
  const s = getSession(sessionId)
  return { ...cfg, model: effectiveModel(s?.model, cfg.model) }
}

/**
 * Change a session's model / effort. A model change in a conversation adds a
 * `model-switch` divider; both apply from the next LLM request.
 */
export function setSessionOptions(
  sessionId: number,
  opts: SessionOptionsInput,
): AgentSessionRow | null {
  const before = getSession(sessionId)
  if (!before) return null
  const patch: SessionOptionsInput = {}
  if (opts.model !== undefined) patch.model = opts.model
  if (opts.effort !== undefined) patch.effort = opts.effort
  if (opts.mode !== undefined) patch.mode = opts.mode
  if (Object.keys(patch).length === 0) return before
  const hasConversation = listItems(sessionId).some((i) => i.kind === 'user')
  if (opts.model !== undefined) {
    const sw = modelSwitchDivider({
      before: before.model,
      after: opts.model,
      settingsModel: getAgentConfig().model,
      hasConversation,
    })
    if (sw) add(sessionId, 'divider', { kind: 'model-switch', ...sw })
  }
  if (opts.mode !== undefined) {
    const sw = modeSwitchDivider({
      before: before.mode,
      after: opts.mode,
      settingsMode: getAgentConfig().defaultMode,
      hasConversation,
    })
    if (sw) add(sessionId, 'divider', { kind: 'mode-switch', ...sw })
  }
  updateSession(sessionId, patch)
  return pubSession(sessionId)
}

export function __setLlmForTests(fake: LlmImpl | null): void {
  state.llm = fake ?? realLlm
}

/** Tests: let `recoverAgentSessions` run again (simulated restart). */
export function __resetRecoveryForTests(): void {
  state.recovered = false
}

export function isRunning(sessionId: number): boolean {
  return state.runs.has(sessionId)
}

/** Resolves once the session has no running turn (tests, deletes). */
export async function whenIdle(sessionId: number): Promise<void> {
  for (;;) {
    const run = state.runs.get(sessionId)
    if (!run) return
    await run.done
  }
}

// ─── publishing helpers ────────────────────────────────────────────────────

function pubItem(item: AgentItem): AgentItem {
  publish(item.sessionId, { type: 'item', item })
  return item
}

export function pubSession(sessionId: number): AgentSessionRow | null {
  const session = getSession(sessionId)
  if (session) publish(sessionId, { type: 'session', session })
  publishGlobal({ type: 'session', sessionId })
  return session
}

function add(
  sessionId: number,
  kind: AgentItem['kind'],
  payload: AgentItemPayload,
  status: AgentItem['status'] = 'done',
): AgentItem {
  return pubItem(appendItem(sessionId, kind, payload, status))
}

function patch(
  id: number,
  p: { payload?: AgentItemPayload; status?: AgentItem['status'] },
): AgentItem {
  return pubItem(updateItem(id, p))
}

function setSession(
  sessionId: number,
  p: Parameters<typeof updateSession>[1],
): void {
  updateSession(sessionId, p)
  pubSession(sessionId)
}

function notice(sessionId: number, n: NoticePayload): AgentItem {
  return add(sessionId, 'notice', n)
}

class NotConfiguredError extends Error {
  constructor() {
    super('The agent LLM connection is not configured')
    this.name = 'NotConfiguredError'
  }
}

function isAbortError(e: unknown): boolean {
  return (
    e instanceof Error && (e.name === 'AbortError' || e.message === 'aborted')
  )
}

// ─── public API ────────────────────────────────────────────────────────────

export interface OutgoingMessage {
  text: string
  attachments: Array<Attachment>
}

export function setSessionLocale(sessionId: number, locale: string): void {
  if (!locale) return
  state.locales.set(sessionId, locale)
  noteLocale(locale)
}

/** Send a user message; queued when a turn is running. */
export async function sendMessage(
  sessionId: number,
  msg: OutgoingMessage,
): Promise<void> {
  const session = getSession(sessionId)
  if (!session || state.deleting.has(sessionId)) {
    throw new Error(`agent session ${sessionId} not found`)
  }
  const clean: OutgoingMessage = {
    text: String(msg.text ?? ''),
    attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
  }
  if (isRunning(sessionId)) {
    const queued: Array<QueuedMessage> = [
      ...session.queued,
      { id: randomUUID(), ...clean },
    ]
    setSession(sessionId, { queued })
    return
  }
  // Messages queued earlier (e.g. during the run that then suspended on a
  // card) go first: the oldest one answers the card, this one waits its turn
  if (session.queued.length > 0) {
    const [head, ...rest] = session.queued
    setSession(sessionId, {
      queued: [...rest, { id: randomUUID(), ...clean }],
    })
    startTurn(sessionId, { text: head.text, attachments: head.attachments })
    return
  }
  startTurn(sessionId, clean)
}

/**
 * A new user message. While the turn is suspended on a card, the message
 * rejects the pending call(s) with its text as the reason and the turn goes
 * on (no second turn); it also shows as a normal user bubble.
 */
function startTurn(sessionId: number, msg: OutgoingMessage): void {
  if (state.deleting.has(sessionId) || !getSession(sessionId)) return
  const user = add(sessionId, 'user', {
    text: msg.text,
    attachments: msg.attachments,
  })
  for (const it of listItemsByStatus(sessionId, ['awaiting'])) {
    rejectItem(it, msg.text)
  }
  // A plan being carried out belongs to the earlier message: it ends here
  finalizePlans(sessionId, 'stopped')
  runTurn(sessionId, user.seq)
}

/** Stop the running turn; a suspended turn's cards and waiting calls are canceled. */
export function stopTurn(sessionId: number): void {
  const run = state.runs.get(sessionId)
  if (run) {
    run.abort.abort()
    return
  }
  if (!hasPendingDecision(sessionId)) return
  cancelLeftovers(sessionId)
  finalizePlans(sessionId, 'stopped')
  setSession(sessionId, { status: 'idle' })
  const next = takeNext(sessionId, { next: undefined } as RunState, 'stopped')
  if (next) {
    startTurn(sessionId, { text: next.text, attachments: next.attachments })
  }
}

// ─── approvals (phase 2) ───────────────────────────────────────────────────

function hasPendingDecision(sessionId: number): boolean {
  return listItemsByStatus(sessionId, ['awaiting', 'waiting']).length > 0
}

function lastUserSeq(sessionId: number): number {
  const u = [...listItems(sessionId)].reverse().find((i) => i.kind === 'user')
  return u?.seq ?? 0
}

type ToolItem = Extract<AgentItem, { kind: 'tool' }>

function awaitingItem(sessionId: number, itemId: number): ToolItem | null {
  if (isRunning(sessionId) || state.deleting.has(sessionId)) return null
  const it = getItem(itemId)
  if (!it || it.sessionId !== sessionId || it.kind !== 'tool') return null
  return it.status === 'awaiting' ? it : null
}

/**
 * Approve an awaiting write call (apply it) or plan card (start carrying it
 * out), then run the step's waiting calls and continue the turn. `false`
 * when the item is not awaiting (already decided, a turn is running).
 */
export function approveToolCall(sessionId: number, itemId: number): boolean {
  const item = awaitingItem(sessionId, itemId)
  if (!item) return false
  // Claim synchronously: a second approve sees a running turn
  patch(item.id, { status: 'running' })
  const userSeq = lastUserSeq(sessionId)
  runTurn(sessionId, userSeq, async (signal) => {
    const p = item.payload
    if (p.name === PROPOSE_PLAN && p.plan) {
      const kinds = planKinds(p.plan.steps)
      patch(item.id, {
        payload: {
          ...p,
          plan: { ...p.plan, status: 'approved' },
          result: planApprovedText(kinds),
        },
        status: 'done',
      })
    } else {
      const tool = findTool(p.name)
      if (!tool || !isWriteTool(tool)) {
        patch(item.id, {
          payload: {
            ...p,
            error: `Unknown tool "${p.name}"`,
            result: `Error: Unknown tool "${p.name}"`,
          },
          status: 'error',
        })
      } else {
        const ctx = toolCtx(sessionId, userSeq, item.id)
        // The data may have changed since the card was shown (a scene got
        // images, another tab edited the target): never apply something the
        // user did not see — show the card again with the fresh preview.
        let fresh
        try {
          fresh = await tool.preview(p.args, ctx)
        } catch (e) {
          failItem(item.id, p, e)
          return runWaiting(sessionId, p.step, userSeq, signal)
        }
        if (previewChanged(p.approval?.preview, fresh)) {
          patch(item.id, {
            payload: {
              ...p,
              display: fresh.display,
              approval: {
                preview: fresh,
                refreshed: (p.approval?.refreshed ?? 0) + 1,
              },
            },
            status: 'awaiting',
          })
          return 'suspended'
        }
        await applyWrite(sessionId, item.id, p, tool, ctx)
      }
    }
    return runWaiting(sessionId, p.step, userSeq, signal)
  })
  return true
}

/**
 * Reject an awaiting call / plan: the model gets "Rejected by the user." (+
 * the reason), the step's waiting calls are canceled, the turn continues.
 */
export function rejectToolCall(
  sessionId: number,
  itemId: number,
  reason?: string,
): boolean {
  const item = awaitingItem(sessionId, itemId)
  if (!item) return false
  rejectItem(item, reason)
  runTurn(sessionId, lastUserSeq(sessionId))
  return true
}

function rejectionText(reason?: string): string {
  const r = reason?.trim()
  return r ? `Rejected by the user.\nReason: ${r}` : 'Rejected by the user.'
}

/** Mark an awaiting item rejected and cancel the waiting calls of its step. */
function rejectItem(item: AgentItem, reason?: string): void {
  if (item.kind !== 'tool') return
  const p = item.payload
  const r = reason?.trim() || undefined
  patch(item.id, {
    payload: {
      ...p,
      ...(p.plan && { plan: { ...p.plan, status: 'rejected' as PlanStatus } }),
      rejected: r ? { reason: r } : {},
      result: rejectionText(r),
    },
    status: 'canceled',
  })
  for (const w of listItemsByStatus(item.sessionId, ['waiting'])) {
    if (w.kind !== 'tool' || w.payload.step !== p.step) continue
    patch(w.id, {
      payload: {
        ...w.payload,
        result: 'Not run because an earlier call was rejected.',
      },
      status: 'canceled',
    })
  }
}

/** Awaiting / waiting items of a turn that ended without them → canceled. */
function cancelLeftovers(sessionId: number): void {
  for (const it of listItemsByStatus(sessionId, ['awaiting', 'waiting'])) {
    if (it.kind !== 'tool') continue
    const p = it.payload
    patch(it.id, {
      payload: {
        ...p,
        ...(p.plan && {
          plan: { ...p.plan, status: 'canceled' as PlanStatus },
        }),
        result: 'Canceled.',
      },
      status: 'canceled',
    })
  }
}

/** The run of an approved plan ends: executed, or partial after a stop / error. */
function finalizePlans(
  sessionId: number,
  outcome: 'done' | 'stopped' | 'error',
): void {
  for (const it of listItems(sessionId)) {
    if (it.kind !== 'tool' || it.payload.plan?.status !== 'approved') continue
    patch(it.id, {
      payload: {
        ...it.payload,
        plan: {
          ...it.payload.plan,
          status: outcome === 'done' ? 'executed' : 'partial',
        },
      },
    })
  }
}

interface PlanState {
  executing: boolean
  allowedKinds: Set<PlanKind>
}

/**
 * An approved plan of this turn is being carried out (plan mode only). Only
 * a plan proposed after the latest user message counts — an old plan left
 * `approved` (crash, older data) never unlocks writes in a later turn.
 */
function planState(sessionId: number, mode: AgentMode): PlanState {
  const allowed = new Set<PlanKind>()
  if (mode === 'plan') {
    const items = listItems(sessionId)
    const userSeq = lastUserSeq(sessionId)
    for (const it of items) {
      if (it.seq < userSeq) continue
      if (it.kind === 'tool' && it.payload.plan?.status === 'approved') {
        for (const k of planKinds(it.payload.plan.steps)) allowed.add(k)
      }
    }
  }
  return { executing: allowed.size > 0, allowedKinds: allowed }
}

function sessionMode(sessionId: number): AgentMode {
  return effectiveMode(
    getSession(sessionId)?.mode,
    getAgentConfig().defaultMode,
  )
}

function toolCtx(sessionId: number, userSeq: number, itemId?: number) {
  return {
    sessionId,
    screen: screenForTurn(sessionId, userSeq),
    vision: getAgentConfig().vision,
    locale: state.locales.get(sessionId) ?? lastLocale(),
    ...(itemId !== undefined && { itemId }),
  }
}

/** Default broadcast: one target per change. */
function targetsOf(changes: Array<ChangeRecordInput>): Array<ChangedTarget> {
  const seen = new Set<string>()
  const out: Array<ChangedTarget> = []
  for (const c of changes) {
    const key = `${c.targetType}:${c.targetId}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ type: c.targetType, id: String(c.targetId) })
  }
  return out
}

/** Run `apply()`, persist its change records, publish and broadcast. */
async function applyWrite(
  sessionId: number,
  itemId: number,
  base: ToolPayload,
  tool: WriteTool,
  ctx: ReturnType<typeof toolCtx>,
): Promise<void> {
  try {
    const out = await tool.apply(base.args, ctx)
    const rows = recordChanges(sessionId, itemId, out.changes)
    patch(itemId, {
      payload: {
        ...base,
        ui: out.ui,
        result: truncateForLlm(out.llmText),
        changes: rows.map((r) => r.id),
      },
      status: 'done',
    })
    if (out.changes.length > 0 || out.broadcast?.length) {
      broadcastChanged(out.broadcast ?? targetsOf(out.changes))
    }
  } catch (e) {
    failItem(itemId, base, e)
  }
}

function failItem(itemId: number, base: ToolPayload, e: unknown): void {
  const message = e instanceof Error ? e.message : String(e)
  const code = e instanceof ToolError ? e.code : undefined
  patch(itemId, {
    payload: {
      ...base,
      error: message,
      result: `Error: ${message}`,
      ...(code && { errorCode: code }),
    },
    status: 'error',
  })
}

/**
 * Run (or re-check) one tool item. Read tools run; write tools preview and
 * either apply or suspend (`awaiting`); `propose_plan` always suspends.
 */
async function runCallItem(
  sessionId: number,
  item: ToolItem,
  userSeq: number,
): Promise<'done' | 'suspended'> {
  const base = item.payload
  const fail = (message: string, code?: string) => {
    failItem(
      item.id,
      base,
      code ? new ToolError(message, code) : new Error(message),
    )
    return 'done' as const
  }
  if (base.args === null) {
    let parseError = 'Invalid JSON arguments'
    try {
      JSON.parse(base.argsRaw)
    } catch (e) {
      parseError = `Invalid JSON arguments: ${e instanceof Error ? e.message : String(e)}`
    }
    return fail(parseError)
  }
  const tool = findTool(base.name)
  if (!tool) {
    return fail(
      `Unknown tool "${base.name}". Available tools: ${getTools()
        .map((t) => t.name)
        .join(', ')}`,
    )
  }
  const mode = sessionMode(sessionId)
  const plan = planState(sessionId, mode)
  const ctx = toolCtx(sessionId, userSeq, item.id)

  if (tool.name === PROPOSE_PLAN) {
    if (mode !== 'plan') {
      return fail(
        'propose_plan is only available in plan mode. Make the changes with the write tools instead.',
      )
    }
    try {
      const parsed = parsePlanArgs(base.args)
      patch(item.id, {
        payload: { ...base, plan: { ...parsed, status: 'pending' } },
        status: 'awaiting',
      })
      return 'suspended'
    } catch (e) {
      failItem(item.id, base, e)
      return 'done'
    }
  }

  if (!isWriteTool(tool)) {
    try {
      const out = await tool.run(base.args, ctx)
      patch(item.id, {
        payload: {
          ...base,
          ui: out.ui,
          result: truncateForLlm(out.llmText),
          ...(out.images?.length && { images: out.images }),
        },
        status: 'done',
      })
    } catch (e) {
      failItem(item.id, base, e)
    }
    return 'done'
  }

  if (!toolsExposed(mode, plan.executing)(tool.grade)) {
    return fail(
      'Plan mode: data can only be changed after the user approves a plan. Propose one with propose_plan.',
    )
  }
  if (plan.executing && !plan.allowedKinds.has(tool.planKind)) {
    return fail('Not in the approved plan — propose a new plan.')
  }
  const withGrade: ToolPayload = { ...base, grade: tool.grade }
  let preview
  try {
    preview = await tool.preview(base.args, ctx)
  } catch (e) {
    failItem(item.id, withGrade, e)
    return 'done'
  }
  // A call may be graded higher than its tool (e.g. it spends Anlas)
  const grade = preview.grade ?? tool.grade
  const withPreview: ToolPayload = {
    ...withGrade,
    grade,
    display: preview.display,
  }
  if (needsApproval(mode, grade, preview.irreversible, plan.executing)) {
    patch(item.id, {
      payload: { ...withPreview, approval: { preview } },
      status: 'awaiting',
    })
    return 'suspended'
  }
  await applyWrite(sessionId, item.id, withPreview, tool, ctx)
  return 'done'
}

/** After a decision: run the step's waiting calls in order (each may suspend again). */
async function runWaiting(
  sessionId: number,
  step: number | undefined,
  userSeq: number,
  signal: AbortSignal,
): Promise<'continue' | 'suspended'> {
  for (const w of listItemsByStatus(sessionId, ['waiting'])) {
    if (w.kind !== 'tool' || w.payload.step !== step) continue
    if (signal.aborted) return 'continue'
    const running = patch(w.id, { status: 'running' }) as ToolItem
    if ((await runCallItem(sessionId, running, userSeq)) === 'suspended') {
      return 'suspended'
    }
  }
  return 'continue'
}

/**
 * Re-run the turn of an existing user message (after an error). Refused once
 * a newer user message exists — the history has moved on.
 */
export function retryTurn(sessionId: number, userSeq: number): boolean {
  if (isRunning(sessionId) || state.deleting.has(sessionId)) return false
  if (hasPendingDecision(sessionId)) return false
  const items = listItems(sessionId)
  const user = items.find((i) => i.seq === userSeq && i.kind === 'user')
  if (!user) throw new Error(`user message ${userSeq} not found`)
  if (hasLaterUser(items, userSeq)) return false
  runTurn(sessionId, userSeq)
  return true
}

/**
 * Delete a session: nothing new may start (queued messages and "send now" are
 * dropped), the running turn or compaction is stopped and awaited, then the
 * rows and attachment files go.
 */
export async function deleteAgentSessionNow(sessionId: number): Promise<void> {
  state.deleting.add(sessionId)
  try {
    const run = state.runs.get(sessionId)
    if (run) {
      run.next = undefined
      run.abort.abort()
      await run.done
    }
    deleteSessionRow(sessionId)
    state.locales.delete(sessionId)
    state.trimmed.delete(sessionId)
  } finally {
    state.deleting.delete(sessionId)
  }
}

export function editQueued(sessionId: number, id: string, text: string): void {
  const s = getSession(sessionId)
  if (!s) return
  setSession(sessionId, {
    queued: s.queued.map((q) => (q.id === id ? { ...q, text } : q)),
  })
}

export function cancelQueued(sessionId: number, id: string): void {
  const s = getSession(sessionId)
  if (!s) return
  setSession(sessionId, { queued: s.queued.filter((q) => q.id !== id) })
}

/** Stop the running turn and send this queued message right away. */
export function sendQueuedNow(sessionId: number, id: string): void {
  const s = getSession(sessionId)
  const msg = s?.queued.find((q) => q.id === id)
  if (!s || !msg || state.deleting.has(sessionId)) return
  setSession(sessionId, { queued: s.queued.filter((q) => q.id !== id) })
  const run = state.runs.get(sessionId)
  if (run) {
    run.next = msg
    run.abort.abort()
  } else {
    startTurn(sessionId, msg)
  }
}

/**
 * Server start: running sessions → interrupted (no auto-resume). Sessions
 * waiting on a card stay `needs-input` (approve resumes them).
 */
export function recoverAgentSessions(): void {
  if (state.recovered) return
  state.recovered = true
  for (const archived of [false, true]) {
    for (const s of listSessions({ archived })) {
      if (isRunning(s.id)) continue
      // A plan run cut off by the restart ends `partial` (unless its turn is
      // still waiting on a card and will go on after approve)
      if (listItemsByStatus(s.id, ['awaiting']).length === 0) {
        finalizePlans(s.id, 'stopped')
      }
      if (s.status !== 'running') continue
      for (const it of listRunningItems(s.id)) {
        updateItem(it.id, { status: 'canceled' })
      }
      if (listItemsByStatus(s.id, ['awaiting']).length > 0) {
        updateSession(s.id, { status: 'needs-input' })
        log.info('recover', 'Agent session waits for approval', { id: s.id })
        continue
      }
      for (const it of listItemsByStatus(s.id, ['waiting'])) {
        updateItem(it.id, { status: 'canceled' })
      }
      const lastUser = [...listItems(s.id)]
        .reverse()
        .find((i) => i.kind === 'user')
      appendItem(s.id, 'divider', { kind: 'interrupted' })
      appendItem(s.id, 'notice', {
        level: 'warning',
        code: 'interrupted',
        text: '',
        ...(lastUser && { retryUserSeq: lastUser.seq }),
      })
      updateSession(s.id, { status: 'interrupted' })
      log.info('recover', 'Agent session interrupted by restart', { id: s.id })
    }
  }
}

// ─── turn loop ─────────────────────────────────────────────────────────────

/**
 * Run a turn. `first` runs before the LLM loop (approval resumption) and may
 * suspend again. A suspended turn ends the in-memory run with the session
 * `needs-input`; queued messages wait until the turn really ends.
 */
function runTurn(
  sessionId: number,
  userSeq: number,
  first?: (signal: AbortSignal) => Promise<'continue' | 'suspended'>,
): void {
  const abort = new AbortController()
  let resolveDone!: () => void
  const run: RunState = {
    abort,
    done: new Promise<void>((r) => (resolveDone = r)),
  }
  state.runs.set(sessionId, run)
  setSession(sessionId, { status: 'running' })

  void (async () => {
    let outcome: 'done' | 'stopped' | 'error' | 'suspended' = 'done'
    try {
      if (first && (await first(abort.signal)) === 'suspended') {
        outcome = 'suspended'
      } else {
        outcome = await loop(sessionId, userSeq, abort.signal)
      }
    } catch (e) {
      if (abort.signal.aborted || isAbortError(e)) {
        outcome = 'stopped'
      } else {
        outcome = 'error'
        const cfg = sessionConfig(sessionId)
        if (e instanceof NotConfiguredError) {
          notice(sessionId, {
            level: 'error',
            code: 'not-configured',
            text: '',
            retryUserSeq: userSeq,
          })
        } else if (e instanceof LlmError) {
          notice(sessionId, {
            level: 'error',
            code: e.kind,
            text:
              e.kind === 'network'
                ? `${cfg.baseUrl} — ${e.message}`
                : e.message,
            retryUserSeq: userSeq,
          })
        } else {
          const message = e instanceof Error ? e.message : String(e)
          log.error('turn', 'Agent turn failed', { sessionId, error: message })
          notice(sessionId, {
            level: 'error',
            code: 'other',
            text: message,
            retryUserSeq: userSeq,
          })
        }
      }
    }
    // Anything still running (stop / error mid-stream) → canceled
    for (const it of listRunningItems(sessionId)) {
      patch(it.id, { status: 'canceled' })
    }
    const session = getSession(sessionId)
    state.runs.delete(sessionId)
    if (!session) {
      resolveDone()
      return
    }
    if (outcome === 'suspended') {
      if (!session.title) void generateTitle(sessionId)
      // A message sent during the run (queued / "send now") answers the
      // card: it becomes the rejection reason and the turn goes on with it
      const next = state.deleting.has(sessionId)
        ? undefined
        : (run.next ?? takeQueueHead(sessionId))
      setSession(sessionId, { status: 'needs-input' })
      resolveDone()
      if (next) {
        startTurn(sessionId, { text: next.text, attachments: next.attachments })
      }
      return
    }
    cancelLeftovers(sessionId)
    finalizePlans(sessionId, outcome)
    setSession(sessionId, { status: outcome === 'error' ? 'error' : 'idle' })

    if (outcome === 'done' && !session.title) {
      void generateTitle(sessionId)
    }

    const next = takeNext(sessionId, run, outcome)
    resolveDone()
    if (next)
      startTurn(sessionId, { text: next.text, attachments: next.attachments })
  })()
    .catch((e: unknown) => {
      // e.g. the session was deleted mid-turn
      log.warn('turn', 'Agent turn ended abnormally', {
        sessionId,
        error: e instanceof Error ? e.message : String(e),
      })
    })
    .finally(() => {
      if (state.runs.get(sessionId) === run) state.runs.delete(sessionId)
      resolveDone()
    })
}

/** Next message after a run: "send now" override, else the queue head (not after errors, never while deleting). */
function takeNext(
  sessionId: number,
  run: RunState,
  outcome: 'done' | 'stopped' | 'error',
): QueuedMessage | undefined {
  if (state.deleting.has(sessionId)) return undefined
  if (run.next) return run.next
  if (outcome === 'error') return undefined
  return takeQueueHead(sessionId)
}

function takeQueueHead(sessionId: number): QueuedMessage | undefined {
  const fresh = getSession(sessionId)
  if (!fresh || fresh.queued.length === 0) return undefined
  setSession(sessionId, { queued: fresh.queued.slice(1) })
  return fresh.queued[0]
}

interface Built {
  messages: Array<ChatMessage>
  estimate: number
}

async function buildMessages(
  sessionId: number,
  cfg: AgentConfig,
): Promise<Built> {
  const session = getSession(sessionId)
  if (!session) throw new Error('session deleted')
  const items = listItems(sessionId)
  const locale = state.locales.get(sessionId) ?? 'en'
  const mode = effectiveMode(session.mode, cfg.defaultMode)
  const plan = planState(sessionId, mode)
  const system = buildSystemPrompt({
    locale,
    extra: cfg.extraInstructions,
    mode,
    executingPlan: plan.executing,
    allowedKinds: [...plan.allowedKinds],
  })
  const images = new Map<string, string>()
  if (cfg.vision) {
    const refs = collectImageRefs(items, session.compactedThroughSeq).slice(
      0,
      MAX_HISTORY_IMAGES,
    )
    for (const ref of refs) {
      try {
        images.set(imageKey(ref), await loadImageDataUrl(ref))
      } catch (e) {
        log.warn('image', 'Could not load image for the LLM', {
          ref,
          error: e instanceof Error ? e.message : String(e),
        })
      }
    }
  }
  const messages = buildLlmMessages({
    system,
    summary: session.summary,
    items,
    compactedThroughSeq: session.compactedThroughSeq,
    images,
    vision: cfg.vision,
    ...(state.trimmed.has(sessionId) && { toolResultCap: TRIMMED_TOOL_RESULT }),
  })
  return { messages, estimate: estimateMessages(messages) }
}

/** Tokens of a request: chars / 3 for text, IMAGE_TOKENS per picture. */
function estimateMessages(messages: Array<ChatMessage>): number {
  let tokens = 0
  for (const m of messages) {
    if (typeof m.content === 'string') tokens += estimateTokens(m.content)
    else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        tokens += p.type === 'text' ? estimateTokens(p.text) : IMAGE_TOKENS
      }
    }
    if (m.role === 'assistant' && m.tool_calls) {
      tokens += estimateTokens(JSON.stringify(m.tool_calls))
    }
  }
  return tokens
}

function screenForTurn(
  sessionId: number,
  userSeq: number,
): ScreenContext | null {
  const latest = getLatestScreen()
  if (latest) return latest
  const user = listItems(sessionId, userSeq - 1).find((i) => i.seq === userSeq)
  if (user?.kind !== 'user') return null
  const s = user.payload.attachments.find((a) => a.type === 'screen')
  return s && s.type === 'screen' ? s.screen : null
}

async function loop(
  sessionId: number,
  userSeq: number,
  signal: AbortSignal,
): Promise<'done' | 'stopped' | 'suspended'> {
  if (!isAgentConfigured(sessionConfig(sessionId))) {
    throw new NotConfiguredError()
  }
  let autoCompacted = false
  let contextRetried = false

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (signal.aborted) return 'stopped'
    // Read per request: model / effort / mode may change mid-turn (spec §9)
    const cfg = sessionConfig(sessionId)
    const mode = sessionMode(sessionId)
    const openAiTools = toOpenAiTools(
      toolsForMode(mode, planState(sessionId, mode).executing),
    )
    let built = await buildMessages(sessionId, cfg)
    const used = Math.max(
      getSession(sessionId)?.contextTokens ?? 0,
      built.estimate,
    )
    if (!autoCompacted && shouldAutoCompact(used, cfg.contextTokens)) {
      autoCompacted = true
      if (await compact(sessionId, 'auto', undefined, signal)) {
        built = await buildMessages(sessionId, cfg)
      }
    }
    if (signal.aborted) return 'stopped'

    let calls: Array<{ id: string; name: string; argsRaw: string }>
    try {
      calls = await streamRound(
        sessionId,
        cfg,
        built.messages,
        openAiTools,
        signal,
      )
    } catch (e) {
      if (e instanceof LlmError && e.kind === 'context' && !contextRetried) {
        contextRetried = true
        const ok = await compact(sessionId, 'auto', undefined, signal)
        if (!ok) state.trimmed.add(sessionId)
        round--
        continue
      }
      throw e
    }
    if (calls.length === 0) return 'done'

    const step = Date.now()
    for (let k = 0; k < calls.length; k++) {
      if (signal.aborted) return 'stopped'
      const item = add(
        sessionId,
        'tool',
        callPayload(calls[k], step),
        'running',
      )
      const r = await runCallItem(sessionId, item as ToolItem, userSeq)
      if (r === 'suspended') {
        // Later calls of the step wait for the decision (never run before it)
        for (const rest of calls.slice(k + 1)) {
          add(sessionId, 'tool', callPayload(rest, step), 'waiting')
        }
        return 'suspended'
      }
    }
  }
  notice(sessionId, {
    level: 'warning',
    code: 'max-rounds',
    text: String(MAX_TOOL_ROUNDS),
  })
  return 'done'
}

/** One LLM call; streams text/reasoning items. Returns the tool calls. */
async function streamRound(
  sessionId: number,
  cfg: AgentConfig,
  messages: Array<ChatMessage>,
  tools: ReturnType<typeof toOpenAiTools>,
  signal: AbortSignal,
): Promise<Array<{ id: string; name: string; argsRaw: string }>> {
  const live: Record<
    'reasoning' | 'assistant',
    { id: number; text: string; flushed: number; dirty: boolean } | null
  > = {
    reasoning: null,
    assistant: null,
  }
  let pendingText = ''
  let calls: Array<{ id: string; name: string; argsRaw: string }> = []

  const flush = (kind: 'reasoning' | 'assistant', force = false) => {
    const cur = live[kind]
    if (!cur || !cur.dirty) return
    const now = Date.now()
    if (!force && now - cur.flushed < FLUSH_MS) return
    cur.flushed = now
    cur.dirty = false
    patch(cur.id, { payload: { text: cur.text } })
  }
  const feed = (kind: 'reasoning' | 'assistant', delta: string) => {
    let cur = live[kind]
    if (!cur) {
      const item = add(sessionId, kind, { text: '' }, 'running')
      cur = live[kind] = { id: item.id, text: '', flushed: 0, dirty: false }
    }
    cur.text += delta
    cur.dirty = true
    flush(kind)
  }

  const finish = (status: AgentItem['status']) => {
    for (const kind of ['reasoning', 'assistant'] as const) {
      const cur = live[kind]
      if (!cur) continue
      patch(cur.id, {
        payload: { text: kind === 'assistant' ? cur.text.trimEnd() : cur.text },
        status,
      })
    }
  }

  const key = effortKey(cfg.baseUrl, cfg.model)
  const effort = state.effortUnsupported.has(key)
    ? null
    : (getSession(sessionId)?.effort ?? null)
  try {
    for await (const ev of state.llm.streamChat({
      config: cfg,
      messages,
      tools,
      effort,
      signal,
    })) {
      if (ev.type === 'effort-dropped') {
        if (!state.effortUnsupported.has(key)) {
          state.effortUnsupported.add(key)
          notice(sessionId, {
            level: 'warning',
            code: 'effort-unsupported',
            text: cfg.model,
          })
        }
      } else if (ev.type === 'reasoning') feed('reasoning', ev.delta)
      else if (ev.type === 'text') {
        // Don't open an assistant row for leading whitespace only
        if (!live.assistant) {
          pendingText += ev.delta
          if (!pendingText.trim()) continue
          feed('assistant', pendingText.trimStart())
          pendingText = ''
        } else {
          feed('assistant', ev.delta)
        }
      } else if (ev.type === 'tool_calls') calls = ev.calls
      else if (ev.type === 'usage') {
        setSession(sessionId, {
          contextTokens: ev.promptTokens + ev.completionTokens,
        })
      }
    }
  } catch (e) {
    finish(signal.aborted || isAbortError(e) ? 'canceled' : 'error')
    throw e
  }
  if (signal.aborted) {
    finish('canceled')
    throw Object.assign(new Error('aborted'), { name: 'AbortError' })
  }
  finish('done')
  return calls
}

/** Tool item payload for an LLM call (args null = invalid JSON). */
function callPayload(
  call: { id: string; name: string; argsRaw: string },
  step: number,
): ToolPayload {
  let args: JsonValue = null
  try {
    args = (call.argsRaw.trim() ? JSON.parse(call.argsRaw) : {}) as JsonValue
  } catch {
    args = null
  }
  return { callId: call.id, name: call.name, args, argsRaw: call.argsRaw, step }
}

// ─── compaction ────────────────────────────────────────────────────────────

function transcript(items: Array<AgentItem>): string {
  const lines: Array<string> = []
  for (const it of items) {
    if (it.kind === 'user') {
      lines.push(`USER: ${it.payload.text}`)
    } else if (it.kind === 'assistant' && it.payload.text.trim()) {
      lines.push(`ASSISTANT: ${it.payload.text}`)
    } else if (it.kind === 'tool') {
      const r =
        it.payload.result ??
        (it.payload.error ? `Error: ${it.payload.error}` : '')
      lines.push(
        `TOOL ${it.payload.name}(${it.payload.argsRaw}) → ${r.length > 1500 ? r.slice(0, 1500) + '…' : r}`,
      )
    }
  }
  return lines.join('\n')
}

/**
 * Manual `/compact [instruction]`. Runs like a turn: the session is busy
 * (messages sent meanwhile are queued, Stop aborts it) and the queue head is
 * sent afterwards. `false` when busy or nothing to compact.
 */
export async function compactSession(
  sessionId: number,
  instruction?: string,
): Promise<boolean> {
  const session = getSession(sessionId)
  if (!session || isRunning(sessionId) || state.deleting.has(sessionId)) {
    return false
  }
  const abort = new AbortController()
  let resolveDone!: () => void
  const run: RunState = {
    abort,
    done: new Promise<void>((r) => (resolveDone = r)),
  }
  state.runs.set(sessionId, run)
  const before = session.status
  setSession(sessionId, { status: 'running' })
  let ok = false
  let outcome: 'done' | 'stopped' = 'done'
  try {
    ok = await compact(sessionId, 'manual', instruction, abort.signal)
  } catch {
    outcome = 'stopped'
  } finally {
    state.runs.delete(sessionId)
  }
  let next: QueuedMessage | undefined
  if (getSession(sessionId)) {
    // Compaction doesn't settle an earlier error: keep that status
    setSession(sessionId, {
      status: before === 'running' || before === 'idle' ? 'idle' : before,
    })
    next = takeNext(sessionId, run, outcome)
  }
  resolveDone()
  if (next) {
    startTurn(sessionId, { text: next.text, attachments: next.attachments })
  }
  return ok
}

async function compact(
  sessionId: number,
  mode: 'auto' | 'manual',
  instruction?: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const session = getSession(sessionId)
  if (!session) return false
  const cfg = sessionConfig(sessionId)
  const items = listItems(sessionId)
  const live = items.filter((i) => i.seq > session.compactedThroughSeq)
  const users = live.filter((i) => i.kind === 'user')
  // Keep the last 2 user turns verbatim (fewer when that leaves nothing)
  let cut = 0
  for (let keep = KEEP_USER_TURNS; keep >= 1 && cut === 0; keep--) {
    if (users.length > keep) cut = users[users.length - keep].seq - 1
  }
  if (cut === 0 && mode === 'manual' && live.length > 0) {
    cut = live[live.length - 1].seq
  }
  if (cut <= session.compactedThroughSeq) return false

  const divider = add(sessionId, 'divider', { kind: 'compacting' }, 'running')
  try {
    const old = items.filter(
      (i) => i.seq > session.compactedThroughSeq && i.seq <= cut,
    )
    const prompt = [
      'Summarize the conversation below between a user and the 87 Studio data assistant so the assistant can continue without it.',
      "Include: the user's goals, decisions made, what was read or found (ids, names, key values), open questions and what remains to do. Be concise but keep every id and name needed to continue.",
      session.summary ? `\nEarlier summary:\n${session.summary}` : '',
      instruction
        ? `\nThe user asked to keep in particular: ${instruction}`
        : '',
      `\nConversation:\n${transcript(old)}`,
    ].join('\n')
    const summary = await state.llm.completeChat({
      config: cfg,
      messages: [{ role: 'user', content: prompt }],
      maxTokens: 2000,
      signal,
    })
    if (!summary.trim()) throw new Error('empty summary')
    if (signal?.aborted) throw new Error('aborted')
    // Never move the compaction point backwards (a newer compaction won)
    const fresh = getSession(sessionId)
    if (!fresh) return false
    if (cut <= fresh.compactedThroughSeq) {
      patch(divider.id, { status: 'canceled' })
      return false
    }
    updateSession(sessionId, {
      summary: summary.trim(),
      compactedThroughSeq: cut,
    })
    state.trimmed.delete(sessionId)
    const built = await buildMessages(sessionId, cfg)
    updateSession(sessionId, { contextTokens: built.estimate })
    pubSession(sessionId)
    patch(divider.id, {
      payload: { kind: mode === 'auto' ? 'compact-auto' : 'compact-manual' },
      status: 'done',
    })
    return true
  } catch (e) {
    if (signal?.aborted) {
      patch(divider.id, { status: 'canceled' })
      throw e
    }
    const message = e instanceof Error ? e.message : String(e)
    log.warn('compact', 'Compaction failed', { sessionId, error: message })
    patch(divider.id, { status: 'error' })
    notice(sessionId, {
      level: 'warning',
      code: 'compact-failed',
      text: message,
    })
    state.trimmed.add(sessionId)
    return false
  }
}

// ─── title ─────────────────────────────────────────────────────────────────

async function generateTitle(sessionId: number): Promise<void> {
  const first = listItems(sessionId).find((i) => i.kind === 'user')
  if (first?.kind !== 'user') return
  const text = first.payload.text.trim()
  const fallback = text.replace(/\s+/g, ' ').slice(0, 30) || 'Session'
  let title = ''
  try {
    const locale = state.locales.get(sessionId) ?? 'en'
    const lang = locale === 'ko' ? 'Korean' : 'English'
    title = await state.llm.completeChat({
      config: sessionConfig(sessionId),
      messages: [
        {
          role: 'user',
          content: `Write a short title (at most 40 characters, in ${lang}) for a conversation that starts with the message below. Reply with the title only, no quotes.\n\n${text.slice(0, 2000)}`,
        },
      ],
      maxTokens: 60,
    })
  } catch {
    title = ''
  }
  title =
    title
      .replace(/^["'「『\s]+|["'」』\s]+$/g, '')
      .split('\n')[0]
      ?.trim() ?? ''
  if (!title) title = fallback
  const s = getSession(sessionId)
  if (!s || s.title) return
  setSession(sessionId, { title: title.slice(0, 40) })
}
