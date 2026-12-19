/**
 * Shared types/constants for the ComfyUI engine (pure; client + server).
 * Node/pin names are fixed by the 87 Studio node pack
 * (`comfy-nodes/ComfyUI-87studio/nodes.py`).
 */

/** Must equal `__version__` in comfy-nodes/ComfyUI-87studio/__init__.py */
export const STUDIO87_NODES_VERSION = 2
export const INPUT_CLASS = 'Studio87Input'
export const OUTPUT_CLASS = 'Studio87Output'
export const LORA_CLASS = 'Studio87Lora'
/** Output pins of the 87 input node, in slot order (index 0–12). */
export const INPUT_PINS = [
  'prompt',
  'negative',
  'combined_prompt',
  'combined_negative',
  'characters',
  'seed',
  'width',
  'height',
  'steps',
  'cfg',
  'cfg_rescale',
  'sampler',
  'scheduler',
] as const
export type InputPin = (typeof INPUT_PINS)[number]

/** ComfyUI runnable ("API") prompt: node id → node. Links are `[nodeId, slot]`. */
export type ApiPrompt = Record<
  string,
  {
    class_type: string
    inputs: Record<string, unknown>
    _meta?: { title?: string }
  }
>

export interface ComfyControl {
  nodeId: string
  input: string
  mode: 'randomize' | 'increment' | 'decrement' | 'fixed'
  min: number
  max: number
}

/** `extra.studio87` written by the node pack's save hook (web/studio87.js). */
export interface Studio87Extra {
  id: string
  path: string
  api: ApiPrompt
  fingerprint: string
  version: number
  controls: Array<ComfyControl>
}

export type ObjectInfo = Record<
  string,
  {
    input: {
      required?: Record<string, Array<unknown>>
      optional?: Record<string, Array<unknown>>
    }
    output_name?: Array<string>
    output_node?: boolean
  }
>

export type WorkflowStatus =
  | 'ok'
  | 'no87'
  | 'needsSave'
  | 'missingNodes'
  | 'missingFile'

export interface WorkflowIssue {
  code:
    | 'noInput'
    | 'multipleInputs'
    | 'noOutput'
    | 'notSaved'
    | 'staleSave'
    | 'missingNode'
    /** warning only: the status stays ok */
    | 'badValue'
    | 'missingFile'
  nodeId?: string
  nodeType?: string
  input?: string
  value?: string
}

export interface WorkflowCheck {
  status: WorkflowStatus
  /** ComfyUI was not reachable: only file-based checks ran */
  offline: boolean
  issues: Array<WorkflowIssue>
  /** seed/noise_seed "control after generate" widgets not fed by the 87 seed pin */
  uncontrolledSeeds: number
  connectedPins: Array<InputPin>
  /** The workflow has a 87 LoRA node (`Studio87Lora`); no effect on status */
  hasLoraNode: boolean
}

/** Copy of a workflow taken at queue time (`resolved_parameters.comfy`). */
export interface ComfySnapshot {
  workflowId: number
  uid: string
  name: string
  path: string
  api: ApiPrompt
  inputNodeId: string
  outputNodeIds: Array<string>
  connectedPins: Array<InputPin>
  controls: Array<ComfyControl>
  /**
   * The saved graph without `extra.studio87`, sent as
   * `extra_data.extra_pnginfo.workflow` like ComfyUI's Run (absent in
   * snapshots taken before this field existed)
   */
  workflow?: Record<string, unknown>
}

export interface CharacterEntry {
  name: string
  prompt: string
  negative: string
  position: { x: number; y: number } | null
}

/** Values 87 Studio puts into the 87 input node; undefined = keep widget value. */
export interface Studio87Values {
  prompt: string
  negative: string
  characters: Array<CharacterEntry>
  seed: number
  width: number
  height: number
  steps?: number
  cfg?: number
  cfgRescale?: number
  sampler?: string
  scheduler?: string
  /** 87 LoRA nodes' list (`Studio87Lora.loras`); undefined = empty list */
  loras?: Array<{ name: string; strength: number }>
}
