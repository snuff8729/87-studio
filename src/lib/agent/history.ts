/**
 * Rebuild the OpenAI message list from timeline items (pure). Spec §5.2, §6.2.
 * Items with seq ≤ compactedThroughSeq are replaced by the compaction summary
 * (appended to the system message); reasoning, notices and dividers never go
 * to the model. The result suits strict chat templates (Mistral, vLLM,
 * llama.cpp): no two user messages in a row, valid JSON tool arguments, and
 * never ending on a plain assistant message.
 */
import type { ChatContentPart, ChatMessage } from './openai-types'
import type { AgentItem, ToolPayload } from './types'

export type { ChatMessage } from './openai-types'

export type ImageRef = { imageId: number } | { uploadPath: string }

export function imageKey(ref: ImageRef): string {
  return 'imageId' in ref ? `img:${ref.imageId}` : `up:${ref.uploadPath}`
}

export const MAX_HISTORY_IMAGES = 8

export function imagePlaceholder(ref: ImageRef): string {
  return 'imageId' in ref
    ? `[image #${ref.imageId} — seen earlier; call view_images to see it again]`
    : '[uploaded image — seen earlier; no longer attached]'
}

export function itemRefs(item: AgentItem): Array<ImageRef> {
  if (item.kind === 'user') {
    const out: Array<ImageRef> = []
    for (const a of item.payload.attachments ?? []) {
      if (a.type === 'image') out.push({ imageId: a.imageId })
      else if (a.type === 'upload') out.push({ uploadPath: a.path })
    }
    return out
  }
  if (item.kind === 'tool') {
    return (item.payload.images ?? []).map((imageId) => ({ imageId }))
  }
  return []
}

/** Image refs after the compaction point, newest first, deduped. */
export function collectImageRefs(
  items: Array<AgentItem>,
  compactedThroughSeq: number,
): Array<ImageRef> {
  const seen = new Set<string>()
  const out: Array<ImageRef> = []
  const live = items
    .filter((i) => i.seq > compactedThroughSeq)
    .sort((a, b) => b.seq - a.seq)
  for (const item of live) {
    const refs = itemRefs(item)
    for (let k = refs.length - 1; k >= 0; k--) {
      const key = imageKey(refs[k])
      if (seen.has(key)) continue
      seen.add(key)
      out.push(refs[k])
    }
  }
  return out
}

/**
 * Picture parts for image refs: each image is sent as a picture only once, at
 * its most recent occurrence (earlier occurrences get the placeholder).
 * `remaining` counts the occurrences still ahead in the forward walk.
 */
function makeImageParts(
  remaining: Map<string, number>,
  images: Map<string, string>,
  vision: boolean,
) {
  return (refs: Array<ImageRef>): Array<ChatContentPart> =>
    refs.map((ref) => {
      const key = imageKey(ref)
      const left = (remaining.get(key) ?? 1) - 1
      remaining.set(key, left)
      const url = vision && left <= 0 ? images.get(key) : undefined
      return url
        ? { type: 'image_url', image_url: { url } }
        : { type: 'text', text: imagePlaceholder(ref) }
    })
}

/** The arguments as sent back to the model: valid JSON, else `{}`. */
export function safeToolArguments(raw: string | undefined): string {
  if (!raw || !raw.trim()) return '{}'
  try {
    JSON.parse(raw)
    return raw
  } catch {
    // The tool message already carries the parse error
    return '{}'
  }
}

function toParts(c: string | Array<ChatContentPart>): Array<ChatContentPart> {
  return typeof c === 'string' ? [{ type: 'text', text: c }] : c
}

/**
 * Strict-template cleanup: adjacent user messages are merged, adjacent plain
 * assistant messages are merged, and trailing plain assistant messages (a
 * stopped / interrupted turn being retried) are dropped.
 */
export function normalizeMessages(
  msgs: Array<ChatMessage>,
): Array<ChatMessage> {
  const out: Array<ChatMessage> = []
  for (const m of msgs) {
    const prev = out[out.length - 1] as ChatMessage | undefined
    if (prev?.role === 'user' && m.role === 'user') {
      out[out.length - 1] =
        typeof prev.content === 'string' && typeof m.content === 'string'
          ? { role: 'user', content: `${prev.content}\n\n${m.content}` }
          : {
              role: 'user',
              content: [...toParts(prev.content), ...toParts(m.content)],
            }
      continue
    }
    if (
      prev?.role === 'assistant' &&
      m.role === 'assistant' &&
      !prev.tool_calls &&
      !m.tool_calls
    ) {
      out[out.length - 1] = {
        role: 'assistant',
        content: [prev.content, m.content].filter(Boolean).join('\n\n'),
      }
      continue
    }
    out.push(m)
  }
  while (out.length > 0) {
    const last = out[out.length - 1]
    if (last.role === 'assistant' && !last.tool_calls?.length) out.pop()
    else break
  }
  return out
}

function userContent(
  text: string,
  parts: Array<ChatContentPart>,
): string | Array<ChatContentPart> {
  if (parts.length === 0) return text
  return [{ type: 'text', text }, ...parts]
}

function toolResultText(p: ToolPayload, status: AgentItem['status']): string {
  if (p.result !== undefined) return p.result
  if (p.error) return `Error: ${p.error}`
  if (status === 'canceled' || status === 'running') return 'Canceled.'
  return '(no result)'
}

