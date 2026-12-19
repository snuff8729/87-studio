// Shared fingerprint spec (browser + Node, no dependencies).
// Hashes only the execution-relevant part of a saved ComfyUI workflow, so
// 87 Studio can tell whether `extra.studio87.api` still matches the graph.
// Excluded: extra, groups, pos, size, revision, view state, everything else.
// Test vectors: ./fingerprint.vectors.json (87 Studio's tests use them too).

function normNode(n) {
  return {
    id: n.id,
    type: n.type ?? null,
    mode: n.mode ?? 0,
    inputs: (n.inputs ?? []).map((i) => ({ name: i.name ?? null, link: i.link ?? null })),
    widgets_values: n.widgets_values ?? null,
  }
}

// Root graphs store links as arrays, subgraph definitions as objects.
function normLink(l) {
  if (Array.isArray(l)) return l.slice(0, 6)
  return [l.id, l.origin_id, l.origin_slot, l.target_id, l.target_slot, l.type ?? null]
}

const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

function normGraph(g) {
  const out = {
    nodes: (g.nodes ?? []).map(normNode).sort(byId),
    links: (g.links ?? []).map(normLink).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  }
  const subs = g.definitions?.subgraphs
  if (Array.isArray(subs) && subs.length)
    out.subgraphs = subs.map((s) => ({ id: s.id, ...normGraph(s) })).sort(byId)
  return out
}

function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`
}

// cyrb53 (public domain, bryc) — 53-bit string hash.
function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** @param {object} workflow saved workflow JSON (as parsed from the file) @returns {string} */
export function fingerprintGraph(workflow) {
  return cyrb53(stableStringify(normGraph(workflow ?? {}))).toString(16).padStart(14, '0')
}
