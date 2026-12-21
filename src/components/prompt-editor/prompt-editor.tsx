import { useCallback, useEffect, useRef, useState } from 'react'
import { EditorState } from '@codemirror/state'
import { toast } from 'sonner'
import { EditorView, ViewPlugin, keymap, tooltips } from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
} from '@codemirror/commands'
import { acceptCompletion, autocompletion } from '@codemirror/autocomplete'
import { darkTheme } from './theme'
import { placeholderHighlight } from './placeholder-highlight'
import { bundleHighlight, refreshBundleRefs } from './bundle-highlight'
import { weightHighlight } from './weight-highlight'
import { invalidRefExtensions } from './invalid-ref-highlight'
import {
  refCompletions,
  setBundleNames,
  setSlotNames,
} from './bundle-completion'
import { bundleTooltip } from './bundle-tooltip'
import { refreshVarRefs, varCompletionSource, varRefExtension } from './var-ref'
import { tagRowDecorations } from './danbooru-completion'
import { tagCaretInfo } from './tag-caret-info'
import { isSdPasteConvertEnabled } from './sd-paste-pref'
import { EditorContextMenu, detectTokenAt } from './editor-context-menu'
import type { EditorBundle } from './bundle-completion'
import type { PartsTokenMode } from './invalid-ref-highlight'
import type { ContextMenuTarget } from './editor-context-menu'
import type { ViewUpdate } from '@codemirror/view'
import {
  registerFocusedEditor,
  unregisterEditor,
} from '@/components/tag-search/editor-registry'
import { useTranslation } from '@/lib/i18n'
import { convertSdPrompt } from '@/lib/sd-to-nai'

// CM mounts its tooltip container as an in-flow 2px child of the parent. On
// document.body that made every editor route 2px taller per editor than the
// viewport, so tooltips get a zero-size fixed host instead.
let tooltipHost: HTMLElement | null = null
function getTooltipHost() {
  if (!tooltipHost || !tooltipHost.isConnected) {
    tooltipHost = document.createElement('div')
    tooltipHost.setAttribute('data-cm-tooltip-host', '')
    tooltipHost.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;z-index:100'
    document.body.appendChild(tooltipHost)
  }
  return tooltipHost
}

// CM6 bug workaround: When lineWrapping is on and cursor is at a wrap boundary,
// enforceCursorAssoc() modifies the DOM selection without checking hasFocus,
// stealing focus back from the newly-focused editor.
const fixLineWrapFocusSteal = ViewPlugin.fromClass(
  class {
    update(update: ViewUpdate) {
      if (update.focusChanged && !update.view.hasFocus) {
        ;(update.view as any).viewState.mustEnforceCursorAssoc = false
      }
    }
  },
)

interface PromptEditorProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
  minHeight?: string
  bundleNames?: Array<EditorBundle>
  slotNames?: Array<string>
  /**
   * Offer / accept parts tokens: true = `@{char}` / `@{outfit}` / `@{hair}`
   * (slot character prompt), 'hair' = `@{hair}` only (library character
   * fragments)
   */
  partsTokens?: boolean | 'hair'
  /**
   * Outfit item fragments: names of the item's variables for `@{var:name}`
   * highlighting / completion (unknown names are flagged).
   */
  varNames?: Array<string>
}

