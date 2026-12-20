/**
 * Word-level diff for the change details (before → after). Tokens keep their
 * separators (spaces, commas) so joining the parts gives back the input.
 * Falls back to "all removed + all added" for very long texts.
 */
export type DiffPart = { kind: 'same' | 'add' | 'del'; text: string }

const MAX_CELLS = 250_000

export function tokenize(s: string): Array<string> {
  return s.split(/(\s+|,)/).filter((t) => t !== '')
}

function push(out: Array<DiffPart>, kind: DiffPart['kind'], text: string) {
  const last = out.at(-1)
  if (last && last.kind === kind) last.text += text
  else out.push({ kind, text })
}

export function wordDiff(before: string, after: string): Array<DiffPart> {
  if (before === after) return before ? [{ kind: 'same', text: before }] : []
  const a = tokenize(before)
  const b = tokenize(after)
  const out: Array<DiffPart> = []
  if (a.length * b.length > MAX_CELLS) {
    if (before) out.push({ kind: 'del', text: before })
    if (after) out.push({ kind: 'add', text: after })
    return out
  }
  // LCS table from the end
  const n = a.length
  const m = b.length
  const dp: Array<Uint32Array> = Array.from(
    { length: n + 1 },
    () => new Uint32Array(m + 1),
  )
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1])
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      push(out, 'same', a[i])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) push(out, 'del', a[i++])
    else push(out, 'add', b[j++])
  }
  while (i < n) push(out, 'del', a[i++])
  while (j < m) push(out, 'add', b[j++])
  return out
}
