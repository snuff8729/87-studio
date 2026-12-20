/**
 * Settings › Agent (spec §4.7): base URL, API key (masked), model (+ server
 * suggestions), context size, vision / expand thinking / auto screen, extra
 * instructions, [Test connection]. Text fields save on blur, switches at once.
 */
import { useEffect, useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import { Tick02Icon, ViewIcon, ViewOffIcon } from '@hugeicons/core-free-icons'
import { AGENT_SETTINGS_KEY, useAgentSettings } from './use-agent-settings'
import type { ReactNode } from 'react'
import type { AgentSettingsInput } from '@/server/functions/agent'
import type { TranslationKeys } from '@/lib/i18n'
import type { AgentMode } from '@/lib/agent/modes'
import {
  listAgentModels,
  saveAgentSettings,
  testAgentConnection,
} from '@/server/functions/agent'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { MODES } from '@/lib/agent/modes'
import { Textarea } from '@/components/ui/textarea'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const ERROR_KEY: Record<string, TranslationKeys> = {
  network: 'agent.notice.network',
  auth: 'agent.notice.auth',
  'not-found': 'agent.notice.notFound',
  context: 'agent.notice.context',
  'no-tools': 'agent.notice.noTools',
  other: 'agent.notice.other',
  'not-configured': 'agent.notice.notConfigured',
}

function Row({
  label,
  hint,
  htmlFor,
  children,
  inline,
}: {
  label: ReactNode
  hint?: ReactNode
  htmlFor?: string
  children: ReactNode
  inline?: boolean
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 py-3 first:pt-0 last:pb-0 [&:not(:first-child)]:border-t',
        inline && 'sm:flex-row sm:items-center sm:justify-between sm:gap-6',
      )}
    >
      <div className="min-w-0">
        <Label htmlFor={htmlFor} className="text-sm font-medium">
          {label}
        </Label>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  )
}

type TestResult = { ok: true; toolCalls: boolean } | { ok: false; text: string }

