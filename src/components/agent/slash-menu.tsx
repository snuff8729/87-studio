/**
 * Slash command list shown while the input starts with `/` (spec §4.6):
 * row = `/name` · argument hint · muted description. The textarea keeps the
 * focus; ↑/↓ move, Enter/Tab pick (the composer owns the keys).
 */
import type { SLASH_COMMANDS, SlashCommandName } from '@/lib/agent/slash'
import type { TranslationKeys } from '@/lib/i18n'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const DESC: Record<SlashCommandName, TranslationKeys> = {
  compact: 'agent.slash.compact',
  new: 'agent.slash.new',
  rename: 'agent.slash.rename',
  clear: 'agent.slash.clear',
  mode: 'agent.slash.mode',
  undo: 'agent.slash.undo',
}

const ARG: Partial<Record<SlashCommandName, TranslationKeys>> = {
  compact: 'agent.slash.argCompact',
  rename: 'agent.slash.argRename',
  mode: 'agent.slash.argMode',
}

export function SlashMenu({
  commands,
  active,
  onPick,
  onHover,
}: {
  commands: typeof SLASH_COMMANDS
  active: number
  onPick: (name: SlashCommandName) => void
  onHover: (i: number) => void
}) {
  const { t } = useTranslation()
  if (commands.length === 0) return null
  return (
    <div
      role="listbox"
      data-agent-slash-menu
      className="mb-1.5 overflow-hidden rounded-lg border bg-popover p-1 shadow-md"
    >
      {commands.map((c, i) => {
        const arg = ARG[c.name]
        return (
          <div
            key={c.name}
            role="option"
            aria-selected={i === active}
            data-agent-slash={c.name}
            onMouseDown={(e) => {
              e.preventDefault()
              onPick(c.name)
            }}
            onMouseEnter={() => onHover(i)}
            className={cn(
              'flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1.5 text-sm',
              i === active && 'bg-accent text-accent-foreground',
            )}
          >
            <span className="font-mono">/{c.name}</span>
            {arg && (
              <span className="font-mono text-xs text-muted-foreground">
                {`<${t(arg)}>`}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">
              {t(DESC[c.name])}
            </span>
          </div>
        )
      })}
    </div>
  )
}
