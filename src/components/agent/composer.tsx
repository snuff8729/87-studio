/**
 * Agent input (spec §4.6): autosizing textarea (Enter sends, Shift+Enter =
 * newline), slash menu, 📎 attachments (current screen / gallery / upload,
 * paste & drop), queued messages panel, context ring, Send / Stop.
 * Before sending: flush open editors, report the fresh screen, attach it.
 */
import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  ArrowUp02Icon,
  Attachment01Icon,
  ComputerIcon,
  Image01Icon,
  StopIcon,
  Upload01Icon,
} from '@hugeicons/core-free-icons'
import { useAgent } from './agent-provider'
import { isConfigured, useAgentSettings } from './use-agent-settings'
import { useSessionActions } from './use-session-actions'
import { reportScreenNow, useClientScreen } from './screen-reporter'
import { AttachmentTray } from './attachment-tray'
import { SlashMenu } from './slash-menu'
import { QueuedPanel } from './queued-panel'
import { useRequestUndoAll } from './undo-all'
import { ContextRing } from './context-ring'
import { GalleryPickerDialog } from './gallery-picker-dialog'
import { EffortPicker, ModePicker, ModelPicker } from './composer-toolbar'
import type { AgentEffort } from '@/lib/agent/options'
import type { AgentMode } from '@/lib/agent/modes'
import type { Attachment } from '@/lib/agent/types'
import type { SlashCommandName } from '@/lib/agent/slash'
import { DEFAULT_MODE, nextMode, parseModeArg } from '@/lib/agent/modes'
import { filterSlash, parseSlash } from '@/lib/agent/slash'
import { flushAll } from '@/lib/global-flush'
import {
  compactAgentSession,
  sendAgentMessage,
  setAgentSessionOptions,
  stopAgentTurn,
  uploadAgentAttachment,
} from '@/server/functions/agent'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const MAX_IMAGES = 8
const MAX_HEIGHT = 176 // ~8 lines
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp']

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error ?? new Error('read failed'))
    r.readAsDataURL(file)
  })
}

const imageCount = (list: Array<Attachment>) =>
  list.filter((a) => a.type !== 'screen').length

