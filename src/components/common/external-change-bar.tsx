/**
 * Editor protection for outside (agent) changes (spec §6.6, plan Task 9).
 *
 * - `useFieldFocus`: which editors are focused / typed into during this focus.
 * - `useServerSync`: runs `syncFields` whenever the server values change —
 *   clean or unfocused fields take the new value, a focused field the user is
 *   typing into keeps its text and is "held" (its autosave must wait) until
 *   [Load] or "keep mine".
 * - `ExternalChangeBar`: the one-line notice under a held editor.
 * - `useLocalStateListener`: re-read a localStorage key after an agent action
 *   in this tab (`87studio:local-state`) or another tab (`storage`).
 */
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FocusEvent } from 'react'
import type { SavedEcho } from '@/lib/agent/sync-draft'
import { Button } from '@/components/ui/button'
import { LOCAL_STATE_EVENT } from '@/lib/agent/client-actions'
import { dropStaleEchoes, sameValue, syncFields } from '@/lib/agent/sync-draft'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

export function ExternalChangeBar({
  onLoad,
  onKeep,
  className,
}: {
  onLoad: () => void
  onKeep?: () => void
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <div
      data-external-change
      role="status"
      className={cn(
        'flex items-center gap-1.5 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-xs',
        className,
      )}
    >
      <span className="min-w-0 flex-1 truncate">
        {t('agent.externalChange.message')}
      </span>
      <Button
        type="button"
        size="xs"
        variant="default"
        data-external-change-load
        className="h-6 px-2 text-xs"
        // keep the editor's focus state until the click lands
        onMouseDown={(e) => e.preventDefault()}
        onClick={onLoad}
      >
        {t('agent.externalChange.load')}
      </Button>
      {onKeep && (
        <button
          type="button"
          data-external-change-keep
          aria-label={t('agent.externalChange.keepMine')}
          title={t('agent.externalChange.keepMine')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onKeep}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-primary/15 hover:text-foreground"
        >
          <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
        </button>
      )}
    </div>
  )
}

export interface FieldFocus {
  /** Spread on the element wrapping a field's editor (React focus bubbles through portals). */
  bind: (field: string) => {
    onFocus: () => void
    onBlur: (e: FocusEvent) => void
  }
  isFocused: (field: string) => boolean
  /** Call from the change handler; marks "typed during this focus". */
  noteEdit: (field: string) => void
  isTyped: (field: string) => boolean
}

export function useFieldFocus(): FieldFocus {
  const focused = useRef(new Set<string>())
  const typed = useRef(new Set<string>())
  return useMemo(
    () => ({
      bind: (field: string) => ({
        onFocus: () => {
          focused.current.add(field)
        },
        onBlur: (e: FocusEvent) => {
          const next = e.relatedTarget as Node | null
          if (next && e.currentTarget.contains(next)) return
          focused.current.delete(field)
          typed.current.delete(field)
        },
      }),
      isFocused: (f) => focused.current.has(f),
      noteEdit: (f) => {
        if (focused.current.has(f)) typed.current.add(f)
      },
      isTyped: (f) => typed.current.has(f),
    }),
    [],
  )
}

export interface ServerSync<T extends object> {
  /** Fields held because of an outside change (show the bar, skip autosave). */
  conflicts: ReadonlySet<string>
  isHeld: (field: string) => boolean
  /** [Load]: take the server value. */
  load: (field: string) => void
  /** Keep the user's text (the caller saves it). */
  keep: (field: string) => void
  /** After a successful own save, so its echo is not an outside change. */
  noteSaved: (fields: Partial<T>) => void
  /** The server values the draft is synced with. */
  lastServer: () => T
}

/**
 * Follows `server` per field. `resetKey` change (another project/bundle…) =
 * start over (the caller re-seeds its draft). `applyDraft` writes adopted
 * values into the editor state, `dropPending` cancels their pending saves.
 */
