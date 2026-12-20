/**
 * App-wide agent state (spec §4.1): window open/minimized, active session,
 * display mode, composer draft and the live stream of the active session.
 * Mounted once in `__root.tsx` (inside BreadcrumbProvider so the screen
 * reporter can read the breadcrumb). Ctrl/Cmd+Shift+L toggles the window.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ScreenReporter } from './screen-reporter'
import { AgentWindow } from './agent-window'
import { AgentSheet } from './agent-sheet'
import { useAgentStream } from './use-agent-stream'
import { UndoAllDialog } from './undo-all'
import { ClientChannel } from './client-channel'
import type { AgentItem, AgentSessionRow, Attachment } from '@/lib/agent/types'
import type { TimelineMode } from '@/lib/agent/timeline'
import type { AgentEffort } from '@/lib/agent/options'
import type { AgentMode } from '@/lib/agent/modes'
import { useIsMobile } from '@/hooks/use-mobile'
import { markAgentSessionSeen } from '@/server/functions/agent'

export const AGENT_WINDOW_KEY = '87studio-agent-window'
export const AGENT_SESSION_KEY = '87studio-agent-session'
export const AGENT_DISPLAY_KEY = '87studio-agent-display'
export const AGENT_LIST_KEY = '87studio-agent-list'

export interface AgentDraft {
  text: string
  attachments: Array<Attachment>
  /** Current-screen chip: auto = follow the setting, on = added via 📎, off = removed (✕) */
  screen: 'auto' | 'on' | 'off'
  /** Model / effort / mode picked before a session exists (undefined = not picked) */
  model?: string | null
  effort?: AgentEffort | null
  mode?: AgentMode | null
}

const EMPTY_DRAFT: AgentDraft = { text: '', attachments: [], screen: 'auto' }

interface AgentContextValue {
  open: boolean
  minimized: boolean
  toggle: () => void
  openAgent: (opts?: { sessionId?: number | null }) => void
  close: () => void
  setMinimized: (v: boolean) => void
  activeSessionId: number | null
  setActiveSessionId: (id: number | null) => void
  /** Side session list shown (wide window) */
  listOpen: boolean
  setListOpen: (v: boolean) => void
  display: TimelineMode
  setDisplay: (m: TimelineMode) => void
  draft: AgentDraft
  setDraft: (fn: (d: AgentDraft) => AgentDraft) => void
  resetDraft: () => void
  /** Live timeline of the active session (while the window is open) */
  items: Array<AgentItem>
  session: AgentSessionRow | null
  /** Saved timeline scroll offset per session (survives remounts) */
  scrollMemo: React.MutableRefObject<Map<number, number>>
}

const AgentContext = createContext<AgentContextValue | null>(null)

export function useAgent(): AgentContextValue {
  const ctx = useContext(AgentContext)
  if (!ctx) throw new Error('useAgent must be used within AgentProvider')
  return ctx
}

/** Optional access (sidebar renders outside in tests/storybook-like cases). */
export function useAgentOptional(): AgentContextValue | null {
  return useContext(AgentContext)
}

export function isAgentShortcut(e: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}): boolean {
  return (
    e.key.toLowerCase() === 'l' &&
    (e.ctrlKey || e.metaKey) &&
    e.shiftKey &&
    !e.altKey
  )
}

interface StoredWindow {
  rect?: unknown
  open?: boolean
  minimized?: boolean
}

export function readStoredWindow(): StoredWindow {
  try {
    const v = JSON.parse(localStorage.getItem(AGENT_WINDOW_KEY) ?? '{}')
    return v && typeof v === 'object' ? (v as StoredWindow) : {}
  } catch {
    return {}
  }
}

export function writeStoredWindow(patch: StoredWindow) {
  try {
    localStorage.setItem(
      AGENT_WINDOW_KEY,
      JSON.stringify({ ...readStoredWindow(), ...patch }),
    )
  } catch {
    /* ignore */
  }
}

function readDisplay(): TimelineMode {
  try {
    const v = localStorage.getItem(AGENT_DISPLAY_KEY)
    if (v === 'full' || v === 'tools' || v === 'turns') return v
  } catch {
    /* ignore */
  }
  return 'tools'
}

function readSessionId(): number | null {
  try {
    const n = Number(localStorage.getItem(AGENT_SESSION_KEY))
    return Number.isInteger(n) && n > 0 ? n : null
  } catch {
    return null
  }
}

