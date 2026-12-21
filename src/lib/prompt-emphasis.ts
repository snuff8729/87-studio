/**
 * Unifies varied prompt emphasis/weight syntaxes into 87-Studio's canonical
 * NAI V4 numeric weight syntax (`N::content::`):
 *
 *   {tag} / {{tag}}       → 1.05::tag:: / 1.1::tag::    (NAI brace: 1.05^n)
 *   [tag] / [[tag]]       → 0.95::tag:: / 0.91::tag::   (NAI bracket: 1/1.05^n)
 *   2.0::tag::            → 2::tag::                    (normalized number)
 *   1::tag::              → tag                         (neutral weight unwrapped)
 *   -3:bra::              → -3::bra::                   (single-colon weight typo)
 *   (tag:1.2) / ((tag))   → 1.2::tag:: / 1.21::tag::    (SD/A1111 syntax)
 *   \(tag\)               → (tag)                       (SD escaped parens)
 *   <lora:…> / BREAK      → removed
 *
 * Preserves Danbooru parenthesized qualifiers (`gloom (expression)`,
 * `star (symbol)`), emoticons (`:o`, `:<`, `:3`, `d:`, `> <`, `\o/`, `\m/`),
 * and 87-Studio template tokens (`@{slot:…}`, `@{bundle:…}`).
 *
 * Nested weights multiply and flatten into non-nested `N::…::` segments, and
 * unbalanced openers/closers or stray `::` are repaired without bleeding weight
 * into subsequent tags.
 */

const NAI_BRACE = 1.05
const SD_PAREN = 1.1

const NUMERIC_OPEN_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)::/
// Typo like `-3:bra::` (single colon before text terminated by `::`)
const SINGLE_COLON_WEIGHT_RE =
  /(?<![\p{L}\p{N}_.])(-?(?:\d+(?:\.\d*)?|\.\d+)):(?!:)(?=[^:,\n]+::)/gu
const EXTRA_TOKEN_RE = /\s*<(?:lora|lyco|hypernet):[^>]*>/g
const BREAK_RE = /\s*\bBREAK\b\s*/g
const SD_WEIGHT_TAIL_RE = /^([\s\S]*?):\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*$/
const WORD_CHAR_RE = /[\p{L}\p{N}]/u
const PREV_TOKEN_CHAR_RE = /[\p{L}\p{N}_.]/u

type Frame = { kind: '{' | '[' | '(' | 'n'; factor: number }

interface Run {
  t: string
  w: number
}

function round2(w: number): number {
  const r = Math.round(w * 100) / 100
  return Object.is(r, -0) ? 0 : r
}

function fmt(w: number): string {
  return String(round2(w))
}

