import { useEffect, useState } from 'react'

const MODAL_CONTENT = [
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
  '[data-slot="sheet-content"]',
].join(',')

/** The top-most open modal's content that is not the agent's own dialog. */
function findHost(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>(MODAL_CONTENT)]
  for (let i = all.length - 1; i >= 0; i--) {
    const el = all[i]
    if (el.closest('[data-agent-root],[data-agent-dialog]')) continue
    return el
  }
  return null
}

/**
 * While a Radix modal is open, the agent window portals into its content so
 * it stays usable above the dialog (like Tag Search). Null = <body>.
 */
export function useModalHost(enabled: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!enabled) {
      setHost(null)
      return
    }
    let raf = 0
    const check = () => {
      raf = 0
      const next = findHost()
      setHost((prev) => (prev === next ? prev : next))
    }
    check()
    const mo = new MutationObserver(() => {
      if (!raf) raf = requestAnimationFrame(check)
    })
    mo.observe(document.body, { childList: true, subtree: true })
    return () => {
      mo.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [enabled])
  return host
}
