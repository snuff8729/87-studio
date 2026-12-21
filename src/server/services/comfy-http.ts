/**
 * ComfyUI HTTP primitives (no DB; URL passed in). `comfy-client.ts` wraps
 * these with the configured URL and caching.
 *
 * Error messages are user-facing Korean (spec §2.6); they go into
 * generation_jobs.error_message like the existing NAI errors.
 */
import type { ApiPrompt, ObjectInfo } from '@/lib/comfy-types'
import { loraDisplayName } from '@/lib/loras'

export type ComfyErrorKind =
  | 'connect'
  | 'validation'
  | 'execution'
  | 'timeout'
  | 'noImages'
  | 'cancelled'
  | 'http'

export class ComfyError extends Error {
  constructor(
    readonly kind: ComfyErrorKind,
    message: string,
  ) {
    super(message)
    this.name = 'ComfyError'
  }
}

export const MSG = {
  connect: (url: string) => `ComfyUI에 연결할 수 없어요 (${url})`,
  noImages: '87 Studio 출력 노드에서 이미지가 나오지 않았어요',
  timeout: (ms: number) =>
    `${Math.max(1, Math.round(ms / 60000))}분 안에 끝나지 않아 중단했어요`,
  cancelled: '취소했어요',
  vanished:
    'ComfyUI 대기열에서 이 작업이 사라졌어요 (ComfyUI에서 지운 것 같아요)',
  interrupted: 'ComfyUI에서 실행이 중단됐어요',
  loraMissing: (name: string) => `로라 '${name}'를 ComfyUI에서 찾을 수 없어요`,
  snapRefNotInstalled: 'ComfyUI에 SnapRef(Anima) 커스텀 노드가 설치되어 있지 않아요',
  snapRefMossNotInstalled:
    'ComfyUI에 SnapRef Moss 커스텀 노드가 설치되어 있지 않아요',
  snapRefNeedsClip:
    'Anima SnapRef를 쓰려면 87 Studio Reference 노드에 CLIP을 연결해 주세요',
  snapRefAdapterMissing: 'SnapRef 어댑터 파일을 ComfyUI에서 찾을 수 없어요',
  snapRefAdapterMismatch:
    '선택한 SnapRef 어댑터가 워크플로의 모델 계열과 맞지 않아요',
  snapRefUnsupportedModel:
    '이 워크플로의 모델은 SnapRef를 지원하지 않아요 (Anima 또는 MOSS-Image 필요)',
  snapRefImageMissing:
    'ComfyUI에 업로드된 참조 이미지를 찾을 수 없어요 (다시 시도해 주세요)',
}

/** 87 LoRA node `LoRA not found: <name>` → readable text (else null). */
export function loraMissingText(exceptionMessage: string): string | null {
  const m = /LoRA not found: (.+)/.exec(exceptionMessage)
  return m ? MSG.loraMissing(loraDisplayName(m[1].trim())) : null
}

/** 87 Reference node errors → readable Korean text (else null). */
export function snapRefErrorText(exceptionMessage: string): string | null {
  if (exceptionMessage.includes('SnapRef Moss node not installed'))
    return MSG.snapRefMossNotInstalled
  if (exceptionMessage.includes('SnapRef node not installed'))
    return MSG.snapRefNotInstalled
  if (exceptionMessage.includes('SnapRef Anima requires CLIP'))
    return MSG.snapRefNeedsClip
  if (
    exceptionMessage.includes('SnapRef adapter not found') ||
    exceptionMessage.includes('SnapRef Moss adapter not found')
  )
    return MSG.snapRefAdapterMissing
  if (exceptionMessage.includes('SnapRef adapter mismatch'))
    return MSG.snapRefAdapterMismatch
  if (exceptionMessage.includes('SnapRef unsupported model'))
    return MSG.snapRefUnsupportedModel
  if (exceptionMessage.includes('SnapRef reference image not found'))
    return MSG.snapRefImageMissing
  return null
}