function findCloseParen(s: string, open: number, end: number): number {
  let depth = 0
  for (let i = open; i < end; i++) {
    const ch = s[i]
    if (ch === '\\' && i + 1 < end && (s[i + 1] === '(' || s[i + 1] === ')')) {
      i++
    } else if (ch === '@' && s[i + 1] === '{') {
      const close = s.indexOf('}', i)
      if (close === -1 || close >= end) return -1
      i = close
    } else if (ch === '(') {
      depth++
    } else if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findCloseBracket(s: string, open: number, end: number): number {
  let depth = 0
  for (let i = open; i < end; i++) {
    const ch = s[i]
    if (ch === '@' && s[i + 1] === '{') {
      const close = s.indexOf('}', i)
      if (close === -1 || close >= end) return -1
      i = close
    } else if (ch === '[') {
      depth++
    } else if (ch === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Counts remaining net surplus of closing delimiters (`closeChar`) over opening
 * delimiters (`openChar`) in `s.slice(from)`, skipping `@{…}` tokens.
 */
function remainingSurplusClose(
  s: string,
  from: number,
  openChar: string,
  closeChar: string,
): number {
  let open = 0
  let close = 0
  for (let i = from; i < s.length; i++) {
    const ch = s[i]
    if (ch === '@' && s[i + 1] === '{') {
      const end = s.indexOf('}', i)
      if (end === -1) break
      i = end
    } else if (ch === openChar) {
      open++
    } else if (ch === closeChar) {
      close++
    }
  }
  return Math.max(0, close - open)
}

/**
 * Detects a Shift-release typo like `{{{[hand over own mouth}}}}` where `[`
 * immediately follows `{` and closes with `}` without any matching `]`.
 */
function isTypoBracketForCurly(s: string, index: number): boolean {
  if (index === 0 || s[index - 1] !== '{') return false
  for (let i = index + 1; i < s.length; i++) {
    const ch = s[i]
    if (ch === '@' && s[i + 1] === '{') {
      const end = s.indexOf('}', i)
      if (end === -1) return false
      i = end
    } else if (ch === ']') {
      return false
    } else if (ch === '}') {
      return true
    }
  }
  return false
}

export function normalizePromptEmphasis(text: string): string {
  if (!text) return ''

  const hadSdExtra =
    /<(?:lora|lyco|hypernet):/.test(text) || /\bBREAK\b/.test(text)
  const hasSdParenIndicators =
    hadSdExtra || /\\[()]/.test(text)

  const src = text
    .replace(EXTRA_TOKEN_RE, '')
    .replace(BREAK_RE, ', ')
    .replace(SINGLE_COLON_WEIGHT_RE, '$1::')

  const runs: Array<Run> = []
  const stack: Array<Frame> = []

  const currentWeight = () => stack.reduce((acc, f) => acc * f.factor, 1)

  const push = (t: string) => {
    if (!t) return
    const w = currentWeight()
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

  const countFrames = (kind: Frame['kind']): number => {
    let n = 0
    for (const f of stack) if (f.kind === kind) n++
    return n
  }

  const walk = (s: string) => {
    let i = 0
    while (i < s.length) {
      const ch = s[i]
      const prev = i > 0 ? s[i - 1] : ''

      // 1) Preserve @{slot:…} / @{bundle:…} / @{var:…} verbatim
      if (ch === '@' && s[i + 1] === '{') {
        const close = s.indexOf('}', i)
        const end = close === -1 ? s.length - 1 : close
        push(s.slice(i, end + 1))
        i = end + 1
        continue
      }

      // 2) Unescape SD-escaped parens \( \) only; keep emoticon backslashes (\o/, \m/)
      if (ch === '\\' && i + 1 < s.length && (s[i + 1] === '(' || s[i + 1] === ')')) {
        push(s[i + 1])
        i += 2
        continue
      }

      // 3) NAI numeric weight opener `N::`
      if (
        (ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) &&
        !PREV_TOKEN_CHAR_RE.test(prev)
      ) {
        const m = NUMERIC_OPEN_RE.exec(s.slice(i))
        if (m) {
          const w = Number(m[0].slice(0, -2))
          // A new numeric weight section replaces any unclosed outer numeric weight
          popTo('n')
          stack.push({ kind: 'n', factor: Number.isFinite(w) ? w : 1 })
          i += m[0].length
          continue
        }
      }

      // 4) Double colon `::` — close numeric section, or drop stray closer
      if (ch === ':' && s[i + 1] === ':') {
        const closed = popTo('n')
        if (!closed) {
          const next = i + 2 < s.length ? s[i + 2] : ''
          if (WORD_CHAR_RE.test(prev) && WORD_CHAR_RE.test(next)) {
            push(', ')
          }
        }
        i += 2
        continue
      }

      // 5) Curly brace emphasis `{`
      if (ch === '{') {
        stack.push({ kind: '{', factor: NAI_BRACE })
        i++
        continue
      }

      // 6) Closing curly brace run `}+` (with orphan-opener trim so typos don't bleed)
      if (ch === '}') {
        let popped = false
        while (i < s.length && s[i] === '}') {
          if (popTo('{')) popped = true
          i++
        }
        if (popped && countFrames('{') > 0) {
          const surplus = remainingSurplusClose(s, i, '{', '}')
          while (countFrames('{') > surplus) {
            if (!popTo('{')) break
          }
        }
        continue
      }

      // 7) Square bracket de-emphasis `[`
      if (ch === '[') {
        if (isTypoBracketForCurly(s, i)) {
          stack.push({ kind: '{', factor: NAI_BRACE })
          i++
          continue
        }
        const close = findCloseBracket(s, i, s.length)
        if (close !== -1 && s.slice(i + 1, close).includes('|')) {
          // Preserve A1111 alternating syntax `[a|b]` verbatim
          push(s.slice(i, close + 1))
          i = close + 1
          continue
        }
        stack.push({ kind: '[', factor: 1 / NAI_BRACE })
        i++
        continue
      }

      // 8) Closing square bracket run `]+` (with orphan-opener trim)
      if (ch === ']') {
        let popped = false
        while (i < s.length && s[i] === ']') {
          if (popTo('[')) popped = true
          i++
        }
        if (popped && countFrames('[') > 0) {
          const surplus = remainingSurplusClose(s, i, '[', ']')
          while (countFrames('[') > surplus) {
            if (!popTo('[')) break
          }
        }
        continue
      }

      // 9) SD parentheses `(tag:1.2)` / `((tag))` / `(tag)` when in SD text
      if (ch === '(') {
        const close = findCloseParen(s, i, s.length)
        if (close !== -1) {
          let depth = 0
          let lo = i
          let hi = close
          while (
            lo < hi &&
            s[lo] === '(' &&
            s[hi] === ')' &&
            findCloseParen(s, lo, hi + 1) === hi
          ) {
            depth++
            lo++
            hi--
          }
          const inner = s.slice(lo, hi + 1)
          const weightMatch = SD_WEIGHT_TAIL_RE.exec(inner)
          if (
            weightMatch &&
            weightMatch[1].trim().length > 0 &&
            Number.isFinite(Number(weightMatch[2]))
          ) {
            const factor =
              SD_PAREN ** Math.max(0, depth - 1) * Number(weightMatch[2])
            stack.push({ kind: '(', factor })
            walk(weightMatch[1].trim())
            popTo('(')
            i = close + 1
            continue
          }

          if (depth >= 2 || hasSdParenIndicators) {
            stack.push({ kind: '(', factor: SD_PAREN ** depth })
            walk(inner.trim())
            popTo('(')
            i = close + 1
            continue
          }
        }
      }

      push(ch)
      i++
    }
  }

  walk(src)

  // Merge adjacent runs with the same rounded weight
  const merged: Array<Run> = []
  for (const run of runs) {
    const rw = round2(run.w)
    const last = merged.at(-1)
    if (last && last.w === rw) last.t += run.t
    else merged.push({ t: run.t, w: rw })
  }

  let out = ''
  for (const { t, w } of merged) {
    if (w === 1) {
      out += t
      continue
    }
    const m = /^([\s,]*)([\s\S]*?)([\s,]*)$/.exec(t)!
    if (!m[2]) {
      out += t
    } else {
      // Avoid merging a trailing `:` (e.g. emoticon `d:`) into closing `::`
      const body = m[2].endsWith(':') ? `${m[2]} ` : m[2]
      out += `${m[1]}${fmt(w)}::${body}::${m[3]}`
    }
  }

  if (hadSdExtra) {
    out = out
      .replace(/,(\s*,)+/g, ',')
      .replace(/^\s*,\s*/, '')
      .replace(/\s*,\s*$/, '')
      .replace(/\s*,\s*/g, ', ')
      .trim()
  }

  return out
}
