import { Decoration, ViewPlugin, hoverTooltip } from '@codemirror/view'
import type { DecorationSet, ViewUpdate } from '@codemirror/view'

/**
 * Which character-parts tokens count as valid: none, all (`@{char}`,
 * `@{outfit}`, `@{hair}` — slot character prompt) or hair only (library
 * character fragments).
 */
export type PartsTokenMode = 'none' | 'all' | 'hair'

const invalidRefDeco = Decoration.mark({ class: 'cm-invalid-ref-highlight' })
const INVALID_REF_SRC: Record<PartsTokenMode, string> = {
  none: String.raw`@\{(?!slot:|bundle:|var:)[^}]+\}`,
  all: String.raw`@\{(?!slot:|bundle:|var:|char\}|outfit\}|hair\})[^}]+\}`,
  hair: String.raw`@\{(?!slot:|bundle:|var:|hair\})[^}]+\}`,
}
const INVALID_REF_HINT: Record<PartsTokenMode, string> = {
  none: 'Use @{slot:name} or @{bundle:name}',
  all: 'Use @{slot:name}, @{bundle:name}, @{char}, @{outfit} or @{hair}',
  hair: 'Use @{slot:name}, @{bundle:name} or @{hair}',
}

function findInvalidRefs(
  doc: { toString: () => string },
  mode: PartsTokenMode,
) {
  const decorations: Array<{ from: number; to: number }> = []
  const text = doc.toString()
  const re = new RegExp(INVALID_REF_SRC[mode], 'g')
  let match
  while ((match = re.exec(text)) !== null) {
    decorations.push({ from: match.index, to: match.index + match[0].length })
  }
  return decorations
}

function createInvalidRefHighlight(mode: PartsTokenMode) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: { state: { doc: { toString: () => string } } }) {
        this.decorations = Decoration.set(
          findInvalidRefs(view.state.doc, mode).map((d) =>
            invalidRefDeco.range(d.from, d.to),
          ),
        )
      }

      update(update: ViewUpdate) {
        if (update.docChanged) {
          this.decorations = Decoration.set(
            findInvalidRefs(update.state.doc, mode).map((d) =>
              invalidRefDeco.range(d.from, d.to),
            ),
          )
        }
      }
    },
    { decorations: (v) => v.decorations },
  )
}

function createInvalidRefTooltip(mode: PartsTokenMode) {
  return hoverTooltip((view, pos) => {
    const doc = view.state.doc.toString()
    const re = new RegExp(INVALID_REF_SRC[mode], 'g')
    let match
    while ((match = re.exec(doc)) !== null) {
      const from = match.index
      const to = from + match[0].length
      if (pos >= from && pos <= to) {
        return {
          pos: from,
          end: to,
          above: true,
          create() {
            const dom = document.createElement('div')
            dom.className = 'cm-tooltip-invalid-ref'
            dom.textContent = INVALID_REF_HINT[mode]
            return { dom }
          },
        }
      }
    }
    return null
  })
}

/** Highlight + hover hint for unknown `@{…}` refs, per parts-token mode. */
export const invalidRefExtensions: Record<
  PartsTokenMode,
  [
    ReturnType<typeof createInvalidRefHighlight>,
    ReturnType<typeof hoverTooltip>,
  ]
> = {
  none: [createInvalidRefHighlight('none'), createInvalidRefTooltip('none')],
  all: [createInvalidRefHighlight('all'), createInvalidRefTooltip('all')],
  hair: [createInvalidRefHighlight('hair'), createInvalidRefTooltip('hair')],
}
