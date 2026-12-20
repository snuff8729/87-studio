/**
 * Composer toolbar controls (spec §9, §4.5): per-session model picker, effort
 * and mode. Before the first message there is no session: picks live in the
 * draft and are applied when it is created.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  AiBrain01Icon,
  ArrowDown01Icon,
  SecurityBlockIcon,
  SecurityCheckIcon,
  Shield01Icon,
  ShieldBlockchainIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { AgentEffort } from '@/lib/agent/options'
import type { AgentMode } from '@/lib/agent/modes'
import { AGENT_EFFORTS } from '@/lib/agent/options'
import { MODES } from '@/lib/agent/modes'
import { listAgentModels } from '@/server/functions/agent'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const CHIP =
  'inline-flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50'

export function ModelPicker({
  model,
  settingsModel,
  onChange,
  narrow,
  disabled,
}: {
  /** Own model (null = the settings model) */
  model: string | null
  settingsModel: string
  onChange: (model: string | null) => void
  narrow: boolean
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const { data: models = [], isFetching } = useQuery({
    queryKey: ['agent-models'],
    queryFn: () => listAgentModels({ data: {} }),
    enabled: open,
    staleTime: 60_000,
  })
  const effective = model ?? settingsModel
  const typed = search.trim()
  const pick = (m: string | null) => {
    onChange(m)
    setOpen(false)
    setSearch('')
  }
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (!v) setSearch('')
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${t('agent.toolbar.model')}: ${effective}`}
          title={`${t('agent.toolbar.model')}: ${effective}`}
          data-agent-model={effective}
          data-own={model != null || undefined}
          className={cn(CHIP, narrow ? 'max-w-28' : 'max-w-48')}
        >
          <span className="truncate">
            {effective || t('agent.toolbar.model')}
          </span>
          <HugeiconsIcon icon={ArrowDown01Icon} className="size-3 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="w-72 gap-0 p-0"
        data-agent-model-picker
      >
        <Command>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={t('agent.toolbar.modelSearch')}
            data-agent-model-search
          />
          <CommandList>
            <CommandEmpty>
              {isFetching
                ? t('agent.toolbar.loadingModels')
                : t('agent.toolbar.noModels')}
            </CommandEmpty>
            {typed && !models.includes(typed) && typed !== settingsModel && (
              <CommandGroup>
                <CommandItem
                  value={`use:${typed}`}
                  onSelect={() => pick(typed)}
                  data-agent-model-use
                >
                  {t('agent.toolbar.useModel', { name: typed })}
                </CommandItem>
              </CommandGroup>
            )}
            {settingsModel && (
              <CommandGroup heading={t('agent.toolbar.settingsModel')}>
                <CommandItem
                  value={`settings:${settingsModel}`}
                  onSelect={() => pick(null)}
                  data-agent-model-settings
                >
                  <span className="min-w-0 flex-1 truncate">
                    {settingsModel}
                  </span>
                  {model == null && (
                    <HugeiconsIcon icon={Tick02Icon} className="size-4" />
                  )}
                </CommandItem>
              </CommandGroup>
            )}
            {models.length > 0 && (
              <CommandGroup heading={t('agent.toolbar.models')}>
                {models.map((m) => (
                  <CommandItem
                    key={m}
                    value={m}
                    onSelect={() => pick(m)}
                    data-agent-model-option={m}
                  >
                    <span className="min-w-0 flex-1 truncate">{m}</span>
                    {model === m && (
                      <HugeiconsIcon icon={Tick02Icon} className="size-4" />
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

export function EffortPicker({
  effort,
  onChange,
  narrow,
  disabled,
}: {
  effort: AgentEffort | null
  onChange: (effort: AgentEffort | null) => void
  narrow: boolean
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const key = effort ?? 'default'
  const value = t(`agent.toolbar.effortValue.${key}`)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={t('agent.toolbar.effortLabel', { v: value })}
          title={t('agent.toolbar.effortLabel', { v: value })}
          data-agent-effort={key}
          className={CHIP}
        >
          {narrow ? (
            <>
              <HugeiconsIcon icon={AiBrain01Icon} className="size-3.5" />
              <span>{t(`agent.toolbar.effortShort.${key}`)}</span>
            </>
          ) : (
            <span className="truncate">
              {t('agent.toolbar.effortLabel', { v: value })}
            </span>
          )}
          <HugeiconsIcon icon={ArrowDown01Icon} className="size-3 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-60">
        <DropdownMenuLabel className="font-normal text-muted-foreground">
          {t('agent.toolbar.effortHint')}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={key}
          onValueChange={(v) =>
            onChange(v === 'default' ? null : (v as AgentEffort))
          }
        >
          {(['default', ...AGENT_EFFORTS] as const).map((e) => (
            <DropdownMenuRadioItem
              key={e}
              value={e}
              data-agent-effort-option={e}
            >
              {t(`agent.toolbar.effortValue.${e}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Shield tiers (Paseo): plan = shield with dots … auto = shield-off in the warning colour. */
export const MODE_ICON: Record<AgentMode, typeof Shield01Icon> = {
  plan: ShieldBlockchainIcon,
  'confirm-all': Shield01Icon,
  'confirm-risky': SecurityCheckIcon,
  auto: SecurityBlockIcon,
}

/** Warning colour for auto (hard to pick by accident). */
export const modeTone = (m: AgentMode) => (m === 'auto' ? 'text-amber-400' : '')

export function ModePicker({
  mode,
  onChange,
  narrow,
  disabled,
}: {
  /** Effective mode (own or the settings default) */
  mode: AgentMode
  onChange: (mode: AgentMode) => void
  narrow: boolean
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const label = t(`agent.mode.${mode}.label`)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={t('agent.toolbar.modeLabel', { v: label })}
          title={`${t('agent.toolbar.modeLabel', { v: label })} · ${t('agent.toolbar.modeShortcut')}`}
          data-agent-mode={mode}
          className={cn(
            CHIP,
            modeTone(mode),
            mode === 'auto' && 'hover:text-amber-300',
          )}
        >
          <HugeiconsIcon icon={MODE_ICON[mode]} className="size-3.5 shrink-0" />
          {!narrow && <span className="truncate">{label}</span>}
          <HugeiconsIcon icon={ArrowDown01Icon} className="size-3 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="top"
        className="w-64"
        data-agent-mode-menu
      >
        <DropdownMenuLabel className="font-normal text-muted-foreground">
          {t('agent.toolbar.modeHint')}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(v) => onChange(v as AgentMode)}
        >
          {MODES.map((m) => (
            <DropdownMenuRadioItem
              key={m}
              value={m}
              data-agent-mode-option={m}
              className="items-start"
            >
              <HugeiconsIcon
                icon={MODE_ICON[m]}
                className={cn('mt-0.5 size-4 shrink-0', modeTone(m))}
              />
              <span className="flex min-w-0 flex-col">
                <span className={modeTone(m)}>
                  {t(`agent.mode.${m}.label`)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t(`agent.mode.${m}.hint`)}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
