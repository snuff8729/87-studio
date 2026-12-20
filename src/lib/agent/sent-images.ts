/**
 * Which gallery images the model still receives as pictures (pure, spec §5.2):
 * only the newest 8 image refs after the compaction point are sent; older ones
 * become placeholder text. Used by the "sent to model" badge.
 */
import { MAX_HISTORY_IMAGES, collectImageRefs } from './history'
import type { AgentItem } from './types'

export function liveImageIds(
  items: Array<AgentItem>,
  compactedThroughSeq: number,
  max = MAX_HISTORY_IMAGES,
): Set<number> {
  const out = new Set<number>()
  for (const ref of collectImageRefs(items, compactedThroughSeq).slice(
    0,
    max,
  )) {
    if ('imageId' in ref) out.add(ref.imageId)
  }
  return out
}

/** Badge state of one image in a view_images row. */
export function imageSentState(
  sentAsImage: boolean,
  imageId: number,
  live: Set<number>,
): 'sent' | 'not-sent' {
  return sentAsImage && live.has(imageId) ? 'sent' : 'not-sent'
}
