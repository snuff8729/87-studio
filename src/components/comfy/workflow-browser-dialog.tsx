import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowDown01Icon,
  ArrowRight01Icon,
  File01Icon,
  Folder01Icon,
  InformationCircleIcon,
  Loading03Icon,
} from '@hugeicons/core-free-icons'
import { COMFY_STATUS_KEY, COMFY_WORKFLOWS_KEY, issueLines } from './use-comfy'
import { IssueList } from './workflow-status-badge'
import type { RegisterResult, WorkflowTreeItem } from '@/server/functions/comfy'
import {
  listComfyWorkflowTree,
  registerComfyWorkflow,
} from '@/server/functions/comfy'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

interface FolderNode {
  name: string
  path: string
  folders: Array<FolderNode>
  files: Array<WorkflowTreeItem>
}

function buildTree(items: ReadonlyArray<WorkflowTreeItem>): FolderNode {
  const root: FolderNode = { name: '', path: '', folders: [], files: [] }
  for (const item of items) {
    const parts = item.path.split('/')
    let node = root
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/')
      let next = node.folders.find((f) => f.path === p)
      if (!next) {
        next = { name: parts[i], path: p, folders: [], files: [] }
        node.folders.push(next)
      }
      node = next
    }
    node.files.push(item)
  }
  const sort = (n: FolderNode) => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name))
    n.files.sort((a, b) => a.path.localeCompare(b.path))
    n.folders.forEach(sort)
  }
  sort(root)
  return root
}

function fileBaseName(item: WorkflowTreeItem): string {
  const last = item.path.split('/').pop() ?? item.path
  return last.replace(/\.json$/i, '')
}

/**
 * "＋ 등록" (spec §2.1/§2.3): the ComfyUI `user/default/workflows` tree with
 * a pre-check per file. Picking a file checks it; ok → registered, problems
 * → reasons + "그래도 등록" / Cancel. Files without an id (saved before the
 * 87 extension) and id copies can't be registered at all.
 */
