/**
 * Checking a saved ComfyUI workflow file for use by 87 Studio (spec §2.3).
 *
 * Status priority: no87 > needsSave > missingNodes > ok.
 * All issues found are returned (the UI shows the first few).
 * Combo values missing from /object_info (`badValue`) are warnings only:
 * the status stays `ok` (ComfyUI skips the list check for inputs a node
 * validates itself, e.g. LoadImage `pasted/x.png`; its /prompt validation
 * decides at run time).
 * `objectInfo === null` = ComfyUI offline: only file checks run.
 */
import { fingerprintGraph } from './comfy-fingerprint'
import {
  INPUT_CLASS,
  INPUT_PINS,
  LORA_CLASS,
  OUTPUT_CLASS,
  REF_CLASS,
} from './comfy-types'
import { inspectApiRefNode } from './comfy-refs'
import type {
  ApiPrompt,
  ComfyControl,
  InputPin,
  ObjectInfo,
  Studio87Extra,
  WorkflowCheck,
  WorkflowIssue,
  WorkflowStatus,
} from './comfy-types'

const SEED_INPUTS = new Set(['seed', 'noise_seed'])
/** LiteGraph node modes that do not run: 2 = muted ("never"), 4 = bypassed */
const INACTIVE_MODES = new Set([2, 4])

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isLink = (v: unknown): v is [string | number, number] =>
  Array.isArray(v) && v.length === 2 && typeof v[1] === 'number'

/** Exactly one 87 input node → its id, else null. */
export function findInputNode(api: ApiPrompt): string | null {
  const ids = Object.keys(api).filter(
    (id) => api[id]?.class_type === INPUT_CLASS,
  )
  return ids.length === 1 ? ids[0] : null
}

export function outputNodeIds(api: ApiPrompt): Array<string> {
  return Object.keys(api).filter((id) => api[id]?.class_type === OUTPUT_CLASS)
}

/** Pins of the 87 input node that feed some other node, in pin order. */
export function connectedPins(
  api: ApiPrompt,
  inputNodeId: string,
): Array<InputPin> {
  const used = new Set<number>()
  for (const node of Object.values(api)) {
    for (const v of Object.values(node?.inputs ?? {})) {
      if (isLink(v) && String(v[0]) === inputNodeId) used.add(v[1])
    }
  }
  return INPUT_PINS.filter((_, i) => used.has(i))
}

function parseExtra(file: Obj): Studio87Extra | undefined {
  const extra = isObj(file.extra) ? file.extra.studio87 : undefined
  if (!isObj(extra)) return undefined
  const { id, path, api, fingerprint, version, controls } = extra
  if (
    typeof id !== 'string' ||
    !id ||
    !isObj(api) ||
    typeof fingerprint !== 'string'
  )
    return undefined
  for (const node of Object.values(api)) {
    if (
      !isObj(node) ||
      typeof node.class_type !== 'string' ||
      !isObj(node.inputs)
    )
      return undefined
  }
  const ctl: Array<ComfyControl> = Array.isArray(controls)
    ? controls.filter(
        (c): c is ComfyControl =>
          isObj(c) &&
          typeof c.nodeId === 'string' &&
          typeof c.input === 'string' &&
          ['randomize', 'increment', 'decrement', 'fixed'].includes(
            c.mode as string,
          ) &&
          typeof c.min === 'number' &&
          typeof c.max === 'number',
      )
    : []
  return {
    id,
    path: typeof path === 'string' ? path : '',
    api: api as ApiPrompt,
    fingerprint,
    version: typeof version === 'number' ? version : 0,
    controls: ctl,
  }
}

/** Graph node types (root + subgraph definitions), skipping muted/bypassed. */
function graphNodeTypes(file: Obj): Array<string> {
  const types: Array<string> = []
  const walk = (g: unknown) => {
    if (!isObj(g)) return
    if (Array.isArray(g.nodes)) {
      for (const n of g.nodes) {
        if (!isObj(n) || typeof n.type !== 'string') continue
        if (INACTIVE_MODES.has(n.mode as number)) continue
        types.push(n.type)
      }
    }
    const subs = isObj(g.definitions) ? g.definitions.subgraphs : undefined
    if (Array.isArray(subs)) subs.forEach(walk)
  }
  walk(file)
  return types
}

function no87Issues(inputs: number, outputs: number): Array<WorkflowIssue> {
  const issues: Array<WorkflowIssue> = []
  if (inputs === 0) issues.push({ code: 'noInput' })
  else if (inputs > 1) issues.push({ code: 'multipleInputs' })
  if (outputs === 0) issues.push({ code: 'noOutput' })
  return issues
}

/** COMBO list of an object_info input spec, or null when not a list. */
export function comboList(spec: unknown): Array<unknown> | null {
  if (!Array.isArray(spec)) return null
  if (Array.isArray(spec[0])) return spec[0]
  if (spec[0] === 'COMBO' && isObj(spec[1]) && Array.isArray(spec[1].options))
    return spec[1].options
  return null
}

function nodeIssues(
  api: ApiPrompt,
  objectInfo: ObjectInfo,
): {
  missing: Array<WorkflowIssue>
  bad: Array<WorkflowIssue>
} {
  const missing: Array<WorkflowIssue> = []
  const bad: Array<WorkflowIssue> = []
  for (const [nodeId, node] of Object.entries(api)) {
    const info = objectInfo[node.class_type]
    if (!info) {
      missing.push({ code: 'missingNode', nodeId, nodeType: node.class_type })
      continue
    }
    // 87 Studio overwrites the input/reference nodes' values on every run
    if (node.class_type === INPUT_CLASS || node.class_type === REF_CLASS)
      continue
    const specs = { ...info.input?.optional, ...info.input?.required }
    for (const [input, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value)) continue // link
      if (typeof value !== 'string' && typeof value !== 'number') continue
      const list = comboList(specs[input])
      if (!list) continue
      if (!list.includes(value))
        bad.push({
          code: 'badValue',
          nodeId,
          nodeType: node.class_type,
          input,
          value: String(value),
        })
    }
  }
  return { missing, bad }
}

