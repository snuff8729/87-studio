/**
 * Undo adapters per target type (spec §6.4). Write-tool modules register the
 * adapters of the targets they change (Tasks 6–8). Every adapter goes
 * through the app's own write logic, like the tools do.
 */
import type { JsonValue, TargetType } from '@/lib/agent/types'

export interface UndoAdapter {
  /** Normalized snapshot holding only the fields this target type records; null = target absent */
  snapshot: (targetId: string) => Promise<JsonValue | null>
  /** Write `before` back (update undo) */
  restore: (targetId: string, before: JsonValue | null) => Promise<void>
  /** Delete the target (create undo) */
  remove?: (targetId: string) => Promise<void>
  /** Re-create from `before` (delete undo); returns the new id */
  recreate?: (before: JsonValue | null) => Promise<string>
  /** Why a created target can't be removed any more (null = free), e.g. "이후에 이미지가 생겨서" */
  inUse?: (
    targetId: string,
    /** The creation snapshot (`after` of the create row) */
    after?: JsonValue | null,
  ) => Promise<string | null>
}

const g = globalThis as { __studioAgentUndo?: Map<TargetType, UndoAdapter> }
const adapters: Map<TargetType, UndoAdapter> = (g.__studioAgentUndo ??=
  new Map())

export function registerUndoAdapter(
  type: TargetType,
  adapter: UndoAdapter,
): void {
  adapters.set(type, adapter)
}

export function getUndoAdapter(type: TargetType): UndoAdapter | undefined {
  return adapters.get(type)
}
