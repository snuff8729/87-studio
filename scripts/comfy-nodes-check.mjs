// Checks the 87 Studio ComfyUI node pack against the throwaway test instance
// (scripts/comfy-test-instance.mjs, port 8189). Never talks to 8188.
//   node scripts/comfy-nodes-check.mjs          # runtime: object_info + /prompt run
//   node scripts/comfy-nodes-check.mjs --ui     # + browser: save hook / extra.studio87
//   --keep                                       # leave the test instance running
// Env: PW_CORE (playwright-core index.mjs), CHROME, plus comfy-test-instance.mjs env.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { TMP, URL_BASE, start, stop } from './comfy-test-instance.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '..', 'comfy-nodes', 'ComfyUI-87studio')
const DEST = path.join(TMP, 'custom_nodes', 'ComfyUI-87studio')
const WF_DIR = path.join(TMP, 'user', 'default', 'workflows')
const args = new Set(process.argv.slice(2))

const PINS = [
  'prompt', 'negative', 'combined_prompt', 'combined_negative', 'characters',
  'seed', 'width', 'height', 'steps', 'cfg', 'cfg_rescale', 'sampler', 'scheduler',
]
let failures = 0
function check(ok, msg) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`)
  if (!ok) failures++
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const getJson = async (p) => (await fetch(`${URL_BASE}${p}`)).json()

async function installAndRestart() {
  await stop()
  fs.rmSync(DEST, { recursive: true, force: true })
  // spike leftovers would double-wrap the save hook
  fs.rmSync(path.join(TMP, 'custom_nodes', 'studio87-spike'), { recursive: true, force: true })
  if (fs.existsSync(SRC)) fs.cpSync(SRC, DEST, { recursive: true })
  else console.log(`(node pack folder missing: ${SRC})`)
  await start()
}

async function runtimeChecks() {
  const info = await getJson('/object_info')
  const inp = info.Studio87Input
  const out = info.Studio87Output
  check(!!inp, 'Studio87Input registered')
  check(!!out, 'Studio87Output registered')
  if (!inp || !out) return
  check(JSON.stringify(inp.output_name) === JSON.stringify(PINS), `Studio87Input output pins = ${inp.output_name}`)
  check(inp.category === '87 Studio' && out.category === '87 Studio', 'category "87 Studio"')
  check(out.output_node === true, 'Studio87Output output_node')
  check(inp.display_name === '87 Studio Input' && out.display_name === '87 Studio Output', 'display names')
  const ks = info.KSampler.input.required
  check(
    JSON.stringify(inp.output[11]) === JSON.stringify(ks.sampler_name[0]) &&
      JSON.stringify(inp.output[12]) === JSON.stringify(ks.scheduler[0]),
    'sampler/scheduler pin types match KSampler combos',
  )

  const chars = JSON.stringify([{ name: 'A', prompt: 'girl', negative: '', position: null }])
  const inputs = {
    prompt: 'x', negative: 'bad', characters: chars, seed: 1, width: 832, height: 1216,
    steps: 28, cfg: 5, cfg_rescale: 0, sampler: ks.sampler_name[0][0], scheduler: ks.scheduler[0][0],
  }
  const prompt = {
    1: { class_type: 'Studio87Input', inputs },
    2: { class_type: 'EmptyImage', inputs: { width: 64, height: 64, batch_size: 1, color: 0 } },
    3: { class_type: 'Studio87Output', inputs: { images: ['2', 0] } },
    4: { class_type: 'PreviewAny', inputs: { source: ['1', 2] } },
    5: { class_type: 'PreviewAny', inputs: { source: ['1', 3] } },
  }
  const res = await fetch(`${URL_BASE}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, client_id: 'studio87-check' }),
  })
  const body = await res.json()
  check(res.ok && body.prompt_id, `/prompt accepted (${res.status} ${JSON.stringify(body.node_errors ?? body.error ?? '')})`)
  if (!body.prompt_id) return
  let entry
  for (let i = 0; i < 120 && !entry; i++) {
    const h = await getJson(`/history/${body.prompt_id}`)
    entry = h[body.prompt_id]
    if (!entry) await sleep(500)
  }
  check(!!entry && entry.status?.status_str === 'success', `history status ${entry?.status?.status_str}`)
  if (!entry) return
  const imgs = entry.outputs?.['3']?.studio87_images ?? []
  check(imgs.length === 1 && imgs[0].type === 'temp' && imgs[0].filename.startsWith('87studio_'), `studio87_images ${JSON.stringify(imgs)}`)
  check(JSON.stringify(entry.outputs?.['3']?.images ?? []) === JSON.stringify(imgs), 'ui images (preview) = studio87_images')
  check(entry.outputs?.['4']?.text?.[0] === 'x, girl', `combined_prompt = ${JSON.stringify(entry.outputs?.['4']?.text)}`)
  check(entry.outputs?.['5']?.text?.[0] === 'bad', `combined_negative (empty char negative skipped) = ${JSON.stringify(entry.outputs?.['5']?.text)}`)
  if (imgs[0]) {
    const q = new URLSearchParams(imgs[0])
    const v = await fetch(`${URL_BASE}/view?${q}`)
    const buf = Buffer.from(await v.arrayBuffer())
    check(v.ok && buf.subarray(1, 4).toString() === 'PNG', `/view returns PNG (${v.status}, ${buf.length} bytes)`)
  }
  await loraChecks(info)
}

