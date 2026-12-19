import { useCallback, useEffect, useRef } from 'react'

/**
 * Debounced "latest wins" saver. The scheduled function runs after `delay` ms
 * of quiet, immediately on `flush()`, and on unmount (so switching selection
 * or leaving the page never loses an edit). `cancel()` drops it.
 */
export function useDebouncedSave(delay = 800) {
  const fnRef = useRef<(() => unknown) | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  /** Runs the pending save now; returns its result (await it before rereading). */
  const flush = useCallback((): unknown => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = undefined
    const fn = fnRef.current
    fnRef.current = null
    return fn?.()
  }, [])

  const schedule = useCallback(
    (fn: () => unknown) => {
      fnRef.current = fn
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(flush, delay)
    },
    [delay, flush],
  )

  const cancel = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = undefined
    fnRef.current = null
  }, [])

  const isPending = useCallback(() => fnRef.current !== null, [])

  useEffect(
    () => () => {
      void flush()
    },
    [flush],
  )

  // Tab close / background: don't lose a pending edit
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.removeEventListener('pagehide', flush)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [flush])

  return { schedule, flush, cancel, isPending }
}
