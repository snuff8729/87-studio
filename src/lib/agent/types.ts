import type { AgentEffort } from './options'
import type { AgentMode, ToolGrade } from './modes'
/**
 * Studio Agent shared types (server + client). Spec
 * `docs/superpowers/specs/2026-12-20-studio-agent-design.md`.
 * Every timeline entry is an `agent_items` row with one of these payloads.
 */

/** JSON-serializable value (server fn return types reject `unknown`). */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | Array<JsonValue>
  | { [key: string]: JsonValue }

export type AgentItemKind =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'tool'
  | 'notice'
  | 'divider'

/**
 * `awaiting` = a tool call (or plan) waits for the user's decision;
 * `waiting` = a later call of the same step, queued behind an awaiting one.
 */
export type AgentItemStatus =
  | 'running'
  | 'done'
  | 'error'
  | 'canceled'
  | 'awaiting'
  | 'waiting'

/** `needs-input` = the turn is suspended on an approval / plan card. */
export type AgentSessionStatus =
  | 'idle'
  | 'running'
  | 'error'
  | 'interrupted'
  | 'needs-input'

export interface QuickSummary {
  prompt: string
  negative: string
  characters: Array<{ name: string; prompt: string; negative: string }>
  parameters: { [key: string]: JsonValue }
  globalAxisValues?: JsonValue
  count?: number
}

export interface ScreenContext {
  route: string
  title: string
  projectId?: number
  sceneId?: number
  workspaceTab?: string
  libraryTab?: string
  libraryId?: number
  /** /characters detail open on a library character / outfit item / preset */
  libraryCharacterId?: number
  outfitItemId?: number
  presetId?: number
  /** Project character selected in the workspace Chars tab ("this character") */
  characterId?: number
  characterName?: string
  /** Quick Generate character selected in its Chars tab (0-based) */
  quickCharacterIndex?: number
  /** Names of the ids above, filled by the server (`project`, `axis:<id>`, …) */
  names?: Record<string, string>
  /**
   * Hair each parts character ends up with on this screen (open scene, else
   * the selected character's default; Quick Generate characters), filled by
   * the server. `name` null = the scene says "no hair".
   */
  hair?: Array<{
    character: string
    name: string | null
    source: 'scene' | 'scene-outfit' | 'slot-outfit' | 'character' | 'none'
  }>
  bundle?: string
  styleId?: number
  galleryFilters?: Record<string, string>
  selectedImageIds?: Array<number>
  imageId?: number
  quick?: QuickSummary
}

export type Attachment =
  | { type: 'screen'; screen: ScreenContext }
  | { type: 'image'; imageId: number }
  | { type: 'upload'; path: string; width: number; height: number }

export interface UserPayload {
  text: string
  attachments: Array<Attachment>
}

export interface AssistantPayload {
  text: string
}

export interface ReasoningPayload {
  text: string
}

export type ToolUi =
  | { type: 'kv'; entries: Array<{ key: string; value: string }> }
  | {
      type: 'table'
      sql?: string
      columns: Array<string>
      rows: Array<Array<JsonValue>>
      truncated: boolean
    }
  | {
      type: 'images'
      images: Array<{
        id: number
        thumb: string
        w: number
        h: number
        sentAsImage: boolean
      }>
    }
  | { type: 'screen'; screen: ScreenContext | null }
  | { type: 'text'; text: string }
  /** Before → after per field (text renders as a word diff); null = absent */
  | {
      type: 'diff'
      entries: Array<{
        label: string
        before: string | null
        after: string | null
      }>
      note?: string
    }

// ─── Writes, approvals, plans (phase 2) ─────────────────────────────────────

export type WriteVerb = 'update' | 'create' | 'delete'

/** How a write call looks as a row: `✎ Update  씬 "웃음" · expression` */
export interface WriteDisplay {
  verb: WriteVerb
  target: string
  summary: string
  /** App route to open the target */
  href?: string
}

export interface WritePreview {
  display: WriteDisplay
  ui: ToolUi
  /** Asks in every mode (auto included) and has no undo */
  irreversible: boolean
  irreversibleReason?: string
  /** This call's grade when it differs from the tool's (e.g. a write that spends Anlas) */
  grade?: 'write' | 'delete' | 'cost'
}

export const PLAN_KINDS = [
  'project',
  'character',
  'scene',
  'bundle',
  'style',
  'library',
  'gallery',
  'quick',
  'reserve',
  'lora',
  'reference',
  'bookmark',
  'tournament',
] as const
export type PlanKind = (typeof PLAN_KINDS)[number]

export interface PlanStep {
  kind: PlanKind
  target: string
  description: string
}

/** pending → approved → executed | partial; or rejected / canceled */
export type PlanStatus =
  | 'pending'
  | 'approved'
  | 'executed'
  | 'partial'
  | 'rejected'
  | 'canceled'

export interface PlanPayload {
  summary: string
  steps: Array<PlanStep>
  status: PlanStatus
}

