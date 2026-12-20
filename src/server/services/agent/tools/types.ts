/** Agent tool contract (see registry.ts; write tools: write-types.ts). */
import type { ScreenContext, ToolUi } from '@/lib/agent/types'

export type { ToolGrade } from '@/lib/agent/modes'

export interface ToolCtx {
  sessionId: number
  screen: ScreenContext | null
  vision: boolean
  /** The `agent_items` row of this call (write tools) */
  itemId?: number
  /** App UI language of the session (labels / reasons of write tools) */
  locale?: string
}

export interface ToolOutput {
  /** Compact text (usually JSON) the LLM receives */
  llmText: string
  /** What the timeline details show */
  ui: ToolUi
  /** Gallery image ids to attach as pictures (only when vision is on) */
  images?: Array<number>
}

/** A read tool (grade `read`): runs right away in every mode. */
export interface AgentTool {
  name: string
  grade: 'read'
  /** English, specific enough for the model to choose the tool */
  description: string
  /** JSON Schema of the arguments object */
  parameters: Record<string, unknown>
  run: (args: unknown, ctx: ToolCtx) => Promise<ToolOutput>
}

/**
 * Tool error whose message goes back to the model as the tool result.
 * `code` (e.g. `no-tab`, `timeout`, `rejected`) lets the row show a
 * localized message.
 */
export class ToolError extends Error {
  code?: string
  constructor(message: string, code?: string) {
    super(message)
    this.name = 'ToolError'
    if (code) this.code = code
  }
}