export function AgentProvider({ children }: { children: React.ReactNode }) {
  const isMobile = useIsMobile()
  const qc = useQueryClient()
  const [ready, setReady] = useState(false)
  const [open, setOpen] = useState(false)
  const [minimized, setMinimizedState] = useState(false)
  const [activeSessionId, setActiveState] = useState<number | null>(null)
  const [display, setDisplayState] = useState<TimelineMode>('tools')
  const [listOpen, setListOpenState] = useState(true)
  const [draft, setDraftState] = useState<AgentDraft>(EMPTY_DRAFT)
  const scrollMemo = useRef(new Map<number, number>())

  // Restore after mount (no SSR mismatch)
  useEffect(() => {
    const w = readStoredWindow()
    setOpen(!!w.open)
    setMinimizedState(!!w.minimized)
    setActiveState(readSessionId())
    setDisplayState(readDisplay())
    try {
      setListOpenState(localStorage.getItem(AGENT_LIST_KEY) !== '0')
    } catch {
      /* ignore */
    }
    setReady(true)
  }, [])

  const setOpenPersist = useCallback((v: boolean) => {
    setOpen(v)
    writeStoredWindow({ open: v })
  }, [])

  const setMinimized = useCallback((v: boolean) => {
    setMinimizedState(v)
    writeStoredWindow({ minimized: v })
  }, [])

  const setActiveSessionId = useCallback((id: number | null) => {
    setActiveState(id)
    try {
      if (id == null) localStorage.removeItem(AGENT_SESSION_KEY)
      else localStorage.setItem(AGENT_SESSION_KEY, String(id))
    } catch {
      /* ignore */
    }
  }, [])

  const setDisplay = useCallback((m: TimelineMode) => {
    setDisplayState(m)
    try {
      localStorage.setItem(AGENT_DISPLAY_KEY, m)
    } catch {
      /* ignore */
    }
  }, [])

  const setListOpen = useCallback((v: boolean) => {
    setListOpenState(v)
    try {
      localStorage.setItem(AGENT_LIST_KEY, v ? '1' : '0')
    } catch {
      /* ignore */
    }
  }, [])

  const openRef = useRef(open)
  openRef.current = open

  const toggle = useCallback(() => {
    const next = !openRef.current
    setOpenPersist(next)
    if (next) setMinimized(false)
  }, [setOpenPersist, setMinimized])

  const openAgent = useCallback(
    (opts?: { sessionId?: number | null }) => {
      if (opts && 'sessionId' in opts)
        setActiveSessionId(opts.sessionId ?? null)
      setOpenPersist(true)
      setMinimized(false)
    },
    [setActiveSessionId, setOpenPersist, setMinimized],
  )

  const close = useCallback(() => setOpenPersist(false), [setOpenPersist])

  const setDraft = useCallback(
    (fn: (d: AgentDraft) => AgentDraft) => setDraftState(fn),
    [],
  )
  const resetDraft = useCallback(() => setDraftState(EMPTY_DRAFT), [])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!isAgentShortcut(e) || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      toggle()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [toggle])

  const visible = ready && open
  const { items, session } = useAgentStream(visible ? activeSessionId : null)

  // Seen: the open (not minimized) window shows the active session
  const seenSig =
    session && visible && !minimized && session.status !== 'running'
      ? `${session.id}:${session.lastActivityAt}`
      : null
  useEffect(() => {
    if (!seenSig || !session) return
    if ((session.lastSeenAt ?? '') >= (session.lastActivityAt ?? '')) return
    const id = session.id
    markAgentSessionSeen({ data: { id } })
      .then(() => qc.invalidateQueries({ queryKey: ['agent-sessions'] }))
      .catch(() => {})
  }, [seenSig])

  const value = useMemo<AgentContextValue>(
    () => ({
      open: visible,
      minimized,
      toggle,
      openAgent,
      close,
      setMinimized,
      activeSessionId,
      setActiveSessionId,
      display,
      setDisplay,
      listOpen,
      setListOpen,
      draft,
      setDraft,
      resetDraft,
      items,
      session,
      scrollMemo,
    }),
    [
      visible,
      minimized,
      toggle,
      openAgent,
      close,
      setMinimized,
      activeSessionId,
      setActiveSessionId,
      display,
      setDisplay,
      listOpen,
      setListOpen,
      draft,
      setDraft,
      resetDraft,
      items,
      session,
    ],
  )

  return (
    <AgentContext.Provider value={value}>
      {children}
      <ScreenReporter />
      <UndoAllDialog />
      <ClientChannel />
      {visible && !isMobile && <AgentWindow />}
      {ready && isMobile && <AgentSheet />}
    </AgentContext.Provider>
  )
}