export function useServerSync<T extends object>({
  server,
  resetKey,
  getDraft,
  applyDraft,
  dropPending,
  focus,
}: {
  server: T
  resetKey: unknown
  getDraft: () => T
  applyDraft: (fields: Partial<T>) => void
  dropPending?: (fields: Array<string>) => void
  focus?: FieldFocus
}): ServerSync<T> {
  const lastRef = useRef(server)
  const keyRef = useRef(resetKey)
  // Fields we saved whose refetch may still show the pre-save value
  const echoesRef = useRef<Map<string, SavedEcho>>(new Map())
  const [conflicts, setConflicts] = useState<ReadonlySet<string>>(new Set())
  const conflictsRef = useRef(conflicts)
  conflictsRef.current = conflicts
  const fns = useRef({ getDraft, applyDraft, dropPending, focus })
  fns.current = { getDraft, applyDraft, dropPending, focus }

  const serverJson = JSON.stringify(server)
  useEffect(() => {
    if (keyRef.current !== resetKey) {
      keyRef.current = resetKey
      lastRef.current = server
      echoesRef.current = new Map()
      if (conflictsRef.current.size > 0) setConflicts(new Set())
      return
    }
    const fresh = dropStaleEchoes(server, lastRef.current, echoesRef.current)
    echoesRef.current = fresh.echoes
    const incoming = fresh.server
    if (sameValue(incoming, lastRef.current)) return
    const { getDraft: get, applyDraft: apply, dropPending: drop } = fns.current
    const f = fns.current.focus
    const draft = get()
    const last = lastRef.current
    const r = syncFields({
      server: incoming,
      lastServer: last,
      draft,
      focused: (k) => f?.isFocused(k) ?? false,
      dirty: (k) =>
        !sameValue(
          (draft as Record<string, unknown>)[k],
          (last as Record<string, unknown>)[k],
        ) ||
        (f?.isTyped(k) ?? false),
    })
    lastRef.current = r.lastServer
    if (r.adopted.length > 0) {
      const patch: Record<string, unknown> = {}
      for (const k of r.adopted)
        patch[k] = (r.draft as Record<string, unknown>)[k]
      apply(patch as Partial<T>)
      drop?.(r.adopted)
    }
    if (r.conflicts.length > 0) drop?.(r.conflicts)
    const next = new Set(conflictsRef.current)
    for (const k of r.adopted) next.delete(k)
    // a held field whose server value now equals the draft is resolved
    const d = draft as Record<string, unknown>
    const sv = incoming as Record<string, unknown>
    for (const k of next) if (sameValue(d[k], sv[k])) next.delete(k)
    for (const k of r.conflicts) next.add(k)
    if (
      next.size !== conflictsRef.current.size ||
      [...next].some((k) => !conflictsRef.current.has(k))
    ) {
      setConflicts(next)
    }
  }, [serverJson, resetKey])

  const remove = useCallback((field: string) => {
    setConflicts((prev) => {
      if (!prev.has(field)) return prev
      const next = new Set(prev)
      next.delete(field)
      return next
    })
  }, [])

  return useMemo(
    () => ({
      conflicts,
      isHeld: (field) => conflictsRef.current.has(field),
      load: (field) => {
        const value = (lastRef.current as Record<string, unknown>)[field]
        conflictsRef.current = new Set(
          [...conflictsRef.current].filter((k) => k !== field),
        )
        remove(field)
        fns.current.dropPending?.([field])
        fns.current.applyDraft({ [field]: value } as Partial<T>)
      },
      keep: (field) => {
        conflictsRef.current = new Set(
          [...conflictsRef.current].filter((k) => k !== field),
        )
        remove(field)
      },
      noteSaved: (fields) => {
        const last = lastRef.current as Record<string, unknown>
        const echoes = new Map(echoesRef.current)
        for (const [k, v] of Object.entries(fields)) {
          if (!sameValue(last[k], v))
            echoes.set(k, { before: last[k], saved: v })
        }
        echoesRef.current = echoes
        lastRef.current = { ...lastRef.current, ...fields }
      },
      lastServer: () => lastRef.current,
    }),
    [conflicts, remove],
  )
}

/** Calls `onChange` when `key` was written by an agent action (this tab or another). */
export function useLocalStateListener(
  key: string | null,
  onChange: () => void,
) {
  const cb = useRef(onChange)
  cb.current = onChange
  useEffect(() => {
    if (!key) return
    const onLocal = (e: Event) => {
      if ((e as CustomEvent<{ key?: string }>).detail?.key === key) cb.current()
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) cb.current()
    }
    window.addEventListener(LOCAL_STATE_EVENT, onLocal)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(LOCAL_STATE_EVENT, onLocal)
      window.removeEventListener('storage', onStorage)
    }
  }, [key])
}
