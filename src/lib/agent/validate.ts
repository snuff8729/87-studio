/**
 * Input checks for the agent server functions (pure). Server fn validators
 * receive whatever the client sent, so ids must be checked before they reach
 * SQL or file paths (`data/agent-attachments/<sessionId>`).
 */
import type { Attachment, ScreenContext } from './types'

export class AgentInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentInputError'
  }
}

/** A positive safe integer (session ids, seqs, image ids). */
export function posInt(v: unknown, name = 'id'): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) {
    return v
  }
  throw new AgentInputError(`Invalid ${name}`)
}

/** `null` / `undefined` → null, else a positive integer. */
export function optPosInt(v: unknown, name = 'id'): number | null {
  return v == null ? null : posInt(v, name)
}

/** A non-negative safe integer (`after` cursors). */
export function nonNegInt(v: unknown, name = 'value'): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v
  throw new AgentInputError(`Invalid ${name}`)
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Queued message ids are `crypto.randomUUID()` strings. */
export function queuedId(v: unknown): string {
  if (typeof v === 'string' && UUID_RE.test(v)) return v
  throw new AgentInputError('Invalid queued message id')
}

export function str(v: unknown, name: string, max = 100_000): string {
  if (typeof v === 'string' && v.length <= max) return v
  throw new AgentInputError(`Invalid ${name}`)
}

export function optStr(
  v: unknown,
  name: string,
  max = 100_000,
): string | undefined {
  return v === undefined || v === null ? undefined : str(v, name, max)
}

export function bool(v: unknown, name: string): boolean {
  if (typeof v === 'boolean') return v
  throw new AgentInputError(`Invalid ${name}`)
}

export function optBool(v: unknown, name: string): boolean | undefined {
  return v === undefined ? undefined : bool(v, name)
}

/** A plain object (validators start from this). */
export function obj(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return v as Record<string, unknown>
  }
  throw new AgentInputError('Invalid input')
}

const UPLOAD_PATH_RE =
  /^data\/agent-attachments\/\d+\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i

/** A reported screen: a plain object with string route/title, size-capped. */
export function screen(v: unknown): ScreenContext {
  const o = obj(v)
  str(o.route, 'screen route', 2000)
  str(o.title ?? '', 'screen title', 2000)
  if (JSON.stringify(o).length > 50_000) {
    throw new AgentInputError('Screen report is too large')
  }
  return o as unknown as ScreenContext
}

/** Message attachments (≤ 16): screen, gallery image id, or an upload path of ours. */
export function attachments(v: unknown): Array<Attachment> {
  if (v == null) return []
  if (!Array.isArray(v) || v.length > 16) {
    throw new AgentInputError('Invalid attachments')
  }
  return v.map((a): Attachment => {
    const o = obj(a)
    if (o.type === 'screen') return { type: 'screen', screen: screen(o.screen) }
    if (o.type === 'image') {
      return { type: 'image', imageId: posInt(o.imageId, 'image id') }
    }
    if (o.type === 'upload') {
      const path = str(o.path, 'attachment path', 300)
      if (!UPLOAD_PATH_RE.test(path)) {
        throw new AgentInputError('Invalid attachment path')
      }
      return {
        type: 'upload',
        path,
        width: nonNegInt(o.width, 'width'),
        height: nonNegInt(o.height, 'height'),
      }
    }
    throw new AgentInputError('Invalid attachment')
  })
}
