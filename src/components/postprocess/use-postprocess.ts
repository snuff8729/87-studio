import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { AssetPostprocessConfig } from '@/lib/postprocess'
import {
  getPostprocessConfigs,
  getQuickPostprocess,
  saveQuickPostprocess,
} from '@/server/functions/postprocess'
import { DEFAULT_POSTPROCESS_CONFIG } from '@/lib/postprocess'

const PostprocessConfigContext = createContext<
  AssetPostprocessConfig | undefined
>(undefined)

export function PostprocessConfigProvider({
  config,
  children,
}: {
  config: AssetPostprocessConfig
  children: ReactNode
}) {
  return createElement(
    PostprocessConfigContext.Provider,
    { value: config },
    children,
  )
}

export function useScopedPostprocessConfig(
  explicit?: AssetPostprocessConfig,
): AssetPostprocessConfig | undefined {
  const ctx = useContext(PostprocessConfigContext)
  return explicit ?? ctx
}

export const POSTPROCESS_CONFIGS_KEY = ['postprocess', 'configs'] as const
export const QUICK_POSTPROCESS_KEY = ['postprocess', 'quick'] as const

export function usePostprocessConfigs() {
  return useQuery({
    queryKey: POSTPROCESS_CONFIGS_KEY,
    queryFn: () => getPostprocessConfigs(),
    staleTime: 30_000,
  })
}

export function useQuickPostprocess() {
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: QUICK_POSTPROCESS_KEY,
    queryFn: () => getQuickPostprocess(),
    staleTime: 30_000,
  })
  const mutation = useMutation({
    mutationFn: (config: AssetPostprocessConfig) =>
      saveQuickPostprocess({ data: config }),
    onSuccess: (saved) => {
      qc.setQueryData(QUICK_POSTPROCESS_KEY, saved)
      void qc.invalidateQueries({ queryKey: POSTPROCESS_CONFIGS_KEY })
    },
  })
  return {
    config: query.data ?? DEFAULT_POSTPROCESS_CONFIG,
    isLoading: query.isLoading,
    save: mutation.mutateAsync,
    isSaving: mutation.isPending,
  }
}

// ── Client view preferences (localStorage, per design-rules §13) ─────────────

const SHOW_ORIGINAL_KEY = '87studio-postprocess-original'
const PREVIEW_BG_KEY = '87studio-postprocess-bg'
export type PreviewBgMode = 'checker' | 'dark' | 'light'

const listeners = new Set<() => void>()
function notify() {
  for (const fn of listeners) fn()
}
function subscribe(cb: () => void) {
  listeners.add(cb)
  const onStorage = (e: StorageEvent) => {
    if (e.key === SHOW_ORIGINAL_KEY || e.key === PREVIEW_BG_KEY) cb()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(cb)
    window.removeEventListener('storage', onStorage)
  }
}

function readShowOriginal(): boolean {
  if (typeof window === 'undefined') return false
  return localStorage.getItem(SHOW_ORIGINAL_KEY) === '1'
}

export function useShowOriginal(): [boolean, (next: boolean) => void] {
  const value = useSyncExternalStore(
    subscribe,
    readShowOriginal,
    () => false,
  )
  const setValue = useCallback((next: boolean) => {
    if (typeof window === 'undefined') return
    localStorage.setItem(SHOW_ORIGINAL_KEY, next ? '1' : '0')
    notify()
  }, [])
  return [value, setValue]
}

function readPreviewBg(): PreviewBgMode {
  if (typeof window === 'undefined') return 'checker'
  const v = localStorage.getItem(PREVIEW_BG_KEY)
  if (v === 'dark' || v === 'light' || v === 'checker') return v
  return 'checker'
}

export function usePreviewBg(): [PreviewBgMode, (next: PreviewBgMode) => void] {
  const value = useSyncExternalStore<PreviewBgMode>(
    subscribe,
    readPreviewBg,
    () => 'checker',
  )
  const setValue = useCallback((next: PreviewBgMode) => {
    if (typeof window === 'undefined') return
    localStorage.setItem(PREVIEW_BG_KEY, next)
    notify()
  }, [])
  return [value, setValue]
}

export function previewBgClass(mode: PreviewBgMode): string {
  if (mode === 'light') return 'bg-zinc-200'
  if (mode === 'dark') return 'bg-zinc-950'
  return 'bg-checkerboard'
}