function countUncontrolledSeeds(
  extra: Studio87Extra,
  inputNodeId: string | null,
): number {
  return extra.controls.filter((c) => {
    if (!SEED_INPUTS.has(c.input)) return false
    const v = extra.api[c.nodeId]?.inputs?.[c.input]
    return !(isLink(v) && String(v[0]) === inputNodeId)
  }).length
}

export function checkWorkflow(
  file: unknown,
  objectInfo: ObjectInfo | null,
): WorkflowCheck & { extra?: Studio87Extra } {
  const offline = objectInfo === null
  const result = (
    status: WorkflowStatus,
    issues: Array<WorkflowIssue>,
    rest: Partial<WorkflowCheck> & { extra?: Studio87Extra } = {},
  ) => ({
    status,
    offline,
    issues,
    uncontrolledSeeds: 0,
    connectedPins: [],
    hasLoraNode: false,
    hasRefNode: false,
    refBackendHint: 'unknown' as const,
    ...rest,
  })

  if (!isObj(file))
    return result('no87', [{ code: 'noInput' }, { code: 'noOutput' }])

  const parsed = parseExtra(file)
  let fresh = false
  if (parsed) {
    try {
      fresh = fingerprintGraph(file) === parsed.fingerprint
    } catch {
      fresh = false
    }
  }

  // 87 node presence: the runnable copy is exact when it is current;
  // otherwise use the saved graph.
  let inputs: number
  let outputs: number
  let hasLoraNode: boolean
  let hasRefNode: boolean
  let refBackendHint: WorkflowCheck['refBackendHint'] = 'unknown'
  let refDefaultAdapter: string | undefined
  if (parsed && fresh) {
    const nodes = Object.values(parsed.api)
    inputs = nodes.filter((n) => n.class_type === INPUT_CLASS).length
    outputs = outputNodeIds(parsed.api).length
    hasLoraNode = nodes.some((n) => n.class_type === LORA_CLASS)
    const refInfo = inspectApiRefNode(parsed.api)
    hasRefNode = refInfo.hasRefNode
    refBackendHint = refInfo.backendHint
    refDefaultAdapter = refInfo.defaultAdapter
  } else {
    const types = graphNodeTypes(file)
    inputs = types.filter((t) => t === INPUT_CLASS).length
    outputs = types.filter((t) => t === OUTPUT_CLASS).length
    hasLoraNode = types.includes(LORA_CLASS)
    hasRefNode = types.includes(REF_CLASS)
  }
  const refMeta = {
    hasLoraNode,
    hasRefNode,
    refBackendHint,
    ...(refDefaultAdapter ? { refDefaultAdapter } : {}),
  }
  const no87 = no87Issues(inputs, outputs)
  if (no87.length) return result('no87', no87, refMeta)

  if (!parsed) return result('needsSave', [{ code: 'notSaved' }], refMeta)
  if (!fresh) return result('needsSave', [{ code: 'staleSave' }], refMeta)

  const inputNodeId = findInputNode(parsed.api)
  const rest = {
    extra: parsed,
    ...refMeta,
    uncontrolledSeeds: countUncontrolledSeeds(parsed, inputNodeId),
    connectedPins: inputNodeId ? connectedPins(parsed.api, inputNodeId) : [],
  }
  if (offline) return result('ok', [], rest)

  const { missing, bad } = nodeIssues(parsed.api, objectInfo)
  // missing values are warnings: they never block (status stays ok)
  const status: WorkflowStatus = missing.length ? 'missingNodes' : 'ok'
  return result(status, [...missing, ...bad], rest)
}

/** One Korean line per issue (spec §2.3 wording); save issues collapse to one. */
/** ok status with warnings (missing combo values) only. */
export function hasWarnings(check: {
  status: WorkflowStatus
  issues: ReadonlyArray<WorkflowIssue>
}): boolean {
  return check.status === 'ok' && check.issues.length > 0
}

function issueLine(i: WorkflowIssue): string {
  switch (i.code) {
    case 'noInput':
      return '87 입력 노드 없음'
    case 'multipleInputs':
      return '87 입력 노드가 2개 이상'
    case 'noOutput':
      return '87 출력 노드 없음'
    case 'notSaved':
    case 'staleSave':
      return 'ComfyUI에서 열어 저장해 주세요'
    case 'missingNode':
      return `ComfyUI에 없는 노드: ${i.nodeType ?? '?'} (노드 #${i.nodeId ?? '?'})`
    case 'badValue':
      return `없는 값: ${i.nodeType ?? '?'} #${i.nodeId ?? '?'} ${i.input ?? '?'} = ${i.value ?? ''}`
    case 'missingFile':
      return '파일 없음'
  }
}

/** Human-readable issue lines: duplicates removed, at most `max` + "외 N개". */
export function describeIssues(
  issues: ReadonlyArray<WorkflowIssue>,
  max = 5,
): Array<string> {
  const lines = [...new Set(issues.map(issueLine))]
  if (lines.length <= max) return lines
  return [...lines.slice(0, max), `외 ${lines.length - max}개`]
}