export function AgentSettingsCard({ id }: { id: string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const listId = useId()
  const { data: s } = useAgentSettings()
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [model, setModel] = useState('')
  const [ctx, setCtx] = useState('')
  const [extra, setExtra] = useState('')
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<TestResult | null>(null)

  // One effect per field: a refetch after saving one field must not clobber
  // another field the user is still typing in.
  const sBase = s?.baseUrl
  const sModel = s?.model
  const sCtx = s?.contextTokens
  const sExtra = s?.extraInstructions
  useEffect(() => {
    if (sBase !== undefined) setBaseUrl(sBase)
  }, [sBase])
  useEffect(() => {
    if (sModel !== undefined) setModel(sModel)
  }, [sModel])
  useEffect(() => {
    if (sCtx !== undefined) setCtx(String(sCtx))
  }, [sCtx])
  useEffect(() => {
    if (sExtra !== undefined) setExtra(sExtra)
  }, [sExtra])

  const models = useQuery({
    queryKey: ['agent-models', baseUrl.trim()],
    queryFn: () =>
      listAgentModels({
        data: { baseUrl: baseUrl.trim(), apiKey: apiKey.trim() || undefined },
      }),
    enabled: baseUrl.trim() !== '',
    staleTime: 60_000,
    retry: false,
  })

  async function save(patch: AgentSettingsInput, quiet = true) {
    try {
      await saveAgentSettings({ data: patch })
      await qc.invalidateQueries({ queryKey: AGENT_SETTINGS_KEY })
      if (!quiet) toast.success(t('agent.settings.saved'))
    } catch {
      toast.error(t('agent.settings.saveFailed'))
    }
  }

  async function runTest() {
    setTesting(true)
    setTest(null)
    try {
      const r = await testAgentConnection({
        data: {
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() || undefined,
          model: model.trim(),
        },
      })
      if (r.ok) setTest({ ok: true, toolCalls: r.toolCalls })
      else {
        const key = r.error ? ERROR_KEY[r.error] : undefined
        const sentence = key
          ? t(key, { detail: r.message || baseUrl })
          : r.message || t('agent.notice.other')
        setTest({
          ok: false,
          text:
            r.message && key && r.error !== 'network'
              ? `${sentence} — ${r.message}`
              : sentence,
        })
      }
    } catch {
      setTest({ ok: false, text: t('agent.notice.other') })
    } finally {
      setTesting(false)
    }
  }

  const keyBadge =
    test?.ok === true
      ? { label: t('agent.settings.keyConnected'), variant: 'default' as const }
      : s?.hasKey
        ? { label: t('agent.settings.keySet'), variant: 'secondary' as const }
        : { label: t('agent.settings.keyNotSet'), variant: 'outline' as const }

  return (
    <section id={id} className="scroll-mt-28" data-agent-settings>
      <Card>
        <CardHeader>
          <CardTitle>{t('agent.settings.section')}</CardTitle>
          <CardDescription>{t('agent.settings.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          {!s ? (
            <Skeleton className="h-40 w-full" />
          ) : (
            <>
              <Row
                label={t('agent.settings.baseUrl')}
                hint={t('agent.settings.baseUrlHint')}
                htmlFor="agent-base-url"
              >
                <Input
                  id="agent-base-url"
                  data-agent-setting="baseUrl"
                  value={baseUrl}
                  placeholder="http://127.0.0.1:11434/v1"
                  autoComplete="off"
                  onChange={(e) => setBaseUrl(e.target.value)}
                  onBlur={() => {
                    if (baseUrl.trim() !== s.baseUrl) void save({ baseUrl })
                  }}
                />
              </Row>
              <Row
                label={
                  <span className="flex items-center gap-2">
                    {t('agent.settings.apiKey')}
                    <Badge
                      variant={keyBadge.variant}
                      className="gap-1"
                      data-agent-key-status
                    >
                      {test?.ok && (
                        <HugeiconsIcon icon={Tick02Icon} className="size-3" />
                      )}
                      {keyBadge.label}
                    </Badge>
                  </span>
                }
                hint={t('agent.settings.apiKeyHint')}
                htmlFor="agent-api-key"
              >
                <div className="flex gap-2">
                  <Input
                    id="agent-api-key"
                    data-agent-setting="apiKey"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    value={apiKey}
                    placeholder={
                      s.hasKey
                        ? t('agent.settings.keySaved', { last: s.keyPreview })
                        : ''
                    }
                    onChange={(e) => setApiKey(e.target.value)}
                    onBlur={() => {
                      if (apiKey.trim()) {
                        void save({ apiKey }).then(() => setApiKey(''))
                      }
                    }}
                    className="min-w-0 flex-1"
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={
                      showKey
                        ? t('agent.settings.hideKey')
                        : t('agent.settings.showKey')
                    }
                    title={
                      showKey
                        ? t('agent.settings.hideKey')
                        : t('agent.settings.showKey')
                    }
                  >
                    <HugeiconsIcon
                      icon={showKey ? ViewOffIcon : ViewIcon}
                      className="size-4"
                    />
                  </Button>
                  {s.hasKey && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setApiKey('')
                        setTest(null)
                        void save({ apiKey: '' })
                      }}
                      data-agent-clear-key
                    >
                      {t('agent.settings.clearKey')}
                    </Button>
                  )}
                </div>
              </Row>
              <Row
                label={t('agent.settings.model')}
                hint={t('agent.settings.modelHint')}
                htmlFor="agent-model"
              >
                <Input
                  id="agent-model"
                  data-agent-setting="model"
                  list={listId}
                  value={model}
                  autoComplete="off"
                  onChange={(e) => setModel(e.target.value)}
                  onBlur={() => {
                    if (model.trim() !== s.model) void save({ model })
                  }}
                />
                <datalist id={listId}>
                  {(models.data ?? []).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Row>
              <Row
                label={t('agent.settings.contextTokens')}
                hint={t('agent.settings.contextHint')}
                htmlFor="agent-context"
                inline
              >
                <Input
                  id="agent-context"
                  data-agent-setting="contextTokens"
                  type="number"
                  min={1000}
                  step={1000}
                  value={ctx}
                  onChange={(e) => setCtx(e.target.value)}
                  onBlur={() => {
                    const n = Number(ctx)
                    if (Number.isFinite(n) && n !== s.contextTokens)
                      void save({ contextTokens: n })
                  }}
                  className="w-36"
                />
              </Row>
              <Row
                label={t('agent.settings.defaultMode')}
                hint={t('agent.settings.defaultModeHint')}
                htmlFor="agent-default-mode"
                inline
              >
                <Select
                  value={s.defaultMode}
                  onValueChange={(v) =>
                    void save({ defaultMode: v as AgentMode })
                  }
                >
                  <SelectTrigger
                    id="agent-default-mode"
                    data-agent-setting="defaultMode"
                    className="w-48"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MODES.map((m) => (
                      <SelectItem key={m} value={m} data-agent-mode-default={m}>
                        {t(`agent.mode.${m}.label`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Row>
              {(
                [
                  [
                    'vision',
                    'agent.settings.vision',
                    'agent.settings.visionHint',
                  ],
                  ['expandReasoning', 'agent.settings.expandReasoning', null],
                  [
                    'autoScreen',
                    'agent.settings.autoScreen',
                    'agent.settings.autoScreenHint',
                  ],
                ] as const
              ).map(([key, label, hint]) => (
                <Row
                  key={key}
                  label={t(label)}
                  hint={hint ? t(hint) : undefined}
                  htmlFor={`agent-${key}`}
                  inline
                >
                  <Switch
                    id={`agent-${key}`}
                    data-agent-setting={key}
                    checked={s[key]}
                    onCheckedChange={(v) => void save({ [key]: v })}
                  />
                </Row>
              ))}
              <Row
                label={t('agent.settings.extra')}
                hint={t('agent.settings.extraHint')}
                htmlFor="agent-extra"
              >
                <Textarea
                  id="agent-extra"
                  data-agent-setting="extraInstructions"
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  onBlur={() => {
                    if (extra !== s.extraInstructions)
                      void save({ extraInstructions: extra })
                  }}
                  className="min-h-20 text-sm"
                />
              </Row>
              <div className="flex flex-wrap items-center gap-3 border-t pt-3">
                <Button
                  variant="outline"
                  onClick={() => void runTest()}
                  disabled={testing || !baseUrl.trim() || !model.trim()}
                  data-agent-test
                >
                  {testing
                    ? t('agent.settings.testing')
                    : t('agent.settings.test')}
                </Button>
                {test && (
                  <p
                    data-agent-test-result={
                      test.ok
                        ? test.toolCalls
                          ? 'tools'
                          : 'no-tools'
                        : 'error'
                    }
                    className={cn(
                      'min-w-0 flex-1 text-sm break-words',
                      test.ok
                        ? test.toolCalls
                          ? 'text-foreground'
                          : 'text-amber-400'
                        : 'text-destructive',
                    )}
                  >
                    {test.ok
                      ? test.toolCalls
                        ? t('agent.settings.testOkTools')
                        : t('agent.settings.testOkNoTools')
                      : test.text}
                  </p>
                )}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