/** Targets of change records / change broadcasts. */
export type TargetType =
  | 'project'
  | 'character'
  | 'scene'
  | 'override'
  | 'bundle'
  | 'style'
  | 'library-character'
  | 'outfit-item'
  | 'fragment'
  | 'axis-value'
  | 'image'
  | 'quick'
  | 'reserve'
  | 'outfit-preset'
  | 'axis'
  | 'area'
  | 'lora'
  /** Project scene pack */
  | 'pack'
  /** Reference image (vibe / precise) */
  | 'reference'
  /** Tag bookmark */
  | 'bookmark'
  /** One image of a tag bookmark */
  | 'bookmark-image'
  /** One tournament match */
  | 'match'

/** A target of a `changed` broadcast: open tabs refresh the matching data. */
export interface ChangedTarget {
  type: TargetType
  id?: string
  projectId?: number
}

/** One recorded change (`agent_changes` row). */
export interface AgentChange {
  id: number
  sessionId: number
  itemId: number
  seq: number
  targetType: TargetType
  targetId: string
  targetLabel: string
  op: WriteVerb
  before: JsonValue | null
  after: JsonValue | null
  undoable: boolean
  undoneAt: string | null
  createdAt: string | null
}

export type UndoResult =
  | 'undone'
  | 'already'
  | 'skip-changed'
  | 'skip-in-use'
  | 'skip-not-undoable'
  | 'error'

export interface UndoOutcome {
  changeId: number
  label: string
  result: UndoResult
  /** In-use text (skip-in-use) or the error message */
  reason?: string
}

export interface ToolPayload {
  /** OpenAI tool call id */
  callId: string
  name: string
  /** Parsed arguments (null when the JSON was invalid) */
  args: JsonValue
  argsRaw: string
  ui?: ToolUi
  error?: string
  /** Text the LLM received as the tool result (persisted to rebuild history) */
  result?: string
  /** Gallery image ids the tool attached as pictures */
  images?: Array<number>
  /** Assistant step this call belongs to (calls of one LLM response share it) */
  step?: number
  /** Assistant text emitted in the same LLM response before the calls */
  assistantText?: string
  /** Tool grade (write tools; absent = read) */
  grade?: ToolGrade
  /** Write tools: how the row looks (from the preview) */
  display?: WriteDisplay
  /** Status `awaiting`: the approval card (kept afterwards for the row) */
  approval?: {
    preview: WritePreview
    /** Times the card was re-shown because the change looked different at approve time */
    refreshed?: number
  }
  /** `propose_plan`: the plan card */
  plan?: PlanPayload
  /** `agent_changes` ids recorded by this call */
  changes?: Array<number>
  /** The user rejected the call (status `canceled`) */
  rejected?: { reason?: string }
  /** ToolError code (e.g. `no-tab`) for a localized row message */
  errorCode?: string
}

export interface NoticePayload {
  level: 'info' | 'warning' | 'error'
  /** e.g. `effort-unsupported` (warning), `network`, `auth`, `not-found`, `context`, `no-tools`, `other`, `interrupted`, `max-rounds`, `compact-failed`, `undo` (text = what was undone, also sent to the model), `rejected`, `no-tab` */
  code: string
  /** Raw detail (server message, URL); the UI builds the sentence from `code` */
  text: string
  /** Seq of the user item to re-send with [Retry] */
  retryUserSeq?: number
  /** `undo`: the outcomes, for the UI */
  undo?: Array<UndoOutcome>
}

export type DividerPayload =
  | { kind: 'compact-auto' | 'compact-manual' | 'compacting' | 'interrupted' }
  /** The session model changed (spec §9): `── Model: from → to ──` */
  | { kind: 'model-switch'; from: string; to: string }
  /** The session mode changed (spec §4.5) */
  | { kind: 'mode-switch'; from: AgentMode; to: AgentMode }

export interface QueuedMessage {
  id: string
  text: string
  attachments: Array<Attachment>
}

interface AgentItemBase {
  id: number
  sessionId: number
  seq: number
  status: AgentItemStatus
  createdAt: string | null
}

export type AgentItem = AgentItemBase &
  (
    | { kind: 'user'; payload: UserPayload }
    | { kind: 'assistant'; payload: AssistantPayload }
    | { kind: 'reasoning'; payload: ReasoningPayload }
    | { kind: 'tool'; payload: ToolPayload }
    | { kind: 'notice'; payload: NoticePayload }
    | { kind: 'divider'; payload: DividerPayload }
  )

export type AgentItemPayload = AgentItem['payload']

export interface AgentSessionRow {
  id: number
  title: string
  status: AgentSessionStatus
  queued: Array<QueuedMessage>
  summary: string | null
  compactedThroughSeq: number
  contextTokens: number
  /** Own model (null = the settings model) */
  model: string | null
  /** Reasoning effort (null = default, key not sent) */
  effort: AgentEffort | null
  /** Own mode (null = the settings default mode) */
  mode: AgentMode | null
  /** Items waiting for the user's decision (approval / plan cards) */
  pendingApprovals: number
  lastSeenAt: string | null
  lastActivityAt: string | null
  archivedAt: string | null
  createdAt: string | null
  updatedAt: string | null
}

/** Server → client stream events (`/api/agent/stream`) */
export type AgentStreamEvent =
  | { type: 'item'; item: AgentItem }
  | { type: 'session'; session: AgentSessionRow }
