import { useEffect, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { migrateQuickState } from '@/lib/style-migration'
import { getStyleMigrationRecord } from '@/server/functions/styles'

export const QUICK_STYLES_MIGRATED_KEY = '87studio-quick-styles-migrated'
const QUICK_STATE_KEY = '87studio-quick-generate'

/**
 * One-time conversion of the Quick Generate local state (old style-bundle
 * references → `parameters.style` / plain text) with the server's migration
 * record. The stored state is converted in localStorage itself (so leaving
 * the page before the record arrives loses nothing), then the marker is set,
 * then the page state is converted too while it is still mounted. No record
 * yet (server not migrated) → retried on the next load.
 *
 * Not handled: a second /generate tab still open with the old state keeps
 * it in memory and may write it back (rare; its next edit wins).
 */
export function useQuickStylesMigration<T>(
  setState: Dispatch<SetStateAction<T>>,
) {
  const started = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    if (started.current) return
    started.current = true
    try {
      if (localStorage.getItem(QUICK_STYLES_MIGRATED_KEY)) return
    } catch {
      return
    }
    void getStyleMigrationRecord()
      .then((record) => {
        if (!record) return
        try {
          // re-check: another tab may have done it meanwhile
          if (localStorage.getItem(QUICK_STYLES_MIGRATED_KEY)) return
          const raw = localStorage.getItem(QUICK_STATE_KEY)
          if (raw) {
            const { state, changed } = migrateQuickState(
              JSON.parse(raw),
              record,
            )
            if (changed) {
              localStorage.setItem(QUICK_STATE_KEY, JSON.stringify(state))
            }
          }
          localStorage.setItem(QUICK_STYLES_MIGRATED_KEY, '1')
        } catch {
          return
        }
        if (!mounted.current) return
        setState((prev) => {
          const { state, changed } = migrateQuickState(prev, record)
          return changed ? (state as T) : prev
        })
      })
      .catch(() => {
        /* offline / server error: try again next load */
      })
  }, [setState])
}
