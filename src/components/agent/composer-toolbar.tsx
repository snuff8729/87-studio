/**
 * Composer toolbar controls (spec §9): per-session model picker, effort and
 * the (phase 1: read-only) mode indicator. Before the first message there is
 * no session: picks live in the draft and are applied when it is created.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  AiBrain01Icon,
  ArrowDown01Icon,
  Shield01Icon,
  Tick02Icon,
} from '@hugeicons/core-free-icons'
import type { AgentEffort } from '@/lib/agent/options'
import { AGENT_EFFORTS } from '@/lib/agent/options'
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
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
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

/** Phase 1 is read-only: a disabled indicator where the mode picker will go. */
export function ModeIndicator({ narrow }: { narrow: boolean }) {
  const { t } = useTranslation()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          aria-disabled
          aria-label={`${t('agent.toolbar.readOnly')} — ${t('agent.toolbar.readOnlyHint')}`}
          data-agent-mode="read-only"
          className={cn(
            CHIP,
            'cursor-default opacity-60 hover:bg-transparent hover:text-muted-foreground',
          )}
        >
          <HugeiconsIcon icon={Shield01Icon} className="size-3.5 shrink-0" />
          {!narrow && <span>{t('agent.toolbar.readOnly')}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" data-agent-mode-tooltip>
        {t('agent.toolbar.readOnlyHint')}
      </TooltipContent>
    </Tooltip>
  )
}
