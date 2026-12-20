import { useEffect, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { migrateQuickState } from '@/lib/style-migration'
import { getStyleMigrationRecord } from '@/server/functions/styles'

export const QUICK_STYLES_MIGRATED_KEY = '87studio-quick-styles-migrated'

/**
 * One-time conversion of the Quick Generate local state (old style-bundle
 * references → `parameters.style` / plain text) with the server's migration
 * record. The marker key makes it run once; no record yet (server not
 * migrated) → retried on the next load.
 */
export function useQuickStylesMigration<T>(
  setState: Dispatch<SetStateAction<T>>,
) {
  const started = useRef(false)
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
          localStorage.setItem(QUICK_STYLES_MIGRATED_KEY, '1')
        } catch {
          return
        }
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
