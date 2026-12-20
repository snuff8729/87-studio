/**
 * "Save as bundle": turn an image's prompt + generation settings (a stored
 * gallery image, or metadata parsed from an uploaded NAI image) into the
 * draft of a style or text bundle. Pure logic for the dialog.
 */
import type { NAIMetadata } from '@/lib/nai-metadata'
import type { StyleEngine, StyleParams } from '@/lib/style-bundles'
import type { LoraEntry } from '@/lib/loras'
import { naiMetadataToParams, naiMetadataToPrompts } from '@/lib/nai-import'
import { sanitizeStyleParams } from '@/lib/style-bundles'
import { sanitizeLoras } from '@/lib/loras'

/** Setting groups offered as checkboxes (a style stores them per group) */
export const SAVE_STYLE_SETTING_KEYS = [
  'size',
  'steps',
  'scale',
  'cfgRescale',
  'sampler',
] as const
export type SaveStyleSettingKey = (typeof SAVE_STYLE_SETTING_KEYS)[number]

const GROUP_FIELDS: Record<SaveStyleSettingKey, Array<keyof StyleParams>> = {
  size: ['width', 'height'],
  steps: ['steps'],
  scale: ['scale'],
  cfgRescale: ['cfgRescale'],
  sampler: ['sampler', 'scheduler', 'comfySampler', 'comfyScheduler'],
}

/**
 * A ComfyUI image's sampler / scheduler are ComfyUI names: keep them as the
 * style's ComfyUI values (the NovelAI ones stay unset)
 */
function comfyNames(params: StyleParams): StyleParams {
  const { sampler, scheduler, ...rest } = params
  return {
    ...rest,
    ...(sampler && { comfySampler: sampler }),
    ...(scheduler && { comfyScheduler: scheduler }),
  }
}

export interface BundleDraftSource {
  /** The image's engine: the style is made for it */
  engine: StyleEngine
  /** General prompt (character prompts are not included) */
  prompt: string
  negative: string
  /** Every setting the image carries (sanitized) */
  params: StyleParams
  /**
   * ComfyUI image: LoRAs it used that came from the project / scene / style
   * bundles (character LoRAs left out), with their turned-on keywords
   */
  loras?: Array<LoraEntry>
}

/** `metadata.loras` without the character LoRAs */
export function styleLorasFromMetadata(value: unknown): Array<LoraEntry> {
  if (!Array.isArray(value)) return []
  return sanitizeLoras(
    value.filter(
      (v) =>
        v &&
        typeof v === 'object' &&
        (v as { from?: unknown }).from !== 'character',
    ),
  )
}

/** Metadata parsed from an uploaded NAI image (PNG tEXt / stealth alpha) */
export function draftFromNaiMetadata(metadata: NAIMetadata): BundleDraftSource {
  const prompts = naiMetadataToPrompts(metadata)
  const { parameters } = naiMetadataToParams(metadata)
  // 87 Studio ComfyUI image: LoRAs from its `87studio` chunk
  const loras = styleLorasFromMetadata(metadata.studio87?.loras)
  let params = sanitizeStyleParams(parameters)
  // …and its ComfyUI sampler / scheduler names (the A1111 text has no
  // NovelAI names for them)
  if (metadata.studio87?.engine === 'comfyui') {
    const stored = sanitizeStyleParams(metadata.studio87.parameters)
    params = comfyNames({
      ...params,
      sampler: stored.sampler,
      scheduler: stored.scheduler,
    })
  }
  return {
    engine: metadata.studio87?.engine === 'comfyui' ? 'comfyui' : 'nai',
    prompt: prompts.generalPrompt,
    negative: prompts.negativePrompt,
    params,
    ...(loras.length > 0 && { loras }),
  }
}

/** `generated_images.metadata` (JSON string or parsed): prompts + parameters */
export function draftFromStoredMetadata(stored: unknown): BundleDraftSource {
  let meta: any = stored
  if (typeof stored === 'string') {
    try {
      meta = JSON.parse(stored)
    } catch {
      meta = null
    }
  }
  const prompts = meta?.prompts ?? {}
  const all = sanitizeStyleParams(meta?.parameters)
  // ComfyUI images store ComfyUI sampler/scheduler names
  const params = meta?.engine === 'comfyui' ? comfyNames(all) : all
  const loras = styleLorasFromMetadata(meta?.loras)
  return {
    engine: meta?.engine === 'comfyui' ? 'comfyui' : 'nai',
    prompt:
      typeof prompts.generalPrompt === 'string' ? prompts.generalPrompt : '',
    negative:
      typeof prompts.negativePrompt === 'string' ? prompts.negativePrompt : '',
    params,
    ...(loras.length > 0 && { loras }),
  }
}

/** Setting groups the image actually has a value for, in display order */
export function availableStyleSettings(
  params: StyleParams,
): Array<SaveStyleSettingKey> {
  return SAVE_STYLE_SETTING_KEYS.filter((k) =>
    GROUP_FIELDS[k].some((f) => params[f] != null),
  )
}

/** Keep only the checked groups */
export function pickStyleParams(
  params: StyleParams,
  selected: ReadonlyArray<SaveStyleSettingKey>,
): StyleParams {
  const out: StyleParams = {}
  for (const k of selected) {
    for (const f of GROUP_FIELDS[k]) {
      if (params[f] != null) (out as Record<string, unknown>)[f] = params[f]
    }
  }
  return out
}

/** Bundle names are unique (exact match after trimming) */
export function isDuplicateBundleName(
  name: string,
  existing: ReadonlyArray<string>,
): boolean {
  const n = name.trim()
  return n !== '' && existing.includes(n)
}
