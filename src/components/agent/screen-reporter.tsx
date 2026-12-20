/**
 * Tells the server what the user is looking at (spec §6.5): route, breadcrumb
 * title, ids from the URL, gallery selection and (on /generate) the Quick
 * Generate state. Reported debounced on every change, even while the agent
 * window is closed; the composer reads the same value for its screen chip.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { useRouterState } from '@tanstack/react-router'
import {
  getAgentCharacterFocus,
  useAgentCharacterFocus,
  useAgentSelection,
} from './selection-store'
import type { JsonValue, QuickSummary, ScreenContext } from '@/lib/agent/types'
import { useBreadcrumbItems } from '@/components/layout/breadcrumb-context'
import { getActiveNavItem } from '@/components/layout/nav-items'
import { useTranslation } from '@/lib/i18n'
import { screenFromLocation } from '@/lib/agent/screen'
import { reportScreen } from '@/server/functions/agent'

const QUICK_KEY = '87studio-quick-generate'
const REPORT_DEBOUNCE_MS = 500

let current: ScreenContext | null = null
const listeners = new Set<() => void>()

function setCurrent(s: ScreenContext) {
  current = s
  for (const l of listeners) l()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/** Latest screen context of this tab (null before the first render). */
export function useClientScreen(): ScreenContext | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
}

type Obj = { [k: string]: JsonValue }

/** Quick Generate state (localStorage) → summary for the agent. */
export function readQuickSummary(): QuickSummary | undefined {
  try {
    const raw = localStorage.getItem(QUICK_KEY)
    if (!raw) return undefined
    const s = JSON.parse(raw) as Obj
    const chars = Array.isArray(s.characters) ? s.characters : []
    const summary: QuickSummary & Obj = {
      prompt: typeof s.generalPrompt === 'string' ? s.generalPrompt : '',
      negative: typeof s.negativePrompt === 'string' ? s.negativePrompt : '',
      characters: chars.map((c) => {
        const o = (c && typeof c === 'object' ? c : {}) as Obj
        return {
          name: typeof o.name === 'string' ? o.name : '',
          prompt: typeof o.prompt === 'string' ? o.prompt : '',
          negative: typeof o.negative === 'string' ? o.negative : '',
          // Parts fields (read by preview_quick when present)
          ...(typeof o.libraryCharacterId === 'number' && {
            libraryCharacterId: o.libraryCharacterId,
          }),
          ...(Array.isArray(o.outfit) && { outfit: o.outfit }),
          ...(o.axisValues != null && { axisValues: o.axisValues }),
          ...(o.position != null && { position: o.position }),
          ...(Array.isArray(o.loras) &&
            o.loras.length > 0 && { loras: o.loras }),
        }
      }),
      parameters:
        s.parameters && typeof s.parameters === 'object'
          ? (s.parameters as Obj)
          : {},
      ...(s.globalAxisValues != null && {
        globalAxisValues: s.globalAxisValues,
      }),
      ...(typeof s.count === 'number' && { count: s.count }),
    }
    return summary
  } catch {
    return undefined
  }
}

let latestLocation: {
  pathname: string
  search: Record<string, unknown>
  title: string
  selected: Array<number>
} | null = null

/** Build the screen context now (fresh Quick state) — used right before sending. */
export function buildClientScreen(): ScreenContext | null {
  if (!latestLocation) return current
  const { pathname, search, title, selected } = latestLocation
  const s: ScreenContext = {
    ...screenFromLocation(pathname, search),
    title,
  }
  if (selected.length) s.selectedImageIds = selected
  const focus = getAgentCharacterFocus()
  if (focus && typeof focus.id === 'number' && s.projectId) {
    s.characterId = focus.id
    s.characterName = focus.name
  }
  if (pathname.startsWith('/generate')) {
    const q = readQuickSummary()
    if (q) s.quick = q
    if (focus && typeof focus.id === 'string')
      s.quickCharacterIndex = focus.index
  }
  return s
}

const TAB_ID_KEY = '87studio-tab-id'
let tabIdCache: string | null = null

/** This tab's id (sessionStorage, survives reloads of the same tab). */
export function getTabId(): string {
  if (tabIdCache) return tabIdCache
  let id: string | null = null
  try {
    id = sessionStorage.getItem(TAB_ID_KEY)
    if (!id) {
      id = crypto.randomUUID()
      sessionStorage.setItem(TAB_ID_KEY, id)
    }
  } catch {
    id ??= crypto.randomUUID()
  }
  tabIdCache = id
  return id
}

/**
 * A duplicated browser tab copied this tab's sessionStorage id (the client
 * channel said `duplicate`): take a new one for this page.
 */
export function renewTabId(): string {
  const id = crypto.randomUUID()
  try {
    sessionStorage.setItem(TAB_ID_KEY, id)
  } catch {
    /* private mode: memory only */
  }
  tabIdCache = id
  return id
}

let pageIdCache: string | null = null
/** This page load (a duplicated tab shares the tab id, never this). */
export function getPageId(): string {
  pageIdCache ??= crypto.randomUUID()
  return pageIdCache
}

/** Report the freshest screen context now; resolves with it. */
export async function reportScreenNow(): Promise<ScreenContext | null> {
  const s = buildClientScreen()
  if (!s) return null
  setCurrent(s)
  try {
    await reportScreen({ data: { ...s, tabId: getTabId() } })
  } catch {
    /* the server keeps the previous report */
  }
  return s
}

export function ScreenReporter() {
  const location = useRouterState({ select: (s) => s.location })
  const crumbs = useBreadcrumbItems()
  const selected = useAgentSelection()
  const focus = useAgentCharacterFocus()
  const focusKey = focus ? `${focus.id}:${focus.index}:${focus.name}` : ''
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { t } = useTranslation()
  const nav = getActiveNavItem(location.pathname)
  const title = crumbs
    ? crumbs.map((c) => c.label).join(' · ')
    : nav
      ? t(nav.key)
      : ''
  const searchKey = JSON.stringify(location.search)

  useEffect(() => {
    latestLocation = {
      pathname: location.pathname,
      search: JSON.parse(searchKey) as Record<string, unknown>,
      title,
      selected,
    }
    const s = buildClientScreen()
    if (s) setCurrent(s)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      void reportScreenNow()
    }, REPORT_DEBOUNCE_MS)
  }, [location.pathname, searchKey, title, selected, focusKey])

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  // The focused tab becomes the agent's target tab (client actions)
  useEffect(() => {
    const onFocus = () => {
      if (document.visibilityState === 'visible') void reportScreenNow()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [])
  return null
}
