/** Client-safe URL helpers for agent images (pure). */

const ATTACHMENT_DIR = 'data/agent-attachments'

/** Logical upload path (`data/agent-attachments/<sid>/<f>.png`) → served URL. */
export function attachmentUrl(path: string): string {
  return `/api/agent-attachments/${path.replace(`${ATTACHMENT_DIR}/`, '')}`
}

/** Gallery image thumbnail URL (thumbnail when present, else the original). */
export function imageThumbUrl(
  thumbnailPath: string | null,
  filePath: string,
): string {
  if (thumbnailPath) {
    return `/api/thumbnails/${thumbnailPath.replace(/^data\/thumbnails\//, '')}`
  }
  return `/api/images/${filePath.replace(/^data\/images\//, '')}`
}
