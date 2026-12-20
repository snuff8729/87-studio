/** OpenAI Chat Completions wire shapes (the subset the agent uses). */

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export interface ChatToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Array<ChatContentPart> }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: Array<ChatToolCall>
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface OpenAiTool {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}
