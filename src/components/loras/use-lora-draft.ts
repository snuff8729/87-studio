import { useEffect, useRef, useState } from 'react'
import { usePendingSave } from '@/components/workspace/pending-saves'

const SAVE_DELAY_MS = 800

/**
 * Local copy of a server-backed value with a debounced save (800ms), flushed
 * by the pending-saves registry (Generate), on unmount and on tab hide.
 * Server updates replace the local copy unless an edit is waiting.
 * Mount with a `key` per target (scene / character) so edits never move.
 */
export function useDraftSave<T>(
  server: T,
  save: (value: T) => Promise<unknown>,
  /** Same server value check (avoid resetting on identical data) */
  serialize: (v: T) => string = (v) => JSON.stringify(v),
): [T, (next: T) => void] {
  const [local, setLocal] = useState(server)
  const localRef = useRef(server)
  const dirtyRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const chainRef = useRef<Promise<unknown>>(Promise.resolve())
  const saveRef = useRef(save)
  saveRef.current = save

  const serverKey = serialize(server)
  useEffect(() => {
    if (dirtyRef.current) return
    localRef.current = server
    setLocal(server)
  }, [serverKey])

  function flush(): Promise<void> {
    clearTimeout(timerRef.current)
    if (!dirtyRef.current) return chainRef.current.then(() => {})
    dirtyRef.current = false
    const value = localRef.current
    chainRef.current = chainRef.current
      .catch(() => {})
      .then(() => saveRef.current(value))
    return chainRef.current.then(() => {})
  }
  const flushRef = useRef(flush)
  flushRef.current = flush

  usePendingSave({ flush: () => flushRef.current() })

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void flushRef.current()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      void flushRef.current()
    }
  }, [])

  function update(next: T) {
    localRef.current = next
    dirtyRef.current = true
    setLocal(next)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => void flushRef.current(), SAVE_DELAY_MS)
  }

  return [local, update]
}
