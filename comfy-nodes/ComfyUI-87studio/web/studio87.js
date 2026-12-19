// 87 Studio — save hook.
// Every time a workflow that contains a "87 Studio Input" node is saved
// (Ctrl+S, menu Save, Save As, auto-save), write `extra.studio87` into the
// saved file: { id, path, api, fingerprint, version, controls }.
//
// Hook (see spec §4.4 "스파이크 결과", frontend 1.59.x): all save paths end in
// ComfyWorkflow.prototype.save(), which serializes changeTracker.activeState.
// We wrap it, run graphToPrompt() first and put the result into activeState.
import { app } from '../../scripts/app.js'
import { api } from '../../scripts/api.js'
import { fingerprintGraph } from './studio87-fingerprint.js'

const VERSION = 1
const INPUT_TYPE = 'Studio87Input'
const WORKFLOWS_PREFIX = 'workflows/'
const MODES = new Set(['fixed', 'increment', 'decrement', 'randomize'])
const state87 = (window.__studio87 = window.__studio87 ?? { patched: false })

function workflowStore() {
  return app.extensionManager?.workflow
}

function findWorkflowProto() {
  const store = workflowStore()
  const wf = store?.activeWorkflow ?? store?.workflows?.[0]
  let p = wf && Object.getPrototypeOf(wf)
  while (p && !Object.prototype.hasOwnProperty.call(p, 'promptSave')) p = Object.getPrototypeOf(p)
  return p
}

function relPath(p) {
  return p?.startsWith(WORKFLOWS_PREFIX) ? p.slice(WORKFLOWS_PREFIX.length) : p
}

async function fileExists(rel) {
  try {
    const r = await api.fetchApi(`/userdata/${encodeURIComponent(WORKFLOWS_PREFIX + rel)}`, { cache: 'no-store' })
    return r.status === 200
  } catch {
    return false
  }
}

// Same-id rule (spec 2.2): a recorded path that differs from the current one
// and still exists means this file is a copy → new id. Missing → rename/move.
async function resolveId(prev, path) {
  if (!prev?.id) return crypto.randomUUID()
  if (prev.path && prev.path !== path && (await fileExists(prev.path))) return crypto.randomUUID()
  return prev.id
}

function getLink(graph, id) {
  const links = graph?.links
  if (!links) return undefined
  return typeof links.get === 'function' ? links.get(id) : links[id]
}

function controlOf(widget) {
  const ctl = widget?.linkedWidgets?.find(
    (w) => w !== widget && typeof w.value === 'string' && Array.isArray(w.options?.values) && w.options.values.includes('randomize'),
  )
  if (!ctl) return null
  const mode = ctl.value === 'increment-wrap' ? 'increment' : ctl.value
  return MODES.has(mode) ? mode : null
}

// Walk the graph (and subgraphs) and collect "control after generate"
// widgets, keyed by execution node id (subgraph inner nodes: "outer:inner").
function collectControls(graph, apiOut, prefix = '', out = []) {
  for (const node of graph?.nodes ?? []) {
    if (node.subgraph && typeof node.isSubgraphNode === 'function' && node.isSubgraphNode())
      collectControls(node.subgraph, apiOut, `${prefix}${node.id}:`, out)
    if (node.type === INPUT_TYPE) continue
    for (const w of node.widgets ?? []) {
      if (typeof w.value !== 'number') continue
      const mode = controlOf(w)
      if (!mode) continue
      const min = Number.isFinite(w.options?.min) ? w.options.min : 0
      const max = Number.isFinite(w.options?.max) ? w.options.max : Number.MAX_SAFE_INTEGER
      const targets = []
      if (node.type === 'PrimitiveNode') {
        // Frontend-only node: map to the inputs its value flows into.
        for (const linkId of node.outputs?.[0]?.links ?? []) {
          const link = getLink(graph, linkId)
          const target = link && graph.getNodeById(link.target_id)
          const input = target?.inputs?.[link.target_slot]
          if (!target || !input || target.type === INPUT_TYPE) continue
          targets.push({ nodeId: `${prefix}${target.id}`, input: input.widget?.name ?? input.name })
        }
      } else targets.push({ nodeId: `${prefix}${node.id}`, input: w.name })
      for (const t of targets) {
        // Only inputs that carry a literal value in the runnable form.
        if (typeof apiOut[t.nodeId]?.inputs?.[t.input] !== 'number') continue
        if (out.some((c) => c.nodeId === t.nodeId && c.input === t.input)) continue
        out.push({ nodeId: t.nodeId, input: t.input, mode, min, max })
      }
    }
  }
  return out
}

// Cheap pre-check on the serialized state (root nodes + subgraph
// definitions): most saved workflows have no 87 input node, and for those
// the hook must not run graphToPrompt() or change anything.
function hasInputNode(state) {
  const isInput = (n) => n?.type === INPUT_TYPE
  if ((state?.nodes ?? []).some(isInput)) return true
  for (const sg of state?.definitions?.subgraphs ?? [])
    if ((sg?.nodes ?? []).some(isInput)) return true
  return false
}

async function beforeSave(wf) {
  const store = workflowStore()
  const activeState = wf.changeTracker?.activeState
  // graphToPrompt() describes the canvas graph = the active workflow only.
  // Proxy vs raw object differ, so compare by path (spec §4.4).
  if (!activeState || !wf.path || wf.path !== store?.activeWorkflow?.path) return
  if (!hasInputNode(activeState)) return
  const { output } = await app.graphToPrompt()
  if (!Object.values(output).some((n) => n?.class_type === INPUT_TYPE)) return
  const path = relPath(wf.path)
  const prev = activeState.extra?.studio87
  const studio87 = {
    id: await resolveId(prev, path),
    path,
    api: output,
    // hash what the file will contain (JSON round-trip drops undefined etc.)
    fingerprint: fingerprintGraph(JSON.parse(JSON.stringify(activeState))),
    version: VERSION,
    controls: collectControls(app.rootGraph ?? app.graph, output),
  }
  activeState.extra = { ...(activeState.extra ?? {}), studio87 }
  // keep the live graph in sync so the tab isn't marked modified after save
  const root = app.rootGraph ?? app.graph
  root.extra = root.extra ?? {}
  root.extra.studio87 = studio87
}

function tryPatch() {
  if (state87.patched) return
  const proto = findWorkflowProto()
  if (!proto || typeof proto.save !== 'function') return
  const original = proto.save
  proto.save = async function studio87Save(...args) {
    try {
      await beforeSave(this)
    } catch (e) {
      console.error('[studio87] could not record extra.studio87', e)
    }
    return original.apply(this, args)
  }
  state87.patched = true
  console.log('[studio87] save hook installed')
}

app.registerExtension({
  name: 'studio87.saveHook',
  setup() {
    tryPatch()
    setTimeout(tryPatch, 0)
  },
  afterConfigureGraph() {
    tryPatch()
  },
})