export function WorkflowBrowserDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const tree = useQuery({
    queryKey: ['comfy-workflow-tree'],
    queryFn: () => listComfyWorkflowTree(),
    enabled: open,
    staleTime: 0,
    refetchOnMount: 'always',
  })
  const root = useMemo(() => buildTree(tree.data ?? []), [tree.data])
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [result, setResult] = useState<RegisterResult | null>(null)

  function close(next: boolean) {
    if (!next) setResult(null)
    onOpenChange(next)
  }

  async function register(path: string, force = false) {
    setBusyPath(path)
    try {
      const r = await registerComfyWorkflow({ data: { path, force } })
      if (r.id != null && !r.blocked) {
        // ok with warnings (missing values): registered, warnings listed
        const warnings =
          r.status === 'ok' ? issueLines(r.issues, t).map((l) => `· ${l}`) : []
        const lines = [
          ...warnings,
          ...(warnings.length ? [t('comfy.warnHint')] : []),
          ...(r.uncontrolledSeeds > 0
            ? [t('comfy.uncontrolledSeeds', { count: r.uncontrolledSeeds })]
            : []),
        ]
        const description = lines.length ? (
          <div data-comfy-register-toast className="space-y-0.5">
            {lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        ) : undefined
        if (warnings.length)
          toast.warning(t('comfy.browser.registeredToast', { name: r.name }), {
            description,
          })
        else
          toast.success(t('comfy.browser.registeredToast', { name: r.name }), {
            description,
          })
        void qc.invalidateQueries({ queryKey: COMFY_STATUS_KEY })
        void qc.invalidateQueries({ queryKey: COMFY_WORKFLOWS_KEY })
        close(false)
      } else {
        setResult(r)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      toast.error(
        msg.includes('NO_COMFY_DIR')
          ? t('comfy.workflowsNeedDir')
          : t('comfy.browser.registerFailed'),
      )
    }
    setBusyPath(null)
  }

  function toggle(path: string) {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  function renderFolder(node: FolderNode, depth: number) {
    return (
      <>
        {node.folders.map((f) => {
          const isOpen = !collapsed.has(f.path)
          return (
            <li key={`d:${f.path}`}>
              <button
                type="button"
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-2 text-left text-sm text-muted-foreground hover:bg-secondary/60 md:py-1.5"
                style={{ paddingLeft: 8 + depth * 16 }}
                onClick={() => toggle(f.path)}
                aria-expanded={isOpen}
                data-wf-folder={f.path}
              >
                <HugeiconsIcon
                  icon={isOpen ? ArrowDown01Icon : ArrowRight01Icon}
                  className="size-3.5 shrink-0"
                />
                <HugeiconsIcon
                  icon={Folder01Icon}
                  className="size-4 shrink-0"
                />
                <span className="truncate">{f.name}</span>
              </button>
              {isOpen && <ul>{renderFolder(f, depth + 1)}</ul>}
            </li>
          )
        })}
        {node.files.map((item) => {
          const registered = item.registeredId != null
          const busy = busyPath === item.path
          const selected = result?.path === item.path
          return (
            <li key={`f:${item.path}`}>
              <button
                type="button"
                disabled={registered || busyPath !== null}
                onClick={() => register(item.path)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-secondary/60 disabled:cursor-default disabled:hover:bg-transparent md:py-1.5',
                  selected && 'bg-primary/10 ring-1 ring-primary/30',
                )}
                style={{ paddingLeft: 8 + depth * 16 + 20 }}
                title={item.path}
                data-testid="comfy-wf-file"
                data-path={item.path}
                data-has87={item.has87 ? '1' : '0'}
                data-registered={registered ? '1' : '0'}
                data-duplicate={item.duplicate ? '1' : '0'}
              >
                <HugeiconsIcon
                  icon={busy ? Loading03Icon : File01Icon}
                  className={cn(
                    'size-4 shrink-0 text-muted-foreground',
                    busy && 'animate-spin',
                  )}
                />
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    registered && 'text-muted-foreground',
                  )}
                >
                  {fileBaseName(item)}
                </span>
                <span className="flex shrink-0 items-center gap-1.5 text-[11px]">
                  {item.duplicate && (
                    <span className="text-amber-400">
                      {t('comfy.browser.duplicate')}
                    </span>
                  )}
                  {registered ? (
                    <span className="text-muted-foreground">
                      {t('comfy.browser.registered')}
                    </span>
                  ) : item.has87 ? (
                    <span className="text-emerald-400">
                      {t('comfy.browser.has87')}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      {t('comfy.browser.no87')}
                    </span>
                  )}
                </span>
              </button>
            </li>
          )
        })}
      </>
    )
  }

  const empty = tree.data && tree.data.length === 0

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-xl" data-testid="comfy-wf-browser">
        <DialogHeader>
          <DialogTitle>{t('comfy.browser.title')}</DialogTitle>
          <DialogDescription>{t('comfy.browser.desc')}</DialogDescription>
        </DialogHeader>
        <ScrollArea className="h-[min(50vh,420px)] rounded-md border">
          {tree.isLoading && (
            <div className="flex justify-center py-8">
              <HugeiconsIcon
                icon={Loading03Icon}
                className="size-5 animate-spin text-muted-foreground"
              />
            </div>
          )}
          {tree.isError && (
            <p className="px-3 py-8 text-center text-xs text-destructive">
              {t('comfy.browser.loadFailed')}
            </p>
          )}
          {empty && (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">
              {t('comfy.browser.empty')}
            </p>
          )}
          <ul className="p-1">{renderFolder(root, 0)}</ul>
        </ScrollArea>

        {result && <RegisterProblem result={result} />}

        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            {t('common.cancel')}
          </Button>
          {result?.blocked === 'needsForce' && (
            <Button
              disabled={busyPath !== null}
              onClick={() => register(result.path, true)}
              data-comfy-force
            >
              {t('comfy.browser.force')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RegisterProblem({ result }: { result: RegisterResult }) {
  const { t } = useTranslation()
  // no id because the file has no 87 nodes at all: saving again won't help,
  // the reason is the missing node (issue list)
  const no87 = result.blocked === 'noId' && result.status === 'no87'
  const needsSave = result.blocked === 'noId' && !no87
  const hint = no87
    ? null
    : needsSave
      ? t('comfy.browser.noIdHint')
      : result.blocked === 'duplicate'
        ? t('comfy.browser.duplicateHint')
        : result.blocked === 'noFile'
          ? t('comfy.browser.noFile')
          : t('comfy.browser.forceHint')
  return (
    <div
      className="min-w-0 space-y-1.5 rounded-md border border-amber-400/30 bg-amber-400/5 px-3 py-2"
      data-comfy-register-problem={result.blocked ?? ''}
    >
      <div className="text-sm font-medium">
        {needsSave
          ? t('comfy.issue.needsSave')
          : t('comfy.browser.problems', { name: result.name })}
      </div>
      {!needsSave && result.blocked !== 'duplicate' && (
        <IssueList issues={result.issues} />
      )}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {result.uncontrolledSeeds > 0 && result.blocked === 'needsForce' && (
        <p className="flex items-start gap-1 text-xs text-muted-foreground">
          <HugeiconsIcon
            icon={InformationCircleIcon}
            className="mt-px size-3.5 shrink-0"
          />
          {t('comfy.uncontrolledSeeds', { count: result.uncontrolledSeeds })}
        </p>
      )}
    </div>
  )
}
