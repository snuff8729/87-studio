/**
 * Write tool contract (phase 2, spec §5.1, §6.4). A write tool has two parts:
 * `preview()` computes what will change (row display, details, irreversible
 * flag) without touching data; `apply()` runs the app's existing write logic
 * and returns change records (persisted to `agent_changes` by the runner).
 * The runner decides between the two with `needsApproval(mode, grade, …)`.
 */
import type { AgentTool, ToolCtx } from './types'
import type {
  ChangedTarget,
  JsonValue,
  PlanKind,
  TargetType,
  ToolUi,
  WriteDisplay,
  WritePreview,
  WriteVerb,
} from '@/lib/agent/types'

export type {
  ChangedTarget,
  PlanKind,
  TargetType,
  ToolUi,
  WriteDisplay,
  WritePreview,
  WriteVerb,
}

export interface ChangeRecordInput {
  targetType: TargetType
  targetId: string
  /** Human label shown in the row / undo notice, e.g. `씬 "웃음" · expression` */
  targetLabel: string
  op: WriteVerb
  /** Normalized snapshot of only the recorded fields (null = absent) */
  before: JsonValue | null
  after: JsonValue | null
  undoable: boolean
}

export interface WriteResult {
  llmText: string
  ui: ToolUi
  changes: Array<ChangeRecordInput>
  /**
   * Open tabs to refresh (`changed` broadcast). Defaults to one target per
   * change (`{type, id}`); pass it to add e.g. the `projectId`.
   */
  broadcast?: Array<ChangedTarget>
}

export interface WriteTool extends Omit<AgentTool, 'grade' | 'run'> {
  grade: 'write' | 'delete' | 'cost'
  /** Plan kind: an approved plan allows only its kinds */
  planKind: PlanKind
  /** No data changes here; throw ToolError for bad args / unknown ids */
  preview: (args: unknown, ctx: ToolCtx) => Promise<WritePreview>
  /** Runs the existing write logic; throw ToolError on failure */
  apply: (args: unknown, ctx: ToolCtx) => Promise<WriteResult>
}

export type AnyTool = AgentTool | WriteTool

export function isWriteTool(t: AnyTool): t is WriteTool {
  return t.grade !== 'read'
}
