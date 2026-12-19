/**
 * Building the per-image ComfyUI prompt from a queued workflow snapshot
 * (spec §2.6, §4.3).
 */
import { naiToSd } from './nai-to-sd'
import type { ResolvedPositions } from './character-positions'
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
    const set: Record<string, unknown> = {
      prompt: naiToSd(values.prompt),
      negative: naiToSd(values.negative),
      characters: JSON.stringify(
        values.characters.map((c) => ({
          ...c,
          prompt: naiToSd(c.prompt),
          negative: naiToSd(c.negative),
        })),
      ),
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
