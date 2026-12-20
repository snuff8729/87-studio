/** Agent tool contract (see registry.ts). */
import type { ScreenContext, ToolUi } from '@/lib/agent/types'

export type ToolGrade = 'read'

export interface ToolCtx {
  sessionId: number
  screen: ScreenContext | null
  vision: boolean
}

export interface ToolOutput {
  /** Compact text (usually JSON) the LLM receives */
  llmText: string
  /** What the timeline details show */
  ui: ToolUi
  /** Gallery image ids to attach as pictures (only when vision is on) */
  images?: Array<number>
}

export interface AgentTool {
  name: string
  grade: ToolGrade
  /** English, specific enough for the model to choose the tool */
  description: string
  /** JSON Schema of the arguments object */
  parameters: Record<string, unknown>
  run: (args: unknown, ctx: ToolCtx) => Promise<ToolOutput>
}

/** Tool error whose message goes back to the model as the tool result. */
export class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolError'
  }
}
