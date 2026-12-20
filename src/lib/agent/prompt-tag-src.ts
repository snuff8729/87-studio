/**
 * Plain-JS source of `metadataHasPromptTag` (`src/lib/prompt-tags.ts`) for the
 * agent's SQL worker, which runs from an eval'd string and cannot import app
 * modules. Defines `__metadataHasPromptTag(metadataJson, tag)`. Kept equal to
 * the TS version by `__tests__/prompt-tag-src.test.ts`.
 */
export const PROMPT_HAS_TAG_SRC = String.raw`
function __normalizeTag(raw) {
  return raw.toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
}
function __cleanToken(token) {
  let s = token.trim().replace(/\\([()])/g, '$1')
  for (let i = 0; i < 4; i++) {
    const before = s
    s = s.replace(/^-?\d*\.?\d+\s*::/, '').replace(/::\s*$/, '').trim()
    s = s.replace(/^[{[]+/, '').replace(/[}\]]+$/, '').trim()
    if (s === before) break
  }
  s = s.replace(/:-?\d*\.?\d+$/, '').trim()
  return __normalizeTag(s)
}
function __promptHasTag(prompt, tag) {
  const want = __normalizeTag(tag)
  if (!want) return false
  return prompt.split(/[,\n]/).map(__cleanToken).filter((t) => t.length > 0).includes(want)
}
function __metadataHasPromptTag(metadataJson, tag) {
  if (!metadataJson) return false
  let prompts
  try {
    prompts = JSON.parse(metadataJson).prompts
  } catch (e) {
    return false
  }
  if (!prompts) return false
  const list = []
  if (typeof prompts.generalPrompt === 'string') list.push(prompts.generalPrompt)
  for (const c of prompts.characterPrompts || []) {
    if (c && typeof c.prompt === 'string') list.push(c.prompt)
  }
  return list.some((p) => __promptHasTag(p, tag))
}
`
