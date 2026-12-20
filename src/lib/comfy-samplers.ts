/**
 * NAI sampler/scheduler names → ComfyUI KSampler names, and which sampler a
 * style gives a ComfyUI run. Spec §2.4. The `…ToComfy` helpers return
 * undefined when the mapped name is not in `available` (then the project
 * value is kept).
 */
import type { StyleParams } from '@/lib/style-bundles'

const SAMPLER_MAP: Record<string, string> = {
  k_euler_ancestral: 'euler_ancestral',
  k_euler: 'euler',
  k_dpmpp_2m: 'dpmpp_2m',
  k_dpmpp_2s_ancestral: 'dpmpp_2s_ancestral',
  k_dpmpp_sde: 'dpmpp_sde',
  k_dpmpp_2m_sde: 'dpmpp_2m_sde',
  ddim_v3: 'ddim',
}

const SCHEDULER_MAP: Record<string, string> = {
  native: 'normal',
}

/** The ComfyUI name a NAI sampler maps to (not checked against a list) */
export const comfySamplerNameFor = (nai: string): string =>
  SAMPLER_MAP[nai] ?? nai

/** The ComfyUI name a NAI scheduler maps to (not checked against a list) */
export const comfySchedulerNameFor = (nai: string): string =>
  SCHEDULER_MAP[nai] ?? nai

export function naiSamplerToComfy(
  name: string,
  available: ReadonlyArray<string>,
): string | undefined {
  const mapped = comfySamplerNameFor(name)
  return available.includes(mapped) ? mapped : undefined
}

export function naiSchedulerToComfy(
  name: string,
  available: ReadonlyArray<string>,
): string | undefined {
  const mapped = comfySchedulerNameFor(name)
  return available.includes(mapped) ? mapped : undefined
}

/**
 * Sampler / scheduler a style gives a ComfyUI run, per item: the style's own
 * ComfyUI name → its NovelAI name mapped to a ComfyUI name in `lists` →
 * undefined (the project value is kept).
 */
export function styleComfySampler(
  params: StyleParams,
  lists: {
    samplers: ReadonlyArray<string>
    schedulers: ReadonlyArray<string>
  } | null,
): { sampler?: string; scheduler?: string } {
  const sampler =
    params.comfySampler ??
    (params.sampler
      ? naiSamplerToComfy(params.sampler, lists?.samplers ?? [])
      : undefined)
  const scheduler =
    params.comfyScheduler ??
    (params.scheduler
      ? naiSchedulerToComfy(params.scheduler, lists?.schedulers ?? [])
      : undefined)
  return {
    ...(sampler && { sampler }),
    ...(scheduler && { scheduler }),
  }
}
