/**
 * Desktop floating agent window (spec §4.1): drag the title bar, resize from
 * the bottom-right corner, clamp to the viewport, double-click = default
 * place/size, minimize to the title bar. Non-modal; while a Radix modal is
 * open it portals into the dialog content. Rect saved in `87studio-agent-window`.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { HugeiconsIcon } from '@hugeicons/react'
import {
  AiChat02Icon,
  Cancel01Icon,
  MinusSignIcon,
  SquareIcon,
} from '@hugeicons/core-free-icons'
import { readStoredWindow, useAgent, writeStoredWindow } from './agent-provider'
import { AgentBody, AgentTitleControls } from './agent-body'
import { useModalHost } from './use-modal-host'
import type { WindowRect } from '@/lib/floating-window'
import { clampRect, defaultRect, toRect } from '@/lib/floating-window'
import { useTranslation } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const MIN = { w: 420, h: 360 }
const DEFAULT = { w: 760, h: 680 }
const TITLE_H = 40

function loadRect(): WindowRect {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const saved = toRect(readStoredWindow().rect)
  return saved
    ? clampRect(saved, vw, vh, MIN)
    : defaultRect(vw, vh, DEFAULT, MIN)
}

function TitleButton({
  label,
  onClick,
  icon,
  ...rest
}: {
  label: string
  onClick: () => void
  icon: typeof Cancel01Icon
} & Record<`data-${string}`, string | boolean>) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      {...rest}
    >
      <HugeiconsIcon icon={icon} className="size-4" />
    </button>
  )
}

export function AgentWindow() {
  const { t } = useTranslation()
  const { close, minimized, setMinimized } = useAgent()
  const [rect, setRect] = useState<WindowRect>(loadRect)
  const rectRef = useRef(rect)
  rectRef.current = rect
  const drag = useRef<{
    mode: 'move' | 'resize'
    startX: number
    startY: number
    start: WindowRect
  } | null>(null)
  const modalHost = useModalHost(true)
  const host = modalHost ?? document.body
  const [origin, setOrigin] = useState({ x: 0, y: 0 })
  const ref = useRef<HTMLDivElement>(null)

  // A host with a transform shifts fixed children: measure where 0,0 lands
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const prevLeft = node.style.left
    const prevTop = node.style.top
    node.style.left = '0px'
    node.style.top = '0px'
    const r = node.getBoundingClientRect()
    node.style.left = prevLeft
    node.style.top = prevTop
    setOrigin((o) =>
      Math.abs(o.x - r.left) < 0.5 && Math.abs(o.y - r.top) < 0.5
        ? o
        : { x: r.left, y: r.top },
    )
  }, [host])

  useEffect(() => {
    function onResize() {
      setRect((r) => clampRect(r, window.innerWidth, window.innerHeight, MIN))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const begin = useCallback(
    (mode: 'move' | 'resize') => (e: React.PointerEvent) => {
      if (e.button !== 0) return
      // React bubbles events from portaled children (the title-bar menus)
      // here: only drag when the pointer is really on the bar/handle, or the
      // pointer capture swallows the menu item's click.
      if (!(e.currentTarget as HTMLElement).contains(e.target as Node)) return
      if ((e.target as HTMLElement).closest('button,input,[role="combobox"]'))
        return
      e.preventDefault()
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      drag.current = {
        mode,
        startX: e.clientX,
        startY: e.clientY,
        start: rectRef.current,
      }
    },
    [],
  )

  const move = useCallback((e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.startX
    const dy = e.clientY - d.startY
    const next =
      d.mode === 'move'
        ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy }
        : { ...d.start, w: d.start.w + dx, h: d.start.h + dy }
    setRect(clampRect(next, window.innerWidth, window.innerHeight, MIN))
  }, [])

  const end = useCallback(() => {
    if (!drag.current) return
    drag.current = null
    writeStoredWindow({ rect: rectRef.current })
  }, [])

  function reset(e: React.MouseEvent) {
    if (!e.currentTarget.contains(e.target as Node)) return
    if ((e.target as HTMLElement).closest('button,input,[role="combobox"]'))
      return
    const r = defaultRect(window.innerWidth, window.innerHeight, DEFAULT, MIN)
    writeStoredWindow({ rect: r })
    setRect(r)
  }

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={t('agent.title')}
      data-agent-root
      data-agent-window
      data-minimized={minimized || undefined}
      className="fixed z-50 flex flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-2xl"
      style={{
        left: rect.x - origin.x,
        top: rect.y - origin.y,
        width: rect.w,
        height: minimized ? TITLE_H : rect.h,
      }}
    >
      <div
        data-agent-titlebar
        title={t('agent.resetHint')}
        className={cn(
          'flex shrink-0 cursor-grab touch-none items-center gap-2 bg-muted/40 px-3 select-none active:cursor-grabbing',
          !minimized && 'border-b',
        )}
        style={{ height: TITLE_H }}
        onPointerDown={begin('move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onDoubleClick={reset}
      >
        <HugeiconsIcon
          icon={AiChat02Icon}
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="shrink-0 text-sm font-medium">{t('agent.title')}</span>
        <AgentTitleControls compact={rect.w < 720} />
        <TitleButton
          label={minimized ? t('agent.restoreWindow') : t('agent.minimize')}
          icon={minimized ? SquareIcon : MinusSignIcon}
          onClick={() => setMinimized(!minimized)}
          data-agent-minimize
        />
        <TitleButton
          label={t('agent.close')}
          icon={Cancel01Icon}
          onClick={close}
          data-agent-close
        />
      </div>
      {!minimized && <AgentBody wide={rect.w >= 720} />}
      {!minimized && (
        <div
          data-agent-resize
          className="absolute right-0 bottom-0 z-10 size-4 cursor-nwse-resize touch-none"
          onPointerDown={begin('resize')}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        >
          <svg viewBox="0 0 16 16" className="size-4 text-muted-foreground/60">
            <path
              d="M14 6 6 14M14 10l-4 4M14 2 2 14"
              stroke="currentColor"
              strokeWidth="1.2"
              fill="none"
            />
          </svg>
        </div>
      )}
    </div>,
    host,
  )
}
