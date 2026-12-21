import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  InformationCircleIcon,
  MoreHorizontalIcon,
} from '@hugeicons/core-free-icons'
import {
  COMFY_SAMPLERS_KEY,
  COMFY_SNAPREF_KEY,
  COMFY_STATUS_KEY,
  COMFY_WORKFLOWS_KEY,
  useComfyStatus,
} from './use-comfy'
import { IssueList, WorkflowStatusBadge } from './workflow-status-badge'
import { FolderBrowserDialog } from './folder-browser-dialog'
import { WorkflowBrowserDialog } from './workflow-browser-dialog'
import {
  installComfyNodes,
  setComfyConfig,
  unregisterComfyWorkflow,
} from '@/server/functions/comfy'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { ConfirmDialog } from '@/components/common/confirm-dialog'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

type Status = NonNullable<ReturnType<typeof useComfyStatus>['data']>
type Row = Status['workflows'][number]

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string
  htmlFor?: string
  hint?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5 py-3 first:pt-0 last:pb-0 [&:not(:first-child)]:border-t">
      <Label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
      </Label>
      {children}
      {hint}
    </div>
  )
}

/** Settings › ComfyUI (spec §2.1). Never blocks: offline / no folder is just a state. */
export function ComfySettingsCard({ id }: { id: string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const status = useComfyStatus()
  const s = status.data
  const [dir, setDir] = useState('')
  const [url, setUrl] = useState('')
  const [dirError, setDirError] = useState(false)
  const [urlError, setUrlError] = useState(false)
  const [browsing, setBrowsing] = useState(false)
  const [registering, setRegistering] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [unregistering, setUnregistering] = useState<Row | null>(null)

  // server values → inputs (after load and after each save/normalize)
  useEffect(() => {
    if (!s) return
    setDir(s.dir ?? '')
    setUrl(s.url)
  }, [s?.dir, s?.url]) // only server values (s itself changes on every refetch)

  function refresh() {
    void qc.invalidateQueries({ queryKey: COMFY_STATUS_KEY })
    void qc.invalidateQueries({ queryKey: COMFY_WORKFLOWS_KEY })
    void qc.invalidateQueries({ queryKey: COMFY_SAMPLERS_KEY })
    void qc.invalidateQueries({ queryKey: COMFY_SNAPREF_KEY })
  }

  async function saveDir(value: string) {
    if (value.trim() === (s?.dir ?? '')) {
      setDirError(false)
      return
    }
    try {
      const r = await setComfyConfig({ data: { dir: value } })
      setDirError(false)
      setDir(r.dir ?? '')
      toast.success(t('settings.saved'))
      refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (msg.includes('NOT_COMFY_DIR')) setDirError(true)
      else toast.error(t('settings.saveFailed'))
    }
  }

  async function saveUrl(value: string) {
    if (value.trim().replace(/\/+$/, '') === s?.url) {
      setUrlError(false)
      return
    }
    try {
      const r = await setComfyConfig({ data: { url: value } })
      setUrlError(false)
      setUrl(r.url)
      toast.success(t('settings.saved'))
      refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : ''
      if (msg.includes('BAD_URL')) setUrlError(true)
      else toast.error(t('settings.saveFailed'))
    }
  }

  async function install() {
    setInstalling(true)
    try {
      await installComfyNodes()
      toast.success(t('comfy.installed'))
      refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(
        msg.includes('NO_CUSTOM_NODES')
          ? t('comfy.errNoCustomNodes')
          : msg.includes('NO_COMFY_DIR')
            ? t('comfy.nodesNoDir')
            : t('comfy.installFailed'),
      )
    }
    setInstalling(false)
  }

  async function unregister(row: Row) {
    try {
      await unregisterComfyWorkflow({ data: { id: row.id } })
      toast.success(t('comfy.unregistered'))
      refresh()
    } catch {
      toast.error(t('settings.saveFailed'))
    }
  }

  const hasDir = !!s?.dir
  const nodes = s?.nodes
  const installedV = nodes?.installedVersion ?? null
  const nodeState: {
    text: string
    tone: string
    action: string
  } | null = !s
    ? null
    : !hasDir
      ? {
          text: t('comfy.nodesNoDir'),
          tone: 'text-muted-foreground',
          action: t('comfy.install'),
        }
      : installedV == null
        ? {
            text: t('comfy.nodesNotInstalled'),
            tone: 'text-muted-foreground',
            action: t('comfy.install'),
          }
        : installedV < (nodes?.bundledVersion ?? 0)
          ? {
              text: t('comfy.nodesUpdate', {
                from: installedV,
                to: nodes?.bundledVersion ?? 0,
              }),
              tone: 'text-amber-400',
              action: t('comfy.update'),
            }
          : s.connected && !nodes?.loaded
            ? {
                text: t('comfy.nodesNotLoaded'),
                tone: 'text-amber-400',
                action: t('comfy.reinstall'),
              }
            : {
                text: t('comfy.nodesInstalled', { version: installedV }),
                tone: 'text-emerald-400',
                action: t('comfy.reinstall'),
              }

  return (
    <section id={id} className="scroll-mt-28" data-comfy-card>
      <Card>
        <CardHeader>
          <CardTitle>{t('comfy.section')}</CardTitle>
          <CardDescription>{t('comfy.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Field
            label={t('comfy.dir')}
            htmlFor="comfy-dir"
            hint={
              dirError ? (
                <p className="text-xs text-destructive" data-comfy-dir-error>
                  {t('comfy.notComfyDir')}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {t('comfy.dirHint')}
                </p>
              )
            }
          >
            <div className="flex gap-2">
              <Input
                id="comfy-dir"
                data-testid="comfy-dir-input"
                value={dir}
                placeholder={t('comfy.dirPlaceholder')}
                aria-invalid={dirError || undefined}
                onChange={(e) => {
                  setDir(e.target.value)
                  setDirError(false)
                }}
                onBlur={(e) => saveDir(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                className="min-w-0 flex-1 font-mono text-xs"
                disabled={!s}
              />
              <Button
                variant="outline"
                onClick={() => setBrowsing(true)}
                data-testid="comfy-dir-browse"
                disabled={!s}
              >
                {t('comfy.browse')}
              </Button>
            </div>
          </Field>

          <Field
            label={t('comfy.url')}
            htmlFor="comfy-url"
            hint={
              urlError ? (
                <p className="text-xs text-destructive">{t('comfy.badUrl')}</p>
              ) : null
            }
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
              <Input
                id="comfy-url"
                data-testid="comfy-url-input"
                value={url}
                placeholder="http://127.0.0.1:8188"
                aria-invalid={urlError || undefined}
                onChange={(e) => {
                  setUrl(e.target.value)
                  setUrlError(false)
                }}
                onBlur={(e) => saveUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                className="min-w-0 font-mono text-xs sm:max-w-72"
                disabled={!s}
              />
              <span
                data-testid="comfy-conn"
                data-connected={s ? (s.connected ? '1' : '0') : undefined}
                className={cn(
                  'flex min-w-0 items-center gap-1.5 text-xs',
                  !s || status.isFetching
                    ? 'text-muted-foreground'
                    : s.connected
                      ? 'text-emerald-400'
                      : 'text-muted-foreground',
                )}
              >
                <span
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    s?.connected ? 'bg-emerald-400' : 'bg-muted-foreground/60',
                  )}
                />
                <span className="min-w-0">
                  {!s
                    ? t('comfy.checking')
                    : s.connected
                      ? s.version
                        ? t('comfy.connected', { version: s.version })
                        : t('comfy.connectedNoVersion')
                      : t('comfy.disconnected')}
                </span>
              </span>
            </div>
          </Field>

          <Field label={t('comfy.nodes')}>
            {nodeState ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className={cn('text-xs', nodeState.tone)}
                  data-comfy-nodes-state
                >
                  {nodeState.text}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={install}
                  disabled={!hasDir || installing}
                  data-testid="comfy-nodes-install"
                >
                  {installing ? t('comfy.installing') : nodeState.action}
                </Button>
              </div>
            ) : (
              <Skeleton className="h-8 w-full" />
            )}
          </Field>

          <Field label={t('comfy.snapRef.section')}>
            {!s ? (
              <Skeleton className="h-8 w-full" />
            ) : !s.connected || !s.snapRef ? (
              <p className="text-xs text-muted-foreground">
                {t('comfy.snapRef.offlineHint')}
              </p>
            ) : (
              <div
                className="flex flex-wrap items-center justify-between gap-2"
                data-comfy-snapref-state
              >
                <div className="space-y-0.5 text-xs">
                  <p
                    className={
                      s.snapRef.anima.installed
                        ? 'text-emerald-400'
                        : 'text-muted-foreground'
                    }
                  >
                    {s.snapRef.anima.installed
                      ? t('comfy.snapRef.animaInstalled', {
                          count: Object.keys(s.snapRef.anima.adapters).length,
                        })
                      : t('comfy.snapRef.animaNotInstalled')}
                  </p>
                  <p
                    className={
                      s.snapRef.moss.installed
                        ? 'text-emerald-400'
                        : 'text-muted-foreground'
                    }
                  >
                    {s.snapRef.moss.installed
                      ? `${t('comfy.snapRef.mossInstalled', {
                          count: s.snapRef.moss.adapters.length,
                        })} · ${
                          s.snapRef.moss.mattingReady
                            ? t('comfy.snapRef.mossMattingReady')
                            : t('comfy.snapRef.mossNoMatting')
                        }`
                      : t('comfy.snapRef.mossNotInstalled')}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline">
                  <a
                    href="https://github.com/ArcAnima/SnapRef"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('comfy.snapRef.installGuide')}
                  </a>
                </Button>
              </div>
            )}
          </Field>

          <div className="space-y-2 border-t pt-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                {t('comfy.workflows')}
                {s && s.workflows.length > 0 && (
                  <span className="ml-1.5 text-muted-foreground">
                    {s.workflows.length}
                  </span>
                )}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setRegistering(true)}
                disabled={!hasDir}
                data-testid="comfy-wf-register"
              >
                <HugeiconsIcon icon={Add01Icon} className="size-4" />
                {t('comfy.register')}
              </Button>
            </div>
            {!s ? (
              <Skeleton className="h-10 w-full" />
            ) : s.workflows.length === 0 ? (
              <p
                className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground"
                data-comfy-wf-empty
              >
                {hasDir ? t('comfy.noWorkflows') : t('comfy.workflowsNeedDir')}
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {s.workflows.map((w) => (
                  <WorkflowRow
                    key={w.id}
                    row={w}
                    onUnregister={() => setUnregistering(w)}
                  />
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>

      <FolderBrowserDialog
        open={browsing}
        onOpenChange={setBrowsing}
        initialPath={dir}
        onSelect={(p) => {
          setDir(p)
          void saveDir(p)
        }}
      />
      <WorkflowBrowserDialog open={registering} onOpenChange={setRegistering} />
      <ConfirmDialog
        open={unregistering !== null}
        onOpenChange={(o) => !o && setUnregistering(null)}
        title={t('comfy.unregisterTitle', { name: unregistering?.name ?? '' })}
        description={t('comfy.unregisterDesc')}
        actionLabel={t('comfy.unregister')}
        onConfirm={() =>
          unregistering ? unregister(unregistering) : undefined
        }
      />
    </section>
  )
}

function WorkflowRow({
  row,
  onUnregister,
}: {
  row: Row
  onUnregister: () => void
}) {
  const { t } = useTranslation()
  // ok + issues = warnings only (missing values): listed with a hint
  const warn = row.status === 'ok' && row.issues.length > 0
  const showIssues = warn || (row.status !== 'ok' && row.issues.length > 1)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <li
          className="flex items-start gap-2 px-3 py-2"
          data-testid="comfy-wf-row"
          data-workflow-id={row.id}
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-3">
              <span
                className="min-w-0 truncate text-sm sm:max-w-[55%]"
                title={row.path}
              >
                {row.name}
              </span>
              <WorkflowStatusBadge
                status={row.status}
                offline={row.offline}
                issues={row.issues}
                data-testid="comfy-wf-status"
              />
            </div>
            {showIssues && <IssueList issues={row.issues} warn={warn} />}
            {row.uncontrolledSeeds > 0 && (
              <p className="flex items-start gap-1 text-xs text-muted-foreground">
                <HugeiconsIcon
                  icon={InformationCircleIcon}
                  className="mt-px size-3.5 shrink-0"
                />
                {t('comfy.uncontrolledSeeds', {
                  count: row.uncontrolledSeeds,
                })}
              </p>
            )}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0"
                aria-label={t('comfy.moreActions')}
                title={t('comfy.moreActions')}
                data-comfy-wf-menu
              >
                <HugeiconsIcon icon={MoreHorizontalIcon} className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={onUnregister}>
                {t('comfy.unregister')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </li>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem variant="destructive" onSelect={onUnregister}>
          {t('comfy.unregister')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