/** Stable client id for /prompt (one per 87 Studio server). */
export const CLIENT_ID = '87studio'

export interface ComfyImageRef {
  filename: string
  subfolder: string
  type: string
}

export interface HistoryEntry {
  status?: {
    status_str?: string
    completed?: boolean
    messages?: Array<[string, Record<string, unknown>]>
  }
  outputs?: Record<string, Record<string, unknown>>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function request(
  url: string,
  pathname: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<Response> {
  const { timeoutMs, ...rest } = init
  try {
    return await fetch(`${url}${pathname}`, {
      ...rest,
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : rest.signal,
    })
  } catch {
    throw new ComfyError('connect', MSG.connect(url))
  }
}

async function json<T>(
  url: string,
  pathname: string,
  timeoutMs?: number,
): Promise<T> {
  const res = await request(url, pathname, { timeoutMs })
  if (!res.ok)
    throw new ComfyError('http', `ComfyUI ${pathname} HTTP ${res.status}`)
  return (await res.json()) as T
}

export async function systemStatsAt(
  url: string,
): Promise<{ version: string } | null> {
  try {
    const s = await json<{ system?: { comfyui_version?: string } }>(
      url,
      '/system_stats',
      3000,
    )
    return { version: s.system?.comfyui_version ?? '' }
  } catch {
    return null
  }
}

export async function objectInfoAt(url: string): Promise<ObjectInfo | null> {
  try {
    return await json<ObjectInfo>(url, '/object_info', 15000)
  } catch {
    return null
  }
}

export async function snapRefAdaptersAt(url: string): Promise<{
  adapters?: Record<
    string,
    { modes?: Array<string>; style?: boolean; duo?: boolean; error?: string }
  >
} | null> {
  try {
    return await json(url, '/snapref/adapters', 5000)
  } catch {
    return null
  }
}

export async function snapRefMossStatusAt(url: string): Promise<{
  adapters?: Array<string>
  max_references?: number
  matting?: { ready?: boolean; note?: string; reason?: string }
} | null> {
  try {
    return await json(url, '/snapref_moss/status', 5000)
  } catch {
    return null
  }
}

export async function uploadImageAt(
  url: string,
  args: {
    bytes: Uint8Array
    filename: string
    subfolder?: string
    type?: 'temp' | 'input'
    overwrite?: boolean
  },
): Promise<{ name: string; subfolder: string; type: 'temp' | 'input' }> {
  const form = new FormData()
  const copy = new Uint8Array(args.bytes.byteLength)
  copy.set(args.bytes)
  form.append('image', new Blob([copy], { type: 'image/png' }), args.filename)
  if (args.subfolder) form.append('subfolder', args.subfolder)
  form.append('type', args.type ?? 'temp')
  form.append('overwrite', args.overwrite === false ? 'false' : 'true')

  const res = await request(url, '/upload/image', {
    method: 'POST',
    body: form,
    timeoutMs: 30000,
  })
  if (!res.ok)
    throw new ComfyError(
      'http',
      `ComfyUI /upload/image HTTP ${res.status} (${args.filename})`,
    )
  const body = (await res.json()) as {
    name?: string
    subfolder?: string
    type?: string
  }
  return {
    name: body.name ?? args.filename,
    subfolder: body.subfolder ?? args.subfolder ?? '',
    type: body.type === 'input' ? 'input' : (args.type ?? 'temp'),
  }
}

type NodeErrors = Record<
  string,
  {
    class_type?: string
    errors?: Array<{
      type?: string
      message?: string
      details?: string
      extra_info?: { input_name?: string; received_value?: unknown }
    }>
  }
>

/** `node_errors` → "노드 #7 LoraLoader: lora_name 'x' 없음; …" (first 3). */
export function formatNodeErrors(
  nodeErrors: NodeErrors,
  fallback?: string,
): string {
  const lines: Array<string> = []
  for (const [id, ne] of Object.entries(nodeErrors)) {
    for (const e of ne.errors ?? []) {
      const head = `노드 #${id} ${ne.class_type ?? ''}`.trimEnd()
      const input = e.extra_info?.input_name
      if (e.type === 'value_not_in_list' && input) {
        lines.push(
          `${head}: ${input} '${String(e.extra_info?.received_value ?? '')}' 없음`,
        )
      } else {
        const msg = [e.message, e.details].filter(Boolean).join(' — ')
        lines.push(`${head}: ${msg || '검증 오류'}`)
      }
    }
  }
  if (lines.length === 0) return fallback ?? 'ComfyUI가 워크플로를 거부했어요'
  const more = lines.length > 3 ? ` 외 ${lines.length - 3}개` : ''
  return lines.slice(0, 3).join('; ') + more
}

/**
 * Queue a prompt. `workflow` (the saved graph) goes into
 * `extra_data.extra_pnginfo` like ComfyUI's Run, so images saved by
 * SaveImage nodes carry the workflow.
 */
export async function queuePromptAt(
  url: string,
  prompt: ApiPrompt,
  workflow?: Record<string, unknown>,
): Promise<{ promptId: string }> {
  const res = await request(url, '/prompt', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt,
      client_id: CLIENT_ID,
      ...(workflow && { extra_data: { extra_pnginfo: { workflow } } }),
    }),
    timeoutMs: 30000,
  })
  let body: {
    prompt_id?: string
    node_errors?: NodeErrors
    error?: { message?: string; details?: string } | string
  } = {}
  try {
    body = await res.json()
  } catch {
    body = {}
  }
  const nodeErrors = body.node_errors ?? {}
  if (!res.ok || Object.keys(nodeErrors).length > 0 || !body.prompt_id) {
    const err = body.error
    const fallback =
      typeof err === 'string'
        ? err
        : [err?.message, err?.details].filter(Boolean).join(' — ') ||
          `ComfyUI /prompt HTTP ${res.status}`
    throw new ComfyError('validation', formatNodeErrors(nodeErrors, fallback))
  }
  return { promptId: body.prompt_id }
}

