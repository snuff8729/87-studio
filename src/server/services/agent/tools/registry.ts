/** Agent tool registry. Phase 1 tools are all `read`. */
import { READ_TOOLS } from './read-tools'
import type { AgentTool } from './types'
import type { OpenAiTool } from '@/lib/agent/openai-types'

export type { AgentTool, ToolCtx, ToolGrade, ToolOutput } from './types'
export { ToolError } from './types'

export const LLM_RESULT_CAP = 24000
export const TRUNCATION_NOTE = '…(truncated; narrow the query)'

export function truncateForLlm(text: string, max = LLM_RESULT_CAP): string {
  if (text.length <= max) return text
  return text.slice(0, max) + TRUNCATION_NOTE
}

export function getTools(): Array<AgentTool> {
  return READ_TOOLS
}

export function findTool(name: string): AgentTool | undefined {
  return getTools().find((t) => t.name === name)
}

export function toOpenAiTools(tools: Array<AgentTool>): Array<OpenAiTool> {
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }))
}
