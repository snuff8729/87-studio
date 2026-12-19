/**
 * NovelAI prompt syntax → ComfyUI (Stable Diffusion) syntax.
 * Reverse direction of `sd-to-nai.ts`; used just before a prompt is sent
 * to ComfyUI.
 *
 *   1.2::tag::        → (tag:1.2)       (`::` alone closes the section;
 *                                         unclosed runs to the end)
 *   -1::tag:: / 0::   → removed         (ComfyUI has no negative emphasis)
 *   {tag} / {{tag}}   → (tag:1.05) / (tag:1.103)
 *   [tag]             → (tag:0.952)     (nested weights multiply, 3 decimals)
 *   ( )               → \( \)           (literal parentheses in NAI)
 *   \( \)             → kept as is
 *
 * Weighted text is emitted per comma-separated piece:
 * `1.5::a, {b}::` → `(a:1.5), (b:1.575)`.
 */

const BRACE = 1.05
/** `n::` at a token start (not part of a word such as `1girl`) */
const WEIGHT_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)::/

type Frame = { kind: '{' | '[' | 'n'; factor: number }

interface Run {
  t: string
  w: number
}

function round3(w: number): number {
  return Math.round(w * 1000) / 1000
}

/** Split into (text, weight) runs; text already escaped for SD. */
function tokenize(s: string): Array<Run> {
  const runs: Array<Run> = []
  const stack: Array<Frame> = []
  const weight = () => stack.reduce((w, f) => w * f.factor, 1)
  const push = (t: string) => {
    const w = weight()
    const last = runs.at(-1)
    if (last && last.w === w) last.t += t
    else runs.push({ t, w })
  }
  const popTo = (kind: Frame['kind']): boolean => {
    for (let k = stack.length - 1; k >= 0; k--) {
      if (stack[k].kind === kind) {
        stack.length = k
        return true
      }
    }
    return false
  }

  let i = 0
  while (i < s.length) {
    const ch = s[i]
    const prev = i > 0 ? s[i - 1] : ''
    if (ch === '\\' && i + 1 < s.length) {
      push(ch + s[i + 1])
      i += 2
    } else if (ch === '@' && s[i + 1] === '{') {
      // unresolved @{…} token: keep verbatim
      const close = s.indexOf('}', i)
      const e = close === -1 ? s.length - 1 : close
      push(s.slice(i, e + 1))
      i = e + 1
    } else if (ch === '(' || ch === ')') {
      push('\\' + ch)
      i++
    } else if (ch === '{' || ch === '[') {
      stack.push({ kind: ch, factor: ch === '{' ? BRACE : 1 / BRACE })
      i++
    } else if (ch === '}' || ch === ']') {
      popTo(ch === '}' ? '{' : '[') // stray closer: dropped
      i++
    } else if (ch === ':' && s[i + 1] === ':') {
      popTo('n') // `::` closes the innermost numeric section (stray: dropped)
      i += 2
    } else if (
      (ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) &&
      !/[\p{L}\p{N}_.]/u.test(prev)
    ) {
      const m = WEIGHT_RE.exec(s.slice(i))
      if (m) {
        const w = Number(m[0].slice(0, -2))
        stack.push({ kind: 'n', factor: Number.isFinite(w) ? w : 1 })
        i += m[0].length
      } else {
        push(ch)
        i++
      }
    } else {
      push(ch)
      i++
    }
  }
  return runs
}

function fmt(w: number): string {
  return String(round3(w))
}

/** Emit runs; weighted runs are wrapped per comma piece. */
function emit(runs: Array<Run>): { text: string; dropped: boolean } {
  let out = ''
  let dropped = false
  for (const { t, w } of runs) {
    const rw = round3(w)
    if (rw === 1) {
      out += t
      continue
    }
    if (rw <= 0) {
      dropped = true
      // keep the separators so neighbouring pieces stay apart
      out += t.replace(/[^,]/g, '')
      continue
    }
    out += t
      .split(',')
      .map((piece) => {
        const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(piece)!
        return m[2] ? `${m[1]}(${m[2]}:${fmt(w)})${m[3]}` : piece
      })
      .join(',')
  }
  return { text: out, dropped }
}

export function naiToSd(text: string): string {
  if (!text) return ''
  const { text: out, dropped } = emit(tokenize(text))
  if (!dropped) return out
  return out
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .join(', ')
}
