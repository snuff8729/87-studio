/**
 * ComfyUI client bound to the configured URL (settings `comfy_url`),
 * with object_info caching and the sampler-list helper.
 */
import { eq } from 'drizzle-orm'
import { db } from '../db'
import { settings } from '../db/schema'
import {
  fetchViewAt,
  objectInfoAt,
  queuePromptAt,
  snapRefAdaptersAt,
  snapRefMossStatusAt,
  systemStatsAt,
  uploadImageAt,
  waitForHistoryAt,
} from './comfy-http'
import type { ComfyImageRef, HistoryEntry } from './comfy-http'
import type {
  ApiPrompt,
  ComfySnapRefStatus,
  ObjectInfo,
} from '@/lib/comfy-types'
import { comboList } from '@/lib/comfy-workflow-check'

export { ComfyError, historyImages, MSG as COMFY_MESSAGES } from './comfy-http'
export type { ComfyErrorKind, ComfyImageRef, HistoryEntry } from './comfy-http'

export const DEFAULT_COMFY_URL = 'http://127.0.0.1:8188'
const OBJECT_INFO_TTL = 60_000
/** after a failed object_info fetch, don't retry for this long */
const OBJECT_INFO_FAIL_TTL = 5_000
const SAMPLERS_CACHE_KEY = 'comfy_samplers_cache'

export function readSetting(key: string): string | null {
  return (
    db.select().from(settings).where(eq(settings.key, key)).get()?.value ?? null
  )
}

export function writeSetting(key: string, value: string | null): void {
  if (value === null) {
    db.delete(settings).where(eq(settings.key, key)).run()
    return
  }
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run()
}

export function getComfyUrl(): string {
  const v = readSetting('comfy_url')?.trim()
  return (v || DEFAULT_COMFY_URL).replace(/\/+$/, '')
}

export function systemStats(): Promise<{ version: string } | null> {
  return systemStatsAt(getComfyUrl())
}

let objectInfoCache: {
  url: string
  at: number
  value: ObjectInfo | null
} | null = null

let snapRefCache: {
  url: string
  at: number
  value: ComfySnapRefStatus | null
} | null = null

/** `${comfyUrl}|${sha256}` → uploaded `{ filename, imageType }` */
const uploadedRefCache = new Map<
  string,
  { filename: string; imageType: 'temp' | 'input' }
>()

export function invalidateObjectInfo(): void {
  objectInfoCache = null
  snapRefCache = null
}

export function clearUploadedRefCache(url?: string): void {
  if (!url) {
    uploadedRefCache.clear()
    return
  }
  const prefix = `${url}|`
  for (const k of uploadedRefCache.keys()) {
    if (k.startsWith(prefix)) uploadedRefCache.delete(k)
  }
}

export async function uploadComfyReferenceImage(
  hash: string,
  bytes: Uint8Array,
): Promise<{ filename: string; imageType: 'temp' | 'input' }> {
  const url = getComfyUrl()
  const key = `${url}|${hash}`
  const hit = uploadedRefCache.get(key)
  if (hit) return hit
  const filename = `ref_${hash.slice(0, 16)}.png`
  const uploaded = await uploadImageAt(url, {
    bytes,
    filename,
    subfolder: '87studio_refs',
    type: 'temp',
    overwrite: true,
  })
  const rel = uploaded.subfolder
    ? `${uploaded.subfolder}/${uploaded.name}`
    : uploaded.name
  const res = { filename: rel, imageType: uploaded.type }
  uploadedRefCache.set(key, res)
  return res
}

/**
 * Read-only SnapRef (Anima + Moss) diagnostics from ComfyUI. Returns null when
 * ComfyUI is unreachable.
 */
export async function getSnapRefStatus(
  force = false,
): Promise<ComfySnapRefStatus | null> {
  const url = getComfyUrl()
  const c = snapRefCache
  if (!force && c && c.url === url) {
    const ttl = c.value ? OBJECT_INFO_TTL : OBJECT_INFO_FAIL_TTL
    if (Date.now() - c.at < ttl) return c.value
  }
  const info = await getObjectInfo(force)
  if (!info) {
    snapRefCache = { url, at: Date.now(), value: null }
    return null
  }
  const animaInstalled = !!info.SnapRefSimple
  const mossInstalled = !!(info.SnapRefMossAdvanced || info.SnapRefMoss)
  const [animaRes, mossRes] = await Promise.all([
    animaInstalled ? snapRefAdaptersAt(url) : Promise.resolve(null),
    mossInstalled ? snapRefMossStatusAt(url) : Promise.resolve(null),
  ])
  const value: ComfySnapRefStatus = {
    anima: {
      installed: animaInstalled,
      adapters: animaRes?.adapters ?? {},
    },
    moss: {
      installed: mossInstalled,
      adapters: mossRes?.adapters ?? [],
      maxReferences: mossRes?.max_references ?? 4,
      mattingReady: Boolean(mossRes?.matting?.ready),
      ...(mossRes?.matting?.note || mossRes?.matting?.reason
        ? { mattingNote: mossRes.matting.note ?? mossRes.matting.reason }
        : {}),
    },
  }
  snapRefCache = { url, at: Date.now(), value }
  return value
}

export async function getObjectInfo(force = false): Promise<ObjectInfo | null> {
  const url = getComfyUrl()
  const c = objectInfoCache
  if (!force && c && c.url === url) {
    const ttl = c.value ? OBJECT_INFO_TTL : OBJECT_INFO_FAIL_TTL
    if (Date.now() - c.at < ttl) return c.value
  }
  const value = await objectInfoAt(url)
  objectInfoCache = { url, at: Date.now(), value }
  return value
}

export function queuePrompt(
  prompt: ApiPrompt,
  workflow?: Record<string, unknown>,
): Promise<{ promptId: string }> {
  return queuePromptAt(getComfyUrl(), prompt, workflow)
}

export function waitForHistory(
  promptId: string,
  timeoutMs: number,
  isCancelled?: () => boolean,
): Promise<HistoryEntry> {
  return waitForHistoryAt(getComfyUrl(), promptId, timeoutMs, isCancelled)
}

export function fetchView(file: ComfyImageRef): Promise<Uint8Array> {
  return fetchViewAt(getComfyUrl(), file)
}

function comboOf(spec: unknown): Array<string> | null {
  const list = comboList(spec)
  return list ? list.filter((x): x is string => typeof x === 'string') : null
}

/**
 * KSampler sampler/scheduler lists from object_info. The last good value
 * is kept in settings (`comfy_samplers_cache`) as the offline fallback.
 */
export async function getComfySamplerLists(): Promise<{
  samplers: Array<string>
  schedulers: Array<string>
} | null> {
  const info = await getObjectInfo()
  const req = info?.KSampler?.input?.required
  const samplers = comboOf(req?.sampler_name)
  const schedulers = comboOf(req?.scheduler)
  if (samplers?.length && schedulers?.length) {
    const value = { samplers, schedulers }
    const json = JSON.stringify(value)
    if (readSetting(SAMPLERS_CACHE_KEY) !== json)
      writeSetting(SAMPLERS_CACHE_KEY, json)
    return value
  }
  const cached = readSetting(SAMPLERS_CACHE_KEY)
  if (!cached) return null
  try {
    const v = JSON.parse(cached) as { samplers?: unknown; schedulers?: unknown }
    if (Array.isArray(v.samplers) && Array.isArray(v.schedulers))
      return {
        samplers: v.samplers as Array<string>,
        schedulers: v.schedulers as Array<string>,
      }
  } catch {
    // ignore a broken cache
  }
  return null
}