/** Best effort: stop this prompt (running or queued). */
export async function interruptAt(
  url: string,
  promptId: string,
): Promise<void> {
  const post = (p: string, body: unknown) =>
    request(url, p, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      timeoutMs: 5000,
    }).catch(() => undefined)
  await post('/queue', { delete: [promptId] })
  await post('/interrupt', { prompt_id: promptId })
}

/**
 * Is the prompt still in ComfyUI's queue (running or pending)? null =
 * unknown (request failed / unexpected answer): don't conclude anything.
 */
export async function inQueueAt(
  url: string,
  promptId: string,
): Promise<boolean | null> {
  try {
    const q = await json<{
      queue_running?: Array<Array<unknown>>
      queue_pending?: Array<Array<unknown>>
    }>(url, '/queue', 10000)
    if (!Array.isArray(q.queue_running) && !Array.isArray(q.queue_pending))
      return null
    return [...(q.queue_running ?? []), ...(q.queue_pending ?? [])].some(
      (item) => Array.isArray(item) && item[1] === promptId,
    )
  } catch {
    return null
  }
}

/** Stopped from ComfyUI (its Cancel/interrupt): execution_interrupted. */
function wasInterrupted(entry: HistoryEntry): boolean {
  return (
    entry.status?.status_str === 'error' &&
    !!entry.status.messages?.some((m) => m[0] === 'execution_interrupted') &&
    !entry.status.messages.some((m) => m[0] === 'execution_error')
  )
}

