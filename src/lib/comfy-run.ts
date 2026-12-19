/**
 * Building the per-image ComfyUI prompt from a queued workflow snapshot
 * (spec §2.6, §4.3).
 */
import { naiToSd } from './nai-to-sd'
import type { ResolvedPositions } from './character-positions'
import type { StyleFollowKey } from './style-bundles'
import type { WildcardPick } from './wildcard'
import type {
  ApiPrompt,
  CharacterEntry,
  ComfySnapshot,
  Studio87Values,
} from './comfy-types'
import type { ResolvedPrompts } from '@/server/services/prompt'

/** Character list JSON for the `characters` pin (87 Studio syntax). */
export function buildCharacterList(
  chars: ResolvedPrompts['characterPrompts'],
  positions: ResolvedPositions | undefined,
): Array<CharacterEntry> {
  const centers = positions?.useCoords ? positions.centers : undefined
  return chars.map((c, i) => {
    const center = centers?.[i]
    return {
      name: c.name,
      prompt: c.prompt,
      negative: c.negative,
      position: center ? { x: center.x, y: center.y } : null,
    }
  })
}

/** Prompts as sent to ComfyUI (NAI → SD syntax), recorded in image metadata. */
export interface ComfySentPrompts {
  prompt: string
  negative: string
  characters: Array<CharacterEntry>
}

export function sentPromptsOf(values: Studio87Values): ComfySentPrompts {
  return {
    prompt: naiToSd(values.prompt),
    negative: naiToSd(values.negative),
    characters: values.characters.map((c) => ({
      ...c,
      prompt: naiToSd(c.prompt),
      negative: naiToSd(c.negative),
    })),
  }
}

/**
 * Size/steps/cfg/cfgRescale the Params form shows when the project has no
 * value; a ComfyUI run sends the same so what the user sees is what is sent.
 * Sampler/scheduler have no default (unset = keep the workflow's widget).
 */
export const COMFY_PARAM_DEFAULTS = {
  width: 832,
  height: 1216,
  steps: 28,
  cfg: 5,
  cfgRescale: 0,
} as const

const finiteNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/** Numeric 87 input values from job parameters, falling back to the form defaults. */
export function comfyNumericValues(p: Record<string, unknown>): {
  width: number
  height: number
  steps: number
  cfg: number
  cfgRescale: number
} {
  const d = COMFY_PARAM_DEFAULTS
  return {
    width: finiteNum(p.width) ?? d.width,
    height: finiteNum(p.height) ?? d.height,
    steps: finiteNum(p.steps) ?? d.steps,
    cfg: finiteNum(p.scale) ?? d.cfg,
    cfgRescale: finiteNum(p.cfgRescale) ?? d.cfgRescale,
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/**
 * Copy of the snapshot's runnable prompt with the 87 input node's values
 * set and "control after generate" widgets applied for this run.
 * Values left undefined keep the node's widget (test) values; inputs that
 * are links are never touched.
 */
export function buildRunPrompt(
  snap: ComfySnapshot,
  values: Studio87Values,
  runIndex: number,
  random: () => number,
): { prompt: ApiPrompt; controlValues: Record<string, number> } {
  const prompt = structuredClone(snap.api)

  const input = prompt[snap.inputNodeId]
  if (input) {
    const sent = sentPromptsOf(values)
    const set: Record<string, unknown> = {
      prompt: sent.prompt,
      negative: sent.negative,
      characters: JSON.stringify(sent.characters),
      seed: values.seed,
      width: values.width,
      height: values.height,
      steps: values.steps,
      cfg: values.cfg,
      cfg_rescale: values.cfgRescale,
      sampler: values.sampler,
      scheduler: values.scheduler,
    }
    for (const [k, v] of Object.entries(set)) {
      if (v === undefined) continue
      if (Array.isArray(input.inputs[k])) continue // linked from elsewhere
      input.inputs[k] = v
    }
  }

  const controlValues: Record<string, number> = {}
  for (const c of snap.controls) {
    const node = prompt[c.nodeId]
    const cur = node?.inputs[c.input]
    if (typeof cur !== 'number') continue // missing or a link
    // JS numbers are exact only up to 2^53; seed max is often 2^64-1
    const max = Math.min(c.max, Number.MAX_SAFE_INTEGER)
    const min = Math.min(c.min, max)
    let next: number
    switch (c.mode) {
      case 'randomize':
        next = min + Math.floor(random() * (max - min + 1))
        break
      case 'increment':
        next = cur + runIndex
        break
      case 'decrement':
        next = cur - runIndex
        break
      default:
        next = cur
    }
    if (c.mode !== 'fixed') next = clamp(next, min, max)
    node.inputs[c.input] = next
    controlValues[`${c.nodeId}.${c.input}`] = next
  }
  return { prompt, controlValues }
}

export interface ComfyImageMetaArgs {
  snap: Pick<ComfySnapshot, 'workflowId' | 'name' | 'path'>
  promptId: string
  values: Studio87Values
  sentPrompts: ComfySentPrompts
  controlValues: Record<string, number>
  /** 87 Studio syntax (before conversion) */
  prompts: ResolvedPrompts
  positions?: ResolvedPositions
  wildcards?: Array<WildcardPick>
  style?: { bundle: string; applied: Array<StyleFollowKey> }
}

/**
 * Image metadata for a ComfyUI run (spec §2.7). `parameters` holds the
 * values actually sent (ComfyUI sampler/scheduler names); unset values
 * (widget kept) are left out.
 */
export function buildComfyImageMeta(a: ComfyImageMetaArgs) {
  const v = a.values
  const parameters: Record<string, string | number> = {
    width: v.width,
    height: v.height,
  }
  if (v.steps !== undefined) parameters.steps = v.steps
  if (v.cfg !== undefined) parameters.scale = v.cfg
  if (v.cfgRescale !== undefined) parameters.cfgRescale = v.cfgRescale
  if (v.sampler !== undefined) parameters.sampler = v.sampler
  if (v.scheduler !== undefined) parameters.scheduler = v.scheduler
  parameters.seed = v.seed
  return {
    engine: 'comfyui' as const,
    comfy: {
      workflowId: a.snap.workflowId,
      workflowName: a.snap.name,
      workflowPath: a.snap.path,
      promptId: a.promptId,
      sentPrompts: a.sentPrompts,
      controlValues: a.controlValues,
    },
    prompts: a.prompts,
    parameters,
    ...(a.positions && { characterPositions: a.positions }),
    ...(a.wildcards && a.wildcards.length > 0 && { wildcards: a.wildcards }),
    ...(a.style && { style: a.style }),
  }
}