export function PromptEditor({
  value,
  onChange,
  placeholder,
  minHeight = '200px',
  bundleNames: bundleNamesProp,
  slotNames: slotNamesProp,
  partsTokens = false,
  varNames,
}: PromptEditorProps) {
  const { t } = useTranslation()
  const tokenMode: PartsTokenMode =
    partsTokens === 'hair' ? 'hair' : partsTokens ? 'all' : 'none'
  const tRef = useRef(t)
  tRef.current = t
  const varNamesRef = useRef<Array<string>>(varNames ?? [])
  varNamesRef.current = varNames ?? []
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  // Recent docs this editor emitted: a focused editor ignores these as
  // `value` (they lag behind typing) but takes any other value (an outside
  // change, e.g. [Load] after an agent edit)
  const emittedRef = useRef<Array<string>>([])

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    target: ContextMenuTarget
    x: number
    y: number
  } | null>(null)

  const handleContextMenuDelete = useCallback((from: number, to: number) => {
    const view = viewRef.current
    if (!view) return
    const doc = view.state.doc.toString()
    // Clean surrounding comma/whitespace
    let delFrom = from
    let delTo = to
    // Remove trailing comma + space
    if (doc[delTo] === ',' || doc[delTo] === ' ') {
      delTo++
      while (delTo < doc.length && doc[delTo] === ' ') delTo++
    }
    // Or leading comma + space if at end
    else if (
      delFrom > 0 &&
      (doc[delFrom - 1] === ',' || doc[delFrom - 1] === ' ')
    ) {
      delFrom--
      while (
        delFrom > 0 &&
        (doc[delFrom - 1] === ',' || doc[delFrom - 1] === ' ')
      )
        delFrom--
    }
    view.dispatch({ changes: { from: delFrom, to: delTo } })
  }, [])

  useEffect(() => {
    if (bundleNamesProp) {
      setBundleNames(bundleNamesProp)
      viewRef.current?.dispatch({ effects: refreshBundleRefs.of(null) })
    }
  }, [bundleNamesProp])

  const varKey = (varNames ?? []).join('\u0000')
  useEffect(() => {
    viewRef.current?.dispatch({ effects: refreshVarRefs.of(null) })
  }, [varKey])

  useEffect(() => {
    if (slotNamesProp) {
      setSlotNames(slotNamesProp)
    }
  }, [slotNamesProp])

  useEffect(() => {
    if (!containerRef.current) return

    const state = EditorState.create({
      doc: value,
      extensions: [
        keymap.of([
          { key: 'Tab', run: acceptCompletion },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        history(),
        EditorView.lineWrapping,
        fixLineWrapFocusSteal,
        darkTheme,
        placeholderHighlight,
        bundleHighlight,
        weightHighlight,
        ...invalidRefExtensions[tokenMode],
        bundleTooltip,
        varRefExtension(() => varNamesRef.current),
        tooltips({ parent: getTooltipHost() }),
        autocompletion({
          override: [
            refCompletions[tokenMode],
            varCompletionSource(() => varNamesRef.current),
          ],
          activateOnTyping: true,
          addToOptions: tagRowDecorations,
          maxRenderedOptions: 40,
        }),
        tagCaretInfo(),
        EditorView.domEventHandlers({
          focus: (_e, v) => {
            registerFocusedEditor(v)
          },
          paste: (e, v) => {
            if (!isSdPasteConvertEnabled()) return false
            const raw = e.clipboardData?.getData('text/plain')
            if (!raw) return false
            const conv = convertSdPrompt(raw)
            if (!conv.changed) return false
            e.preventDefault()
            const { from, to } = v.state.selection.main
            // Two isolated steps so one Ctrl+Z restores the raw paste
            v.dispatch({
              changes: { from, to, insert: raw },
              selection: { anchor: from + raw.length },
              userEvent: 'input.paste',
              annotations: isolateHistory.of('full'),
            })
            v.dispatch({
              changes: { from, to: from + raw.length, insert: conv.text },
              selection: { anchor: from + conv.text.length },
              userEvent: 'input.paste',
              annotations: isolateHistory.of('full'),
            })
            const convText = conv.text
            toast(tRef.current('promptEditor.sdConverted'), {
              action: {
                label: tRef.current('promptEditor.sdConvertedUndo'),
                onClick: () => {
                  if (!v.dom.isConnected) return
                  if (
                    v.state.doc.sliceString(from, from + convText.length) !==
                    convText
                  )
                    return
                  v.dispatch({
                    changes: { from, to: from + convText.length, insert: raw },
                    selection: { anchor: from + raw.length },
                    annotations: isolateHistory.of('full'),
                  })
                },
              },
            })
            return true
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const doc = update.state.doc.toString()
            const emitted = emittedRef.current
            emitted.push(doc)
            if (emitted.length > 50) emitted.shift()
            onChangeRef.current(doc)
          }
        }),
        EditorView.theme({
          '.cm-editor': { minHeight },
          '.cm-scroller': { minHeight },
          '.cm-content': { minHeight },
        }),
        placeholder
          ? EditorView.contentAttributes.of({
              'aria-placeholder': placeholder,
            })
          : [],
      ],
    })

    const view = new EditorView({
      state,
      parent: containerRef.current,
    })

    viewRef.current = view

    // Context menu handler
    const handleContextMenu = (e: MouseEvent) => {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
      if (pos === null) return
      const doc = view.state.doc.toString()
      const token = detectTokenAt(doc, pos)
      if (token) {
        e.preventDefault()
        setContextMenu({ target: token, x: e.clientX, y: e.clientY })
      }
    }
    view.dom.addEventListener('contextmenu', handleContextMenu)

    return () => {
      view.dom.removeEventListener('contextmenu', handleContextMenu)
      unregisterEditor(view)
      view.destroy()
      viewRef.current = null
    }
    // Only recreate on mount
  }, [])

  // Sync external value changes. While focused, values this editor emitted
  // itself are skipped (they lag behind typing → cursor jumps)
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (view.hasFocus && emittedRef.current.includes(value)) return
    const current = view.state.doc.toString()
    if (current !== value) {
      const head = Math.min(view.state.selection.main.head, value.length)
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
        ...(view.hasFocus && { selection: { anchor: head } }),
      })
    }
  }, [value])

  return (
    <>
      <div ref={containerRef} />
      {contextMenu && (
        <EditorContextMenu
          target={contextMenu.target}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onDelete={handleContextMenuDelete}
        />
      )}
    </>
  )
}
