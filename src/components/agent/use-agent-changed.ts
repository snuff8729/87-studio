/**
 * Run `onChange` when the agent changes data of one of `types` (window event
 * from the client channel). For views that hold fetched data in local state.
 */
import { useEffect, useRef } from 'react'
import type { ChangedTarget } from '@/lib/agent/types'
import { AGENT_CHANGED_EVENT } from '@/lib/agent/agent-change-log'

export function useAgentChanged(
  types: ReadonlyArray<ChangedTarget['type']>,
  onChange: (targets: Array<ChangedTarget>) => void,
): void {
  const cb = useRef(onChange)
  cb.current = onChange
  const key = types.join(',')
  useEffect(() => {
    const wanted = new Set(key.split(','))
    const handler = (e: Event) => {
      const targets =
        (e as CustomEvent<{ targets?: Array<ChangedTarget> }>).detail
          ?.targets ?? []
      const hit = targets.filter((t) => wanted.has(t.type))
      if (hit.length > 0) cb.current(hit)
    }
    window.addEventListener(AGENT_CHANGED_EVENT, handler)
    return () => window.removeEventListener(AGENT_CHANGED_EVENT, handler)
  }, [key])
}