export function Composer() {
  const { t, locale } = useTranslation()
  const qc = useQueryClient()
  const {
    draft,
    setDraft,
    resetDraft,
    activeSessionId,
    setActiveSessionId,
    session,
  } = useAgent()
  const actions = useSessionActions()
  const { data: settings } = useAgentSettings()
  const configured = isConfigured(settings)
  const clientScreen = useClientScreen()
  const textRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [slashIdx, setSlashIdx] = useState(0)
  const [dragOver, setDragOver] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 480))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const liveSession = activeSessionId != null ? session : null
  const running = liveSession?.status === 'running'
  const text = draft.text
  const slashList = text.startsWith('/') ? filterSlash(text) : []
  const showScreen =
    draft.screen === 'on' || (draft.screen === 'auto' && !!settings?.autoScreen)
  const screenChip = showScreen ? clientScreen : null

  useEffect(() => setSlashIdx(0), [slashList.length])

  // Autosize
  useEffect(() => {
    const el = textRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  const setText = (v: string) => setDraft((d) => ({ ...d, text: v }))

  function addAttachments(list: Array<Attachment>) {
    setDraft((d) => {
      const room = MAX_IMAGES - imageCount(d.attachments)
      if (list.length > room) toast.info(t('agent.composer.maxImages'))
      return { ...d, attachments: [...d.attachments, ...list.slice(0, room)] }
    })
  }

  async function uploadFiles(files: Array<File>) {
    const images = files.filter((f) => IMAGE_TYPES.includes(f.type))
    if (images.length === 0) return
    let sid = activeSessionId
    for (const f of images) {
      setUploading((n) => n + 1)
      try {
        const dataBase64 = await readBase64(f)
        const r = await uploadAgentAttachment({
          data: { sessionId: sid, dataBase64, mime: f.type },
        })
        if (r.sessionId !== sid) {
          if (sid == null) applyDraftOptions(r.sessionId)
          sid = r.sessionId
          setActiveSessionId(sid)
          void qc.invalidateQueries({ queryKey: ['agent-sessions'] })
        }
        addAttachments([
          { type: 'upload', path: r.path, width: r.width, height: r.height },
        ])
      } catch {
        toast.error(t('agent.composer.uploadFailed'))
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  // ── model / effort (spec §9): the session's, or the draft's before it exists ──
  const ownModel =
    activeSessionId != null
      ? (liveSession?.model ?? null)
      : (draft.model ?? null)
  const effort =
    activeSessionId != null
      ? (liveSession?.effort ?? null)
      : (draft.effort ?? null)
  const ownMode =
    activeSessionId != null ? (liveSession?.mode ?? null) : (draft.mode ?? null)
  const mode: AgentMode = ownMode ?? settings?.defaultMode ?? DEFAULT_MODE

  function setOptions(opts: {
    model?: string | null
    effort?: AgentEffort | null
    mode?: AgentMode | null
  }) {
    if (activeSessionId == null) {
      setDraft((d) => ({ ...d, ...opts }))
      return
    }
    setAgentSessionOptions({ data: { sessionId: activeSessionId, ...opts } })
      .then(() => qc.invalidateQueries({ queryKey: ['agent-sessions'] }))
      .catch(() => toast.error(t('agent.actionFailed')))
  }

  /** A session was just created (upload): give it the picks made so far. */
  function applyDraftOptions(sessionId: number) {
    if (
      draft.model === undefined &&
      draft.effort === undefined &&
      draft.mode === undefined
    )
      return
    const opts = { model: draft.model, effort: draft.effort, mode: draft.mode }
    setDraft((d) => ({
      ...d,
      model: undefined,
      effort: undefined,
      mode: undefined,
    }))
    void setAgentSessionOptions({ data: { sessionId, ...opts } }).catch(() =>
      toast.error(t('agent.actionFailed')),
    )
  }

  const requestUndoAll = useRequestUndoAll()
  /** `/undo`: undo every change of this session (confirm dialog). */
  function onUndoAll() {
    requestUndoAll(activeSessionId)
  }

  async function runSlash(cmd: SlashCommandName, arg: string) {
    switch (cmd) {
      case 'mode': {
        const m = parseModeArg(arg)
        if (!m) {
          toast.info(t('agent.slash.modeNeedsArg'))
          return
        }
        setOptions({ mode: m })
        setText('')
        return
      }
      case 'undo':
        setText('')
        onUndoAll()
        return
      case 'new':
        actions.startNew()
        break
      case 'clear':
        if (activeSessionId != null)
          await actions.archive(activeSessionId, true)
        actions.startNew()
        break
      case 'rename':
        if (!arg) {
          toast.info(t('agent.slash.renameNeedsName'))
          return
        }
        if (activeSessionId == null) {
          toast.info(t('agent.slash.noSession'))
          return
        }
        await actions.rename(activeSessionId, arg)
        setText('')
        return
      case 'compact': {
        if (activeSessionId == null) {
          toast.info(t('agent.slash.noSession'))
          return
        }
        if (running) {
          toast.info(t('agent.slash.busy'))
          return
        }
        setText('')
        const r = await compactAgentSession({
          data: { sessionId: activeSessionId, instruction: arg || undefined },
        })
        if (!r.ok) toast.info(t('agent.slash.nothingToCompact'))
        return
      }
    }
  }

  async function submit() {
    if (sending) return
    const value = draft.text.trim()
    const slash = parseSlash(value)
    if (slash) {
      await runSlash(slash.cmd, slash.arg)
      return
    }
    if (!configured) return
    if (!value && imageCount(draft.attachments) === 0) return
    setSending(true)
    try {
      await flushAll()
      const screenNow = await reportScreenNow()
      const attachments: Array<Attachment> = []
      if (showScreen && screenNow)
        attachments.push({ type: 'screen', screen: screenNow })
      attachments.push(...draft.attachments)
      const r = await sendAgentMessage({
        data: {
          sessionId: activeSessionId,
          text: value,
          attachments,
          locale,
          ...(activeSessionId == null && {
            model: draft.model,
            effort: draft.effort,
            mode: draft.mode,
          }),
        },
      })
      resetDraft()
      if (r.sessionId !== activeSessionId) setActiveSessionId(r.sessionId)
      void qc.invalidateQueries({ queryKey: ['agent-sessions'] })
    } catch {
      toast.error(t('agent.composer.sendFailed'))
    } finally {
      setSending(false)
      textRef.current?.focus()
    }
  }

  function pickSlash(name: SlashCommandName) {
    const needsArg = name === 'compact' || name === 'rename' || name === 'mode'
    if (needsArg) {
      setText(`/${name} `)
      textRef.current?.focus()
    } else {
      void runSlash(name, '').then(() => setText(''))
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return
    if (slashList.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const d = e.key === 'ArrowDown' ? 1 : -1
        setSlashIdx((i) => (i + d + slashList.length) % slashList.length)
        return
      }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        e.preventDefault()
        pickSlash(slashList[Math.min(slashIdx, slashList.length - 1)].name)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submit()
    }
  }

  const canSend =
    !sending &&
    uploading === 0 &&
    (text.trim() !== '' || imageCount(draft.attachments) > 0) &&
    (configured || text.trim().startsWith('/'))

  return (
    <div
      ref={rootRef}
      className="shrink-0 px-3 pt-1 pb-3"
      data-agent-composer
      onKeyDown={(e) => {
        // Ctrl/Cmd+Shift+M cycles the mode while the composer has focus
        if (
          e.key.toLowerCase() === 'm' &&
          (e.ctrlKey || e.metaKey) &&
          e.shiftKey &&
          !e.altKey &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault()
          e.stopPropagation()
          if (configured) setOptions({ mode: nextMode(mode) })
        }
      }}
    >
      {liveSession && (
        <QueuedPanel sessionId={liveSession.id} queued={liveSession.queued} />
      )}
      {slashList.length > 0 && (
        <SlashMenu
          commands={slashList}
          active={slashIdx}
          onPick={pickSlash}
          onHover={setSlashIdx}
        />
      )}
      <div
        className={cn(
          'rounded-xl border bg-background/60 transition-colors focus-within:border-ring',
          dragOver && 'border-primary bg-primary/5',
        )}
        onDragOver={(e) => {
          if ([...e.dataTransfer.types].includes('Files')) {
            e.preventDefault()
            setDragOver(true)
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false)
          const files = [...e.dataTransfer.files]
          if (files.length) {
            e.preventDefault()
            void uploadFiles(files)
          }
        }}
      >
        <AttachmentTray
          screen={screenChip}
          onRemoveScreen={() => setDraft((d) => ({ ...d, screen: 'off' }))}
          attachments={draft.attachments}
          onRemove={(i) =>
            setDraft((d) => ({
              ...d,
              attachments: d.attachments.filter((_, k) => k !== i),
            }))
          }
        />
        <textarea
          ref={textRef}
          value={text}
          rows={1}
          disabled={!configured}
          placeholder={
            configured
              ? t('agent.composer.placeholder')
              : t('agent.composer.disabled')
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const files = [...e.clipboardData.files]
            if (files.some((f) => IMAGE_TYPES.includes(f.type))) {
              e.preventDefault()
              void uploadFiles(files)
            }
          }}
          data-agent-input
          className="block max-h-44 min-h-10 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1 px-1.5 pb-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t('agent.composer.attach')}
                title={t('agent.composer.attach')}
                disabled={!configured}
                data-agent-attach
                className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <HugeiconsIcon icon={Attachment01Icon} className="size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-48">
              <DropdownMenuItem
                onSelect={() => setDraft((d) => ({ ...d, screen: 'on' }))}
                data-agent-attach-screen
              >
                <HugeiconsIcon icon={ComputerIcon} />
                {t('agent.composer.attachScreen')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setPickerOpen(true)}
                data-agent-attach-gallery
              >
                <HugeiconsIcon icon={Image01Icon} />
                {t('agent.composer.fromGallery')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => fileRef.current?.click()}
                data-agent-attach-upload
              >
                <HugeiconsIcon icon={Upload01Icon} />
                {t('agent.composer.upload')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <input
            ref={fileRef}
            type="file"
            accept={IMAGE_TYPES.join(',')}
            multiple
            hidden
            data-agent-file
            onChange={(e) => {
              const files = [...(e.target.files ?? [])]
              e.target.value = ''
              void uploadFiles(files)
            }}
          />
          <ModelPicker
            model={ownModel}
            settingsModel={settings?.model ?? ''}
            onChange={(model) => setOptions({ model })}
            narrow={narrow}
            disabled={!configured}
          />
          <EffortPicker
            effort={effort}
            onChange={(e) => setOptions({ effort: e })}
            narrow={narrow}
            disabled={!configured}
          />
          <ModePicker
            mode={mode}
            onChange={(m) => setOptions({ mode: m })}
            narrow={narrow}
            disabled={!configured}
          />
          {uploading > 0 && (
            <span className="size-3 animate-spin rounded-full border border-muted-foreground/40 border-t-muted-foreground" />
          )}
          <span className="flex-1" />
          {liveSession && settings && (
            <ContextRing
              used={liveSession.contextTokens}
              max={settings.contextTokens}
              compactDisabled={running}
              onCompact={() => void runSlash('compact', '')}
            />
          )}
          {running && (
            <button
              type="button"
              aria-label={t('agent.composer.stop')}
              title={t('agent.composer.stop')}
              data-agent-stop
              onClick={() =>
                void stopAgentTurn({ data: { sessionId: liveSession.id } })
              }
              className="grid size-7 place-items-center rounded-md bg-foreground text-background hover:opacity-90"
            >
              <HugeiconsIcon icon={StopIcon} className="size-3.5" />
            </button>
          )}
          {(!running || text.trim() !== '') && (
            <button
              type="button"
              aria-label={t('agent.composer.send')}
              title={t('agent.composer.send')}
              disabled={!canSend}
              data-agent-send
              onClick={() => void submit()}
              className="grid size-7 place-items-center rounded-md bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40"
            >
              <HugeiconsIcon icon={ArrowUp02Icon} className="size-4" />
            </button>
          )}
        </div>
      </div>
      <GalleryPickerDialog
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        max={Math.max(0, MAX_IMAGES - imageCount(draft.attachments))}
        onPick={(ids) =>
          addAttachments(ids.map((imageId) => ({ type: 'image', imageId })))
        }
      />
    </div>
  )
}