/** What the model reads after the user undid agent changes. */
export function undoNote(text: string): string {
  return `[Note] The user undid: ${text}`
}

export interface BuildLlmMessagesInput {
  system: string
  summary: string | null
  items: Array<AgentItem>
  compactedThroughSeq: number
  /** imageKey → data URL, only for the images to send as pictures */
  images: Map<string, string>
  vision: boolean
  maxImages?: number
  /** Cap tool results of every step but the latest (context-overflow fallback) */
  toolResultCap?: number
}

export function buildLlmMessages(
  input: BuildLlmMessagesInput,
): Array<ChatMessage> {
  const { system, summary, compactedThroughSeq, vision } = input
  const maxImages = input.maxImages ?? MAX_HISTORY_IMAGES
  // Only the newest `maxImages` refs may be pictures
  const allowed = new Set(
    collectImageRefs(input.items, compactedThroughSeq)
      .slice(0, maxImages)
      .map(imageKey),
  )
  const images = new Map([...input.images].filter(([k]) => allowed.has(k)))

  const msgs: Array<ChatMessage> = [
    {
      role: 'system',
      content:
        summary && summary.trim()
          ? `${system}\n\n[Summary of the earlier conversation]\n${summary.trim()}`
          : system,
    },
  ]

  // Undo notices go to the model as a note; awaiting / waiting calls never do
  const items = input.items
    .filter(
      (i) =>
        i.seq > compactedThroughSeq &&
        i.kind !== 'reasoning' &&
        i.kind !== 'divider' &&
        (i.kind !== 'notice' || i.payload.code === 'undo') &&
        i.status !== 'awaiting' &&
        i.status !== 'waiting',
    )
    .sort((a, b) => a.seq - b.seq)

  // Occurrences per image, so only the most recent one becomes a picture
  const remaining = new Map<string, number>()
  for (const it of items) {
    for (const ref of itemRefs(it)) {
      const key = imageKey(ref)
      remaining.set(key, (remaining.get(key) ?? 0) + 1)
    }
  }
  const imageParts = makeImageParts(remaining, images, vision)

  // Latest tool step (exempt from toolResultCap)
  let lastStepKey: string | null = null
  for (let k = items.length - 1; k >= 0; k--) {
    const it = items[k]
    if (it.kind === 'tool') {
      lastStepKey = String(it.payload.step ?? `seq${it.seq}`)
      break
    }
  }

  let i = 0
  while (i < items.length) {
    const item = items[i]
    if (item.kind === 'notice') {
      msgs.push({ role: 'user', content: undoNote(item.payload.text) })
      i++
      continue
    }
    if (item.kind === 'user') {
      let text = item.payload.text ?? ''
      const screen = (item.payload.attachments ?? []).find(
        (a) => a.type === 'screen',
      )
      if (screen && screen.type === 'screen') {
        text += `\n\n[Current screen]\n${JSON.stringify(screen.screen)}`
      }
      msgs.push({
        role: 'user',
        content: userContent(text, imageParts(itemRefs(item))),
      })
      i++
      continue
    }

    // Assistant text, possibly followed by the same round's tool calls
    let assistantText: string | null = null
    if (item.kind === 'assistant') {
      if (item.status !== 'error' && item.payload.text?.trim()) {
        assistantText = item.payload.text
      }
      i++
      if (i >= items.length || items[i].kind !== 'tool') {
        if (assistantText !== null) {
          msgs.push({ role: 'assistant', content: assistantText })
        }
        continue
      }
    }

    // A run of tool items of one step → assistant(tool_calls) + tool messages
    const first = items[i]
    if (first.kind !== 'tool') {
      i++
      continue
    }
    const stepKey = String(first.payload.step ?? `seq${first.seq}`)
    const tools: Array<AgentItem & { kind: 'tool' }> = []
    while (i < items.length) {
      const t = items[i]
      if (t.kind !== 'tool') break
      const key = t.payload.step != null ? String(t.payload.step) : null
      if (tools.length > 0 && key !== null && key !== stepKey) break
      tools.push(t)
      i++
    }
    msgs.push({
      role: 'assistant',
      content: assistantText,
      tool_calls: tools.map((t) => ({
        id: t.payload.callId,
        type: 'function',
        function: {
          name: t.payload.name,
          arguments: safeToolArguments(t.payload.argsRaw),
        },
      })),
    })
    const capped = input.toolResultCap !== undefined && stepKey !== lastStepKey
    for (const t of tools) {
      let content = toolResultText(t.payload, t.status)
      if (capped && content.length > input.toolResultCap!) {
        content =
          content.slice(0, input.toolResultCap) +
          '…(older result trimmed; call the tool again if needed)'
      }
      msgs.push({ role: 'tool', tool_call_id: t.payload.callId, content })
    }
    if (vision) {
      const refs = tools.flatMap((t) =>
        (t.payload.images ?? []).map((imageId) => ({ imageId })),
      )
      if (refs.length > 0) {
        msgs.push({
          role: 'user',
          content: [
            { type: 'text', text: '[view_images result images]' },
            ...imageParts(refs),
          ],
        })
      }
    }
  }
  return normalizeMessages(msgs)
}
