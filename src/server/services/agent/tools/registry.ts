/** Agent tool registry: read tools, `propose_plan` and the write tools. */
import { READ_TOOLS } from './read-tools'
import { MISC_READ_TOOLS } from './read-misc'
import { PROPOSE_PLAN, PROPOSE_PLAN_TOOL } from './plan-tool'
import { WRITE_TOOLS } from './write-tools'
import type { AnyTool } from './write-types'
import type { OpenAiTool } from '@/lib/agent/openai-types'
import type { AgentMode } from '@/lib/agent/modes'
import { toolsExposed } from '@/lib/agent/modes'

export type { AgentTool, ToolCtx, ToolGrade, ToolOutput } from './types'
export type { AnyTool, WriteTool } from './write-types'
export { ToolError } from './types'
export { isWriteTool } from './write-types'

export const LLM_RESULT_CAP = 24000
export const TRUNCATION_NOTE = '…(truncated; narrow the query)'

export function truncateForLlm(text: string, max = LLM_RESULT_CAP): string {
  if (text.length <= max) return text
  return text.slice(0, max) + TRUNCATION_NOTE
}

/** Every tool (whatever the mode). */
export function getTools(): Array<AnyTool> {
  return [...READ_TOOLS, ...MISC_READ_TOOLS, PROPOSE_PLAN_TOOL, ...WRITE_TOOLS]
}

export function findTool(name: string): AnyTool | undefined {
  return getTools().find((t) => t.name === name)
}

/**
 * The tools the model sees in a mode: plan mode without an approved plan =
 * reads only; `propose_plan` only in plan mode.
 */
export function toolsForMode(
  mode: AgentMode,
  executingPlan: boolean,
): Array<AnyTool> {
  const exposed = toolsExposed(mode, executingPlan)
  return getTools().filter((t) =>
    t.name === PROPOSE_PLAN ? mode === 'plan' : exposed(t.grade),
  )
}

export function toOpenAiTools(tools: Array<AnyTool>): Array<OpenAiTool> {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }))
}