/** 87 Studio LoRA node: object_info spec + run() behaviour. */
async function loraChecks(info) {
  const lora = info.Studio87Lora
  check(!!lora, 'Studio87Lora registered')
  if (!lora) return
  check(lora.display_name === '87 Studio LoRA' && lora.category === '87 Studio', 'Studio87Lora display name / category')
  check(
    JSON.stringify(lora.output) === '["MODEL","CLIP"]' && JSON.stringify(lora.output_name) === '["MODEL","CLIP"]',
    `Studio87Lora outputs ${JSON.stringify(lora.output_name)}`,
  )
  const req = lora.input?.required ?? {}
  check(
    req.model?.[0] === 'MODEL' && req.loras?.[0] === 'STRING' && req.loras?.[1]?.multiline === true && req.loras?.[1]?.default === '',
    'Studio87Lora required inputs model + loras (multiline, default "")',
  )
  check(lora.input?.optional?.clip?.[0] === 'CLIP', 'Studio87Lora optional clip')

  // A /prompt run needs a MODEL, i.e. loading a checkpoint on CPU — too heavy
  // for the test instance. Instead call run() directly with ComfyUI's python
  // (read-only: folder_paths only looks names up in the loras folder).
  console.log('SKIP /prompt run of Studio87Lora (needs a checkpoint); calling run() directly instead')
  const ROOT = process.env.COMFY_ROOT ?? 'C:/Users/User/Documents/ComfyUI-Easy-Install/ComfyUI-Easy-Install'
  const py = path.join(ROOT, 'python_embeded', 'python.exe')
  if (!fs.existsSync(py)) return console.log(`SKIP direct run (no ${py})`)
  const code = `
import sys, json, importlib.util
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'ComfyUI'))})
spec = importlib.util.spec_from_file_location("studio87_nodes", ${JSON.stringify(path.join(DEST, 'nodes.py'))})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
n = m.Studio87Lora()
r = {}
r["empty"] = list(n.run("M", "")) == ["M", None]
r["bad_json"] = list(n.run("M", "{oops", clip="C")) == ["M", "C"]
r["zero_skipped"] = list(n.run("M", json.dumps([{"name": "nope.safetensors", "strength": 0}]))) == ["M", None]
n.cache = {("stale.safetensors", 0): "x"}
n.run("M", "[]")
r["cache_evicted"] = n.cache == {}
try:
    n.run("M", json.dumps([{"name": "studio87-missing.safetensors", "strength": 0.8}]))
    r["missing"] = "no error"
except FileNotFoundError as e:
    r["missing"] = str(e)
print("RESULT " + json.dumps(r))
`
  const { spawnSync } = await import('node:child_process')
  const res = spawnSync(py, ['-I', '-B', '-c', code], { cwd: path.join(ROOT, 'ComfyUI'), encoding: 'utf8', timeout: 180000 })
  const line = (res.stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('RESULT '))
  if (!line) return check(false, `direct run failed: ${(res.stderr ?? '').slice(-800)}`)
  const r = JSON.parse(line.slice(7))
  check(r.empty === true, 'run(loras="") passes model through, clip None')
  check(r.bad_json === true, 'run(invalid JSON) passes model + clip through')
  check(r.zero_skipped === true, 'strength 0 is skipped (no lookup)')
  check(r.cache_evicted === true, 'LoRAs not used by the last run are evicted from the cache')
  check(r.missing === 'LoRA not found: studio87-missing.safetensors', `missing LoRA error = ${r.missing}`)
}

