/** Composer slash commands (handled by the app, never sent to the LLM). */

export type SlashCommandName =
  | 'compact'
  | 'new'
  | 'rename'
  | 'clear'
  | 'mode'
  | 'undo'

export const SLASH_COMMANDS: Array<{
  name: SlashCommandName
  argHint?: string
}> = [
  { name: 'compact', argHint: 'instruction' },
  { name: 'new' },
  { name: 'rename', argHint: 'name' },
  { name: 'clear' },
  { name: 'mode', argHint: 'plan|confirm-all|confirm-risky|auto' },
  { name: 'undo' },
]

const NAMES = new Set<string>(SLASH_COMMANDS.map((c) => c.name))

/** `/name [arg]` at the very start of the input; unknown names → null (sent as text). */
export function parseSlash(
  input: string,
): { cmd: SlashCommandName; arg: string } | null {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(input.trimEnd())
  if (!m) return null
  const name = m[1].toLowerCase()
  if (!NAMES.has(name)) return null
  return { cmd: name as SlashCommandName, arg: (m[2] ?? '').trim() }
}

/** Commands matching a `/pre` prefix (empty once an argument is being typed). */
export function filterSlash(prefix: string): typeof SLASH_COMMANDS {
  if (!prefix.startsWith('/')) return []
  const q = prefix.slice(1)
  if (/\s/.test(q)) return []
  const lower = q.toLowerCase()
  return SLASH_COMMANDS.filter((c) => c.name.startsWith(lower))
}
