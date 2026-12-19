/**
 * Finding a registered workflow's file by its uid (`extra.studio87.id`),
 * following renames/moves in the ComfyUI workflows folder.
 */

export interface WorkflowFileEntry {
  path: string
  mtimeMs: number
  uid: string | null
}

/**
 * lastPath still holds the uid → lastPath; else the newest file with the
 * uid; none → null.
 */
export function resolveWorkflowFile(
  entries: ReadonlyArray<WorkflowFileEntry>,
  uid: string,
  lastPath: string,
): { path: string } | null {
  const same = entries.filter((e) => e.uid === uid)
  if (same.length === 0) return null
  if (same.some((e) => e.path === lastPath)) return { path: lastPath }
  const newest = same.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a))
  return { path: newest.path }
}

/** uids present in 2+ files (copies made without the extension). */
export function duplicateUids(
  entries: ReadonlyArray<WorkflowFileEntry>,
): Set<string> {
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const e of entries) {
    if (!e.uid) continue
    if (seen.has(e.uid)) dup.add(e.uid)
    else seen.add(e.uid)
  }
  return dup
}

/** JSON with object keys sorted (stable comparison of runnable prompts). */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  )
}

interface SnapshotSource {
  uid: string
  api: unknown
}

/**
 * Retry refreshed `old` → `next`: a pending job's `resolved_parameters`
 * JSON gets `comfy` = `next` when its snapshot came from the same save
 * (same uid AND the same old runnable prompt). Anything else → null (leave
 * the job alone: another workflow, or a snapshot taken from another save).
 */
export function refreshedPendingParams(
  pendingJson: string,
  old: SnapshotSource,
  next: SnapshotSource,
): string | null {
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(pendingJson) as Record<string, unknown>
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || parsed.engine !== 'comfyui')
    return null
  const snap = parsed.comfy as Partial<SnapshotSource> | undefined
  if (!snap || snap.uid !== old.uid) return null
  if (stableJson(snap.api) !== stableJson(old.api)) return null
  return JSON.stringify({ ...parsed, comfy: next })
}
