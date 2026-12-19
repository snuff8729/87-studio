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
