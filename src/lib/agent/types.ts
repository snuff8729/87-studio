import type { AgentEffort } from './options'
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

export type AgentItemStatus = 'running' | 'done' | 'error' | 'canceled'

export type AgentSessionStatus = 'idle' | 'running' | 'error' | 'interrupted'

export interface QuickSummary {
  prompt: string
  negative: string
  characters: Array<{ name: string; prompt: string; negative: string }>
  parameters: { [key: string]: JsonValue }
}

export interface ScreenContext {
  route: string
  title: string
  projectId?: number
  sceneId?: number
  workspaceTab?: string
  libraryTab?: string
  libraryId?: number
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
}

export interface NoticePayload {
  level: 'info' | 'warning' | 'error'
  /** e.g. `effort-unsupported` (warning), `network`, `auth`, `not-found`, `context`, `no-tools`, `other`, `interrupted`, `max-rounds`, `compact-failed` */
  code: string
  /** Raw detail (server message, URL); the UI builds the sentence from `code` */
  text: string
  /** Seq of the user item to re-send with [Retry] */
  retryUserSeq?: number
}

export type DividerPayload =
  | { kind: 'compact-auto' | 'compact-manual' | 'compacting' | 'interrupted' }
  /** The session model changed (spec §9): `── Model: from → to ──` */
  | { kind: 'model-switch'; from: string; to: string }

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