function executionError(entry: HistoryEntry): string | null {
  if (entry.status?.status_str !== 'error') return null
  const msg = entry.status.messages?.find(
    (m) => m[0] === 'execution_error',
  )?.[1]
  if (!msg) return 'ComfyUI 실행 중 오류가 났어요'
  const nodeType = typeof msg.node_type === 'string' ? msg.node_type : ''
  const head = `노드 #${String(msg.node_id ?? '?')} ${nodeType}`.trimEnd()
  const text =
    typeof msg.exception_message === 'string'
      ? msg.exception_message.trim()
      : '실행 오류'
  return loraMissingText(text) ?? snapRefErrorText(text) ?? `${head}: ${text}`
}

/**
 * Poll `/history/{id}` every `pollMs` until done. execution_error →
 * ComfyError('execution'); timeout → interrupt + ComfyError('timeout');
 * `isCancelled()` → interrupt + ComfyError('cancelled'). Stopped or
 * removed from ComfyUI's own UI: execution_interrupted → "실행이 중단됐어요";
 * every `queueCheckEvery` polls without history the prompt must still be
 * in `/queue`, else → "대기열에서 사라졌어요". (Our own cancel/pause never
 * gets there: it throws 'cancelled' right after interrupting.)
 */
export async function waitForHistoryAt(
  url: string,
  promptId: string,
  timeoutMs: number,
  isCancelled?: () => boolean,
  pollMs = 1000,
  queueCheckEvery = 10,
): Promise<HistoryEntry> {
  const end = Date.now() + timeoutMs
  const history = async () =>
    (
      await json<Record<string, HistoryEntry | undefined>>(
        url,
        `/history/${encodeURIComponent(promptId)}`,
        10000,
      )
    )[promptId]
  let polls = 0
  for (;;) {
    let entry = await history()
    polls++
    if (!entry && polls % queueCheckEvery === 0) {
      const queued = await inQueueAt(url, promptId)
      // finished between the two requests? look at the history once more
      if (queued === false) {
        entry = await history()
        if (!entry) {
          if (isCancelled?.()) throw new ComfyError('cancelled', MSG.cancelled)
          throw new ComfyError('execution', MSG.vanished)
        }
      }
    }
    if (entry) {
      if (wasInterrupted(entry)) {
        if (isCancelled?.()) throw new ComfyError('cancelled', MSG.cancelled)
        throw new ComfyError('execution', MSG.interrupted)
      }
      const err = executionError(entry)
      if (err) throw new ComfyError('execution', err)
      if (entry.status?.completed || entry.status?.status_str === 'success')
        return entry
    }
    if (isCancelled?.()) {
      await interruptAt(url, promptId)
      throw new ComfyError('cancelled', MSG.cancelled)
    }
    if (Date.now() >= end) {
      await interruptAt(url, promptId)
      throw new ComfyError('timeout', MSG.timeout(timeoutMs))
    }
    await sleep(pollMs)
  }
}

/** Images of the 87 output nodes (`ui.studio87_images` only). */
export function historyImages(
  entry: HistoryEntry,
  outputNodeIds: ReadonlyArray<string>,
): Array<ComfyImageRef> {
  const out: Array<ComfyImageRef> = []
  for (const id of outputNodeIds) {
    const imgs = entry.outputs?.[id]?.studio87_images
    if (!Array.isArray(imgs)) continue
    for (const im of imgs as Array<Partial<ComfyImageRef>>) {
      if (typeof im.filename !== 'string') continue
      out.push({
        filename: im.filename,
        subfolder: im.subfolder ?? '',
        type: im.type ?? 'temp',
      })
    }
  }
  return out
}

export async function fetchViewAt(
  url: string,
  file: ComfyImageRef,
): Promise<Uint8Array> {
  const q = new URLSearchParams({
    filename: file.filename,
    subfolder: file.subfolder,
    type: file.type,
  })
  const res = await request(url, `/view?${q}`, { timeoutMs: 60000 })
  if (!res.ok)
    throw new ComfyError(
      'http',
      `ComfyUI /view HTTP ${res.status} (${file.filename})`,
    )
  return new Uint8Array(await res.arrayBuffer())
}