async function uiChecks() {
  const { fingerprintGraph } = await import(pathToFileURL(path.join(SRC, 'web', 'studio87-fingerprint.js')).href)
  const PW =
    process.env.PW_CORE ??
    'C:/Users/User/AppData/Local/Temp/dp-shots/node_modules/playwright-core/index.mjs'
  const { chromium } = await import(fs.existsSync(PW) ? pathToFileURL(PW).href : PW)
  for (const f of ['check-a.json', 'check-b.json', 'check-c.json', 'check-d.json'])
    fs.rmSync(path.join(WF_DIR, f), { force: true })
  await fetch(`${URL_BASE}/settings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ 'Comfy.TutorialCompleted': true }),
  })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  })
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage()
  page.on('console', (m) => { if (m.text().includes('[studio87]')) console.log('  [page]', m.text()) })
  const read = (n) => JSON.parse(fs.readFileSync(path.join(WF_DIR, n), 'utf8'))
  async function promptName(name) {
    const input = page.locator('.p-dialog input, [role=dialog] input').first()
    await input.waitFor({ timeout: 10000 })
    await input.fill(name)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
  }
  try {
    await page.goto(URL_BASE)
    await page.waitForFunction(() => window.app?.graph && window.__studio87?.patched, null, { timeout: 60000 })
    await page.waitForTimeout(1000)
    // Build: 87 input + KSampler(seed randomize) + PrimitiveNode(increment) → KSampler.steps + EmptyImage → 87 output
    const built = await page.evaluate(() => {
      const { app } = window
      const LG = window.LiteGraph
      const g = app.graph
      g.clear()
      const add = (type, pos) => { const n = LG.createNode(type); n.pos = pos; g.add(n); return n }
      const input = add('Studio87Input', [50, 50])
      const ks = add('KSampler', [500, 50])
      const img = add('EmptyImage', [500, 450])
      const out = add('Studio87Output', [900, 450])
      img.connect(0, out, 0)
      const seedW = ks.widgets.find((w) => w.name === 'seed')
      seedW.linkedWidgets[0].value = 'randomize'
      // primitive → steps
      let primOk = false
      try {
        const prim = add('PrimitiveNode', [100, 600])
        const slot = ks.inputs.findIndex((i) => i.name === 'steps' || i.widget?.name === 'steps')
        if (slot >= 0) {
          prim.connect(0, ks, slot)
          const pw = prim.widgets?.[0]
          const ctl = pw?.linkedWidgets?.[0]
          if (ctl) { ctl.value = 'increment'; primOk = true }
        }
      } catch (e) { console.log('[studio87] primitive setup failed', String(e)) }
      app.extensionManager.workflow.activeWorkflow?.changeTracker?.checkState()
      return { ksId: String(ks.id), inputId: String(input.id), primOk }
    })
    await page.mouse.click(700, 820)
    await page.keyboard.press('Control+s')
    await promptName('check-a')
    const a = read('check-a.json')
    const s = a.extra?.studio87
    check(!!s, 'check-a.json has extra.studio87')
    if (!s) return
    check(/^[0-9a-f-]{36}$/.test(s.id), `id is uuid (${s.id})`)
    check(s.path === 'check-a.json', `path = ${s.path}`)
    check(s.version === 1, 'version 1')
    const apiNow = await page.evaluate(async () => (await window.app.graphToPrompt()).output)
    check(JSON.stringify(s.api) === JSON.stringify(apiNow), 'api === graphToPrompt().output')
    check(fingerprintGraph(a) === s.fingerprint, `fingerprintGraph(file) === extra fingerprint (${s.fingerprint})`)
    const seedCtl = s.controls.find((c) => c.nodeId === built.ksId && c.input === 'seed')
    check(seedCtl?.mode === 'randomize' && seedCtl.min === 0 && seedCtl.max > 2 ** 32, `KSampler seed control ${JSON.stringify(seedCtl)}`)
    check(!s.controls.some((c) => c.nodeId === built.inputId), '87 input seed not in controls')
    if (built.primOk) {
      const stepCtl = s.controls.find((c) => c.nodeId === built.ksId && c.input === 'steps')
      check(stepCtl?.mode === 'increment', `PrimitiveNode control mapped to KSampler.steps ${JSON.stringify(stepCtl)}`)
    } else console.log('SKIP PrimitiveNode mapping (could not build primitive link)')

    // rename (same command the sidebar uses) then save → id kept, path updated
    page.evaluate(() => window.app.extensionManager.command.execute('Comfy.RenameWorkflow'))
    await promptName('check-b')
    check(!fs.existsSync(path.join(WF_DIR, 'check-a.json')) && fs.existsSync(path.join(WF_DIR, 'check-b.json')), 'renamed file moved')
    await page.mouse.click(700, 820)
    await page.keyboard.press('Control+s')
    await page.waitForTimeout(1500)
    const b = read('check-b.json').extra.studio87
    check(b.id === s.id && b.path === 'check-b.json', `rename + save keeps id (path ${b.path})`)

    // save as → new id, original keeps its id
    await page.evaluate(() => {
      const n = window.app.graph.nodes.find((n) => n.type === 'KSampler')
      n.widgets.find((w) => w.name === 'cfg').value = 6.5
      window.app.extensionManager.workflow.activeWorkflow.changeTracker.checkState()
    })
    page.evaluate(() => window.app.extensionManager.command.execute('Comfy.SaveWorkflowAs'))
    await promptName('check-c')
    const cFile = read('check-c.json')
    const c = cFile.extra.studio87
    check(c.id !== s.id && c.path === 'check-c.json', `save as → new id (${c.id})`)
    check(read('check-b.json').extra.studio87.id === s.id, 'original keeps id after save as')
    check(Object.values(c.api).find((n) => n.class_type === 'KSampler').inputs.cfg === 6.5, 'save as api reflects change')
    check(fingerprintGraph(cFile) === c.fingerprint, 'save as fingerprint matches file')
    check(fingerprintGraph(cFile) !== fingerprintGraph(read('check-b.json')), 'changed widget → different fingerprint')

    // workflow without a 87 input node → nothing recorded
    await page.evaluate(async () => {
      await window.app.extensionManager.command.execute('Comfy.NewBlankWorkflow')
      const n = window.LiteGraph.createNode('KSampler')
      window.app.graph.add(n)
      window.app.extensionManager.workflow.activeWorkflow.changeTracker.checkState()
      // count graphToPrompt calls: the save hook must return early here
      const orig = window.app.graphToPrompt
      window.__g2p = 0
      window.app.graphToPrompt = function (...a) {
        window.__g2p++
        return orig.apply(this, a)
      }
    })
    await page.mouse.click(700, 820)
    await page.keyboard.press('Control+s')
    await promptName('check-d')
    check(fs.existsSync(path.join(WF_DIR, 'check-d.json')) && !read('check-d.json').extra?.studio87, 'no 87 input node → no extra.studio87')
    const g2p = await page.evaluate(() => window.__g2p)
    check(g2p === 0, `no 87 input node → save hook returns early, no graphToPrompt (${g2p} calls)`)
    // save again (Ctrl+S on the now-named file): still no call, no change
    const dBefore = fs.readFileSync(path.join(WF_DIR, 'check-d.json'), 'utf8')
    await page.mouse.click(700, 820)
    await page.keyboard.press('Control+s')
    await page.waitForTimeout(1500)
    const g2p2 = await page.evaluate(() => window.__g2p)
    check(
      g2p2 === 0 && !JSON.parse(fs.readFileSync(path.join(WF_DIR, 'check-d.json'), 'utf8')).extra?.studio87,
      `re-save without 87 nodes: still no graphToPrompt (${g2p2}), no extra.studio87 (file ${dBefore === fs.readFileSync(path.join(WF_DIR, 'check-d.json'), 'utf8') ? 'unchanged' : 'rewritten'})`,
    )
  } catch (e) {
    check(false, `ui error: ${e?.message ?? e}`)
    await page.screenshot({ path: path.join(TMP, 'ui-fail.png') }).catch(() => {})
  } finally {
    await browser.close()
  }
}

async function vectorChecks() {
  const { fingerprintGraph } = await import(pathToFileURL(path.join(SRC, 'web', 'studio87-fingerprint.js')).href)
  const vectors = JSON.parse(fs.readFileSync(path.join(SRC, 'web', 'fingerprint.vectors.json'), 'utf8'))
  check(vectors.length >= 4, `${vectors.length} fingerprint vectors`)
  for (const v of vectors) check(fingerprintGraph(v.workflow) === v.fingerprint, `vector: ${v.name}`)
}

try {
  if (fs.existsSync(SRC)) await vectorChecks()
  await installAndRestart()
  await runtimeChecks()
  if (args.has('--ui')) await uiChecks()
} finally {
  if (!args.has('--keep')) await stop()
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nALL PASS')
process.exit(failures ? 1 : 0)
