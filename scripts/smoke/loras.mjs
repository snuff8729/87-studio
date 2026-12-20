// ComfyUI LoRA smoke against a NAI_MOCK server + the fake ComfyUI
// (scripts/smoke/fake-comfy.mjs), with REAL writes to the throwaway data.
//
// Covers the LoRA plan (docs/superpowers/plans/2026-12-20-comfy-loras.md, Task 6):
//   1. /loras: the fake ComfyUI's 8 LoRA names listed (no "파일 없음"),
//      bibi_v6 keyword `bibi25d` on by default (safetensors trigger_phrase),
//      crosscore keywords from ss_tag_frequency (off, by frequency), the
//      Chinese/bracket name shows its `.preview.png` thumbnail; a keyword is
//      added + turned on by default and a default strength is changed (DB);
//      ComfyUI unreachable → folder list ("폴더의 파일"), still no "파일 없음"
//   2. workspace (engine ComfyUI + a workflow with the 87 LoRA node): project
//      LoRA speed, library character LoRA bibi (0.8, bibi25d), scene A LoRA
//      crosscore (0.5, crosscore_style) + speed off in scene A, the project
//      style (Params "One") with the Chinese-name LoRA → scenes A/B × 1 →
//      87 LoRA node `loras` JSON + 87 input prompt/characters (keyword places)
//      in the /prompt bodies, `image_loras`, metadata.loras (sources), PNG
//      iTXt `parameters` (`<lora:…>`) + `87studio` read from the file
//   3. Quick Generate: two styles with different LoRAs, "Several · In order"
//      × 2 → each image gets only its style's LoRA + keyword (no @{sl:N}
//      marker in the metadata)
//   4. engine NovelAI → 1 image: no keywords / markers in the prompt, no
//      metadata.loras / image_loras, LoRA sections show "ComfyUI 엔진에서만
//      적용돼요"
//   5. workflow without the 87 LoRA node → amber warning, Generate allowed
//      (also from library character / style LoRAs only); generating
//      with it sends no keywords and records no LoRAs (metadata, image_loras, PNG)
//   6. image detail LoRA list + source badges, gallery `?lora=` count + chip,
//      Save as style LoRA checklist (no character LoRA)
//      + ＋ Filter → 로라 (search, pick → ?lora=)
//   7. scene template editor: LoRA added → applied to the project → the new
//      project scene carries it
//   8. screenshots 390: /loras, scene LoRA section, open sections + image grid
//      scroll above the footer (+ 1440 shots)
//
// Re-runnable on the same data: names carry no run tag, the LoRA state of the
// smoke project / library character / styles is reset first (DB writes).
// REFUSES to run unless the server shows the MOCK badge, its queue is idle and
// FAKE_COMFY answers as the fake. The ComfyUI fixture folder is copied to a
// temp folder and the LoRA files (safetensors headers only) are created there.
//
// Usage (throwaway data, from the repo root):
//   runtime/node/node.exe scripts/demo/seed.mjs --out demo-mock
//   NAI_MOCK=1 NAI_MOCK_DELAY_MS=800 STUDIO_DATA_DIR=<repo>/demo-mock/data \
//     runtime/node/node.exe node_modules/vite/bin/vite.js dev --port 3100 --strictPort
//   runtime/node/node.exe scripts/smoke/fake-comfy.mjs --port 8199   (default --log in the OS temp dir: a
//     log inside the repo makes vite full-reload open pages)
//   PW_CORE=<playwright-core> runtime/node/node.exe scripts/smoke/loras.mjs \
//     http://127.0.0.1:3100 demo-mock/data/studio.db
//
// Args / env: argv[2] / SMOKE_BASE, argv[3] / SMOKE_DB, FAKE_COMFY (default
//   http://127.0.0.1:8199), COMFY_FIXTURE_DIR (default: new temp folder),
//   PW_CORE, CHROME, SMOKE_OUT, SMOKE_PROJECT (default: first project with 2
//   characters and 2-12 scenes)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const sharp = require('sharp')
const here = path.dirname(fileURLToPath(import.meta.url))
const { fingerprintGraph } = await import(
  pathToFileURL(
    path.join(here, '../../comfy-nodes/ComfyUI-87studio/web/studio87-fingerprint.js'),
  ).href
)

const PW_CORE =
  process.env.PW_CORE ??
  'C:/Users/User/AppData/Local/Temp/dp-shots/node_modules/playwright-core/index.mjs'
const { chromium } = await import(
  fs.existsSync(PW_CORE) ? pathToFileURL(PW_CORE).href : PW_CORE
)
const BASE = (
  process.argv[2] ??
  process.env.SMOKE_BASE ??
  'http://localhost:3001'
).replace(/\/$/, '')
const DB_PATH = path.resolve(
  process.argv[3] ?? process.env.SMOKE_DB ?? 'demo/data/studio.db',
)
const DATA_ROOT = path.dirname(DB_PATH)
const FAKE = (process.env.FAKE_COMFY ?? 'http://127.0.0.1:8199').replace(/\/$/, '')
const OUT = process.env.SMOKE_OUT ?? path.join(os.tmpdir(), '87studio-smoke')
fs.mkdirSync(OUT, { recursive: true })

let failures = 0
let consoleErrors = 0
const check = (cond, msg) => {
  if (!cond) failures++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`)
  return !!cond
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, timeout, msg, every = 250) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    try {
      const v = await fn()
      if (v) return v
    } catch {
      /* retry */
    }
    await sleep(every)
  }
  check(false, `timeout: ${msg}`)
  return null
}
const refuse = (msg) => {
  console.error(`REFUSING to run: ${msg}`)
  process.exit(2)
}
/** CSS attribute value (backslashes / quotes escaped) */
const av = (v) => JSON.stringify(v)

// ── fake ComfyUI ──
if (/:8188\b/.test(FAKE)) refuse('FAKE_COMFY points at port 8188 (real ComfyUI)')
const ctl = async (body) =>
  (
    await fetch(`${FAKE}/__control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).json()
let fakeLog
try {
  const s = await (await fetch(`${FAKE}/__state`)).json()
  const stats = await (await fetch(`${FAKE}/system_stats`)).json()
  if (!/fake/.test(stats.system?.comfyui_version ?? ''))
    refuse(`${FAKE} is not the fake ComfyUI`)
  fakeLog = s.log
} catch {
  refuse(`fake ComfyUI not reachable at ${FAKE} (start scripts/smoke/fake-comfy.mjs)`)
}
await ctl({
  down: false,
  failValidation: false,
  failExec: false,
  historyDelayMs: 0,
  images: 1,
  clearLog: true,
})
const acceptedPrompts = () =>
  fs
    .readFileSync(fakeLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === 'prompt' && !e.rejected)

// ── fixture copy + LoRA files + a workflow with the 87 LoRA node ──
const OBJECT_INFO = JSON.parse(
  fs.readFileSync(
    path.join(here, '../../src/lib/__tests__/fixtures/comfy/object_info.json'),
    'utf8',
  ),
)
const LORA_NAMES = OBJECT_INFO.LoraLoader.input.required.lora_name[0]
const BIBI = 'Moss\\bibi\\bibi_v6.safetensors'
const CROSS = 'Moss\\MAnime\\crosscore.safetensors'
const HANZI = 'Moss\\MAnime\\Moss-画风-Blender3D渲染(nai5其八）V2.safetensors'
const SPEED = 'speed.safetensors'
const HANZI_DISPLAY = 'Moss-画风-Blender3D渲染(nai5其八）V2'
for (const n of [BIBI, CROSS, HANZI, SPEED])
  if (!LORA_NAMES.includes(n)) refuse(`fake object_info has no LoRA ${n}`)

const WORK =
  process.env.COMFY_FIXTURE_DIR ??
  fs.mkdtempSync(path.join(os.tmpdir(), '87studio-lora-fixture-'))
fs.rmSync(WORK, { recursive: true, force: true })
fs.cpSync(path.join(here, 'fixtures/comfy'), WORK, { recursive: true })
const COMFY_DIR = path.join(WORK, 'ComfyUI')
const WF_DIR = path.join(COMFY_DIR, 'user/default/workflows')
const LORA_DIR = path.join(COMFY_DIR, 'models/loras')
/** safetensors with only a header (8-byte LE length + JSON) */
function safetensors(name, meta) {
  const file = path.join(LORA_DIR, ...name.split('\\'))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const header = Buffer.from(JSON.stringify({ __metadata__: meta }))
  const len = Buffer.alloc(8)
  len.writeBigUInt64LE(BigInt(header.length))
  fs.writeFileSync(file, Buffer.concat([len, header]))
  return file
}
for (const n of LORA_NAMES) safetensors(n, {}) // every name the fake lists
safetensors(BIBI, {
  'modelspec.trigger_phrase': 'bibi25d',
  ss_base_model_version: 'sdxl_base_v1-0',
})
safetensors(CROSS, {
  ss_tag_frequency: JSON.stringify({
    '1_crosscore_style': { crosscore_style: 12, '1girl': 30, 'glossy skin': 8 },
  }),
})
const hanziFile = safetensors(HANZI, {})
fs.writeFileSync(
  hanziFile.replace(/\.safetensors$/, '.preview.png'),
  await sharp({
    create: { width: 96, height: 96, channels: 3, background: { r: 200, g: 90, b: 120 } },
  })
    .png()
    .toBuffer(),
)
// 정상.json + "87 Studio LoRA" (#11) between the checkpoint and the LoraLoader,
// re-saved by the extension (api + fingerprint), its own number tag
const LORA_WF_UID = 'smoke-lora-workflow-0001'
{
  const w = JSON.parse(fs.readFileSync(path.join(WF_DIR, '정상.json'), 'utf8'))
  w.id = 'smoke-lora-graph'
  w.nodes.push({
    id: 11,
    type: 'Studio87Lora',
    pos: [0, 0],
    size: [300, 120],
    flags: {},
    order: 1,
    mode: 0,
    inputs: [
      { name: 'model', type: 'MODEL', link: 1 },
      { name: 'clip', type: 'CLIP', link: 2 },
      { name: 'loras', type: 'STRING', widget: { name: 'loras' }, link: null },
    ],
    outputs: [
      { name: 'MODEL', type: 'MODEL', links: [25] },
      { name: 'CLIP', type: 'CLIP', links: [26] },
    ],
    properties: { 'Node name for S&R': 'Studio87Lora' },
    widgets_values: [''],
  })
  const loraLoader = w.nodes.find((n) => n.id === 3)
  loraLoader.inputs.find((i) => i.name === 'model').link = 25
  loraLoader.inputs.find((i) => i.name === 'clip').link = 26
  const ckpt = w.nodes.find((n) => n.id === 2)
  ckpt.outputs[0].links = [1]
  ckpt.outputs[1].links = [2]
  w.links = w.links.map((l) =>
    l[0] === 1 ? [1, 2, 0, 11, 0, 'MODEL'] : l[0] === 2 ? [2, 2, 1, 11, 1, 'CLIP'] : l,
  )
  w.links.push([25, 11, 0, 3, 0, 'MODEL'], [26, 11, 1, 3, 1, 'CLIP'])
  w.last_node_id = 11
  w.last_link_id = 26
  const api = w.extra.studio87.api
  api['11'] = {
    inputs: { loras: '', model: ['2', 0], clip: ['2', 1] },
    class_type: 'Studio87Lora',
    _meta: { title: '87 Studio LoRA' },
  }
  api['3'].inputs.model = ['11', 0]
  api['3'].inputs.clip = ['11', 1]
  w.extra.studio87.id = LORA_WF_UID
  w.extra.studio87.path = '로라.json'
  w.extra.studio87.fingerprint = fingerprintGraph(w)
  fs.writeFileSync(path.join(WF_DIR, '로라.json'), JSON.stringify(w))
}
const OK_UID = JSON.parse(fs.readFileSync(path.join(WF_DIR, '정상.json'), 'utf8'))
  .extra.studio87.id
console.log(`fixture copy: ${COMFY_DIR}`)

// ── DB ──
if (!fs.existsSync(DB_PATH)) refuse(`DB not found: ${DB_PATH}`)
const db = new Database(DB_PATH, { readonly: true, fileMustExist: true })
const q = (sql, ...a) => db.prepare(sql).all(...a)
const q1 = (sql, ...a) => db.prepare(sql).get(...a)
const wdb = new Database(DB_PATH, { fileMustExist: true })
wdb.pragma('busy_timeout = 8000')
wdb.pragma('foreign_keys = ON')
const run = (sql, ...a) => wdb.prepare(sql).run(...a)
const json = (s) => {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}
const logicalToDisk = (p) => path.join(DATA_ROOT, p.replace(/^\.?\/?data\//, ''))
const jobsOfBatch = (batchId) =>
  q('select * from generation_jobs where batch_id = ? order by queue_order, id', batchId)
const imagesOfBatch = (batchId) =>
  q(
    `select g.* from generated_images g join generation_jobs j on j.id = g.job_id
     where j.batch_id = ? order by g.id`,
    batchId,
  )
const loraRow = (name) => q1('select * from loras where name = ?', name)
const imageLoraRows = (imageId) =>
  q('select lora_name, strength from image_loras where image_id = ? order by lora_name', imageId)

/** PNG text chunks (tEXt + uncompressed iTXt) of a file */
function pngTexts(file) {
  const buf = fs.readFileSync(file)
  const out = {}
  let off = 8
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('latin1', off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === 'tEXt') {
      const z = data.indexOf(0)
      out[data.toString('latin1', 0, z)] = data.toString('latin1', z + 1)
    } else if (type === 'iTXt') {
      const z = data.indexOf(0)
      const key = data.toString('latin1', 0, z)
      let p = z + 3 // compression flag + method
      p = data.indexOf(0, p) + 1 // language tag
      p = data.indexOf(0, p) + 1 // translated keyword
      out[key] = data.subarray(p).toString('utf8')
    }
    out.__last = type
    off += 12 + len
  }
  return out
}

// ── browser ──
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
})
const watch = (pg) => {
  pg.on('console', (m) => {
    if (m.type() !== 'error') return
    if (/Failed to load resource/.test(m.text())) return
    consoleErrors++
    console.log(`  [console.error] ${m.text().slice(0, 300)}`)
  })
  pg.on('pageerror', (e) => {
    consoleErrors++
    console.log(`  [pageerror] ${e.message.slice(0, 300)}`)
  })
}
async function newPage(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height } })
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('87studio-locale', 'ko')
    } catch {}
  })
  const pg = await ctx.newPage()
  watch(pg)
  return pg
}
const page = await newPage(1440, 900)
const shot = async (name, pg = page) => {
  const file = path.join(OUT, `loras-${name}.png`)
  await pg.screenshot({ path: file })
  console.log(`  shot ${file}`)
}
async function open(route, pg = page) {
  if (pg.url() === BASE + route) await pg.goto('about:blank')
  await pg.goto(BASE + route, { waitUntil: 'load' })
  // the agent client channel (SSE) never lets the network go idle
  await pg.waitForTimeout(800)
  const welcome = pg.getByRole('dialog').filter({ hasText: '87 Studio' })
  if (
    await welcome
      .waitFor({ timeout: 1500 })
      .then(() => true)
      .catch(() => false)
  ) {
    const skip = welcome.getByRole('button', { name: /건너뛰기|Skip/ }).first()
    if (await skip.count()) await skip.click()
    await sleep(400)
  }
}

/** ＋ 로라 추가 in a LoRA section → pick `name` */
async function addLora(section, name, pg = page) {
  await section.locator('[data-lora-add]').first().click()
  const opt = pg.locator(`[data-lora-picker] [data-lora-option=${av(name)}]`)
  await opt.waitFor({ timeout: 10000 })
  await opt.click()
  await section.locator(`[data-lora-row=${av(name)}]`).waitFor({ timeout: 5000 })
}
/** Strength popover of a row (or the /loras default strength) → value */
async function setStrength(scope, value, pg = page) {
  await scope.locator('button[data-lora-strength]').first().click()
  const input = pg.locator('[data-lora-strength-input]').last()
  await input.waitFor({ timeout: 5000 })
  await input.fill(String(value))
  await sleep(150)
  await pg.keyboard.press('Escape')
  await sleep(150)
}
const sameLoras = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── 0. preflight + reset ──
await open('/')
const badge = await page
  .locator('[data-testid="mock-badge"]')
  .first()
  .waitFor({ timeout: 15000 })
  .then(() => true)
  .catch(() => false)
if (!badge) refuse(`${BASE} does not show the MOCK badge (NAI_MOCK=1)`)
if (q1(`select count(*) c from generation_jobs where status in ('pending','running')`).c)
  refuse('the queue of that DB is not idle')

const projectId = Number(
  process.env.SMOKE_PROJECT ??
    q1(
      `select p.id from projects p where (select count(*) from characters c where c.project_id = p.id) = 2
         and (select count(*) from project_scenes ps join project_scene_packs sp on sp.id = ps.project_scene_pack_id
              where sp.project_id = p.id) between 2 and 12 order by p.id limit 1`,
    )?.id,
)
if (!projectId) refuse('no project with 2 characters and 2-12 scenes')
const chars = q('select * from characters where project_id = ? order by slot_index', projectId)
const railScenes = q(
  `select ps.* from project_scenes ps join project_scene_packs sp on sp.id = ps.project_scene_pack_id
   where sp.project_id = ? order by sp.sort_order, sp.id, ps.sort_order, ps.id`,
  projectId,
)
const [sceneA, sceneB] = railScenes
console.log(`project ${projectId}, scene A ${sceneA.id} (${sceneA.name}), B ${sceneB.id} (${sceneB.name})`)

const setSetting = (k, v) =>
  run(
    `insert into settings(key, value, updated_at) values (?, ?, datetime('now'))
     on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`,
    k,
    v,
  )
setSetting('comfy_dir', COMFY_DIR)
setSetting('comfy_url', FAKE)
const ensureWorkflow = (uid, rel, name) => {
  const row = q1('select id from comfy_workflows where uid = ?', uid)
  if (row) {
    run('update comfy_workflows set path = ?, name = ? where id = ?', rel, name, row.id)
    return row.id
  }
  return Number(
    run('insert into comfy_workflows (uid, path, name) values (?, ?, ?)', uid, rel, name)
      .lastInsertRowid,
  )
}
const WF_LORA = ensureWorkflow(LORA_WF_UID, '로라.json', '로라')
const WF_OK = ensureWorkflow(OK_UID, '정상.json', '정상')
// LoRA info re-read from the files
run('delete from loras where name in (?, ?, ?, ?)', BIBI, CROSS, HANZI, SPEED)
// library character linked to slot 1
let heroId = q1(`select id from library_characters where name = 'LS Hero' and project_id is null`)?.id
if (!heroId)
  heroId = Number(run(`insert into library_characters (name) values ('LS Hero')`).lastInsertRowid)
run(`update library_characters set loras = '[]' where id = ?`, heroId)
run('update characters set library_character_id = ?, loras = ? where id = ?', heroId, '[]', chars[0].id)
run(`update characters set loras = '[]' where id = ?`, chars[1].id)
// two styles (그림체): ls-blender (LoRA added in the UI) and ls-cross
const upsertStyle = (name, fields) => {
  const row = q1('select id from styles where name = ?', name)
  const cols = Object.keys(fields)
  if (row) {
    run(
      `update styles set ${cols.map((c) => `${c} = ?`).join(', ')} where id = ?`,
      ...cols.map((c) => fields[c]),
      row.id,
    )
    return row.id
  }
  return Number(
    run(
      `insert into styles (name, ${cols.join(', ')}) values (?, ${cols.map(() => '?').join(', ')})`,
      name,
      ...cols.map((c) => fields[c]),
    ).lastInsertRowid,
  )
}
// LoRAs only apply with ComfyUI → both are ComfyUI styles
const BLENDER_ID = upsertStyle('ls-blender', {
  engine: 'comfyui',
  prompt: 'blender render',
  negative: '',
  params: null,
  loras: '[]',
})
const CROSS_STYLE_ID = upsertStyle('ls-cross', {
  engine: 'comfyui',
  prompt: 'cross render',
  negative: '',
  params: null,
  loras: JSON.stringify([{ name: CROSS, strength: 0.6, triggers: ['crosscore_style'] }]),
})
// project: NAI, no LoRAs, Params style "One" = ls-blender
{
  const p = json(q1('select parameters from projects where id = ?', projectId).parameters) ?? {}
  delete p.engine
  delete p.comfyWorkflowId
  delete p.loras
  p.style = { mode: 'single', ids: [BLENDER_ID], pick: 'random' }
  run(
    'update projects set parameters = ?, general_prompt = ? where id = ?',
    JSON.stringify(p),
    '2girls, cafe',
    projectId,
  )
}
run(
  `update project_scenes set loras = '[]', lora_off = '[]', style = null where id in (${railScenes.map((s) => s.id).join(',')})`,
)
// template pack for check 7
let tplPackId = q1(`select id from scene_packs where name = 'LS Pack'`)?.id
if (!tplPackId)
  tplPackId = Number(run(`insert into scene_packs (name) values ('LS Pack')`).lastInsertRowid)
let tplSceneId = q1('select id from scenes where scene_pack_id = ?', tplPackId)?.id
if (!tplSceneId)
  tplSceneId = Number(
    run(
      `insert into scenes (scene_pack_id, name, placeholders) values (?, 'LS Tpl', '{}')`,
      tplPackId,
    ).lastInsertRowid,
  )
run(`update scenes set loras = '[]' where id = ?`, tplSceneId)
check(true, 'preflight: MOCK badge, idle queue, fake ComfyUI, fixture LoRAs, data reset')

// ── 1. /loras ──
await open('/loras')
await page.locator('[data-lora-item]').first().waitFor({ timeout: 20000 })
const itemOf = (name, pg = page) => pg.locator(`[data-lora-item=${av(name)}]`)
const listed = await page.locator('[data-lora-item]').evaluateAll((els) =>
  els.map((e) => e.getAttribute('data-lora-item')),
)
check(
  LORA_NAMES.every((n) => listed.includes(n)) && listed.length === LORA_NAMES.length,
  `/loras: the ${LORA_NAMES.length} ComfyUI LoRA names listed (${listed.length})`,
)
check(
  (await page.locator('[data-lora-list] [data-lora-missing], [data-lora-item] :text("파일 없음")').count()) === 0,
  '/loras: no "파일 없음" while ComfyUI lists every file',
)
const hanziThumb = await itemOf(HANZI).locator('img').first().getAttribute('src').catch(() => null)
check(
  !!hanziThumb && hanziThumb.startsWith('/api/lora-thumbs/'),
  `/loras: Chinese-name LoRA shows its .preview.png thumbnail (${hanziThumb})`,
)
check(
  !!hanziThumb &&
    (await page.evaluate(async (u) => (await fetch(u)).headers.get('content-type'), hanziThumb)) ===
      'image/webp',
  '/loras: thumbnail served as webp',
)
const detail = page.locator('[data-lora-detail]')
await itemOf(BIBI).click()
await page.locator(`[data-lora-detail=${av(BIBI)}]`).waitFor({ timeout: 10000 })
check(
  (await detail.locator('[data-lora-keyword="bibi25d"]').getAttribute('data-default-on')) === 'true',
  'bibi_v6: keyword "bibi25d" (trigger_phrase) on by default',
)
check(/sdxl_base_v1-0/.test(await detail.innerText()), 'bibi_v6: base model shown')
await setStrength(detail.locator('[data-lora-default-strength]'), 0.8)
check(
  !!(await until(() => loraRow(BIBI)?.default_strength === 0.8, 6000, 'default strength saved')),
  'bibi_v6: default strength 0.8 saved',
)
await itemOf(CROSS).click()
await page.locator(`[data-lora-detail=${av(CROSS)}]`).waitFor({ timeout: 10000 })
const crossKw = await detail.locator('[data-lora-keyword]').evaluateAll((els) =>
  els.map((e) => `${e.getAttribute('data-lora-keyword')}:${e.getAttribute('data-default-on')}`),
)
check(
  crossKw.join(',') === '1girl:false,crosscore_style:false,glossy skin:false',
  `crosscore: keywords from tag frequency, off, by count (${crossKw.join(', ')})`,
)
await itemOf(HANZI).click()
await page.locator(`[data-lora-detail=${av(HANZI)}]`).waitFor({ timeout: 10000 })
check(
  (await detail.locator('h2').innerText()).trim() === HANZI_DISPLAY,
  'Chinese-name LoRA: display name without folder / extension',
)
await detail.locator('[data-lora-add-keyword]').click()
const kwInput = page.locator('[data-slot="popover-content"] input').last()
await kwInput.fill('blender3d')
await kwInput.press('Enter')
const kw = detail.locator('[data-lora-keyword="blender3d"]')
await kw.waitFor({ timeout: 5000 })
await kw.locator('button[aria-pressed]').click()
const hanziRow = await until(
  () => {
    const t = json(loraRow(HANZI)?.triggers)
    return t?.some((x) => x.text === 'blender3d' && x.defaultOn && x.source === 'user') && t
  },
  6000,
  'keyword saved',
)
check(!!hanziRow, 'Chinese-name LoRA: keyword "blender3d" added (user) + on by default, saved')
await shot('page-1440')

// ComfyUI unreachable → folder list, still nothing "missing"
setSetting('comfy_url', 'http://127.0.0.1:8197')
await open('/loras')
await page.locator('[data-lora-item]').first().waitFor({ timeout: 20000 })
const folderNote = await page.locator('[data-lora-list]').innerText()
const folderListed = await page.locator('[data-lora-item]').count()
check(
  folderNote.includes('로라 폴더의 파일을 보여 줘요') && folderListed === LORA_NAMES.length,
  `/loras: ComfyUI down → folder list (${folderListed}) + note`,
)
check(
  (await page.locator('[data-lora-item] :text("파일 없음")').count()) === 0,
  '/loras: folder list has no false "파일 없음"',
)
setSetting('comfy_url', FAKE)

// ── 2. workspace: project / library character / scene / style LoRAs ──
// library character LoRA (bibi: default strength 0.8 + bibi25d on)
await open(`/characters?tab=characters&id=${heroId}`)
const charSection = page.locator('[data-lora-section="character"]').first()
await charSection.waitFor({ timeout: 15000 })
await addLora(charSection, BIBI)
check(
  !!(await until(
    () =>
      sameLoras(json(q1('select loras from library_characters where id = ?', heroId).loras), [
        { name: BIBI, strength: 0.8, triggers: ['bibi25d'] },
      ]),
    6000,
    'library character LoRA saved',
  )),
  'library character: bibi added with the default strength 0.8 + bibi25d on',
)
// style LoRA (Chinese name, keyword blender3d on by default)
await open(`/styles?style=${BLENDER_ID}`)
const styleSection = page.locator('[data-lora-section="style"]').first()
await styleSection.waitFor({ timeout: 15000 })
await styleSection.locator('button[aria-expanded="false"]').first().click()
await addLora(styleSection, HANZI)
await setStrength(styleSection.locator(`[data-lora-row=${av(HANZI)}]`), 0.8)
check(
  !!(await until(
    () =>
      sameLoras(json(q1(`select loras from styles where name = 'ls-blender'`).loras), [
        { name: HANZI, strength: 0.8, triggers: ['blender3d'] },
      ]),
    6000,
    'style LoRA saved',
  )),
  'style: Chinese-name LoRA 0.8 + blender3d saved',
)

// project: engine ComfyUI, the LoRA workflow, project LoRA speed
await open(`/workspace/${projectId}?scene=${sceneA.id}`)
const tabs = page.getByRole('tab')
await tabs.nth(3).click() // Params
const engineSeg = page.getByTestId('engine-seg')
await engineSeg.waitFor({ timeout: 10000 })
await engineSeg.locator('[data-segment="comfyui"]').click()
const wfSelect = page.getByTestId('comfy-workflow-select')
await wfSelect.waitFor({ timeout: 8000 })
async function pickWorkflow(id) {
  await wfSelect.click()
  await page.locator(`[role="option"][data-workflow-id="${id}"]`).click()
  await until(
    () => json(q1('select parameters from projects where id = ?', projectId).parameters)?.comfyWorkflowId === id,
    6000,
    `workflow ${id} saved`,
  )
}
await pickWorkflow(WF_LORA)
const projSection = page.locator('[data-lora-section="project"]').first()
await projSection.waitFor({ timeout: 8000 })
await addLora(projSection, SPEED)
const projParams = await until(
  () => {
    const p = json(q1('select parameters from projects where id = ?', projectId).parameters)
    return sameLoras(p?.loras, [{ name: SPEED, strength: 1, triggers: [] }]) && p
  },
  6000,
  'project LoRA saved',
)
check(!!projParams && projParams.engine === 'comfyui', 'project: engine ComfyUI + project LoRA speed (1) in parameters.loras')
check(
  (await page.locator('[data-comfy-no-lora-node]').count()) === 0,
  'Params: workflow with the 87 LoRA node → no warning',
)
{
  const g = page.locator(`[data-style-loras-group="${BLENDER_ID}"]`)
  check(
    (await g.waitFor({ timeout: 8000 }).then(() => true).catch(() => false)) &&
      (await g.locator(`[data-lora-row=${av(HANZI)}]`).count()) === 1 &&
      (await g.locator('span[data-lora-strength="0.8"]').count()) === 1 &&
      (await g.locator('[data-lora-add]').count()) === 0 &&
      /ls-blender/.test(await g.locator('[data-style-loras-source]').innerText()),
    'Params: the chosen style\'s LoRA shown read-only under the LoRA list ("그림체 · ls-blender")',
  )
}
await shot('params-1440')
// Chars tab: slot 1 linked → library LoRAs read-only + "라이브러리에서 편집"
await tabs.nth(1).click()
const slotLoras = page.locator('[data-lora-section="character"]').first()
await slotLoras.waitFor({ timeout: 10000 })
check(
  (await slotLoras.locator(`[data-lora-row=${av(BIBI)}]`).count()) === 1 &&
    (await slotLoras.locator('[data-lora-add]').count()) === 0 &&
    (await slotLoras.locator('[data-lora-edit-in-library]').count()) === 1,
  'Chars: linked slot shows the library LoRA read-only + "라이브러리에서 편집"',
)
// scene A: own LoRA crosscore 0.5 + crosscore_style, project speed off
const sceneLoras = page.locator('[data-scene-loras]').first()
await sceneLoras.waitFor({ timeout: 10000 })
const sceneToggle = sceneLoras.locator('> button[aria-expanded]')
if ((await sceneToggle.getAttribute('aria-expanded')) === 'false') await sceneToggle.click()
const sceneSection = sceneLoras.locator('[data-lora-section="scene"]')
await sceneSection.waitFor({ timeout: 5000 })
await addLora(sceneSection, CROSS)
const crossRow = sceneSection.locator(`[data-lora-row=${av(CROSS)}]`)
await setStrength(crossRow, 0.5)
await crossRow.locator('[data-lora-trigger="crosscore_style"]').click()
check(
  (await crossRow.locator('[data-lora-trigger="crosscore_style"]').getAttribute('data-on')) === 'true',
  'scene: keyword chip crosscore_style turned on',
)
await sceneLoras.locator(`[data-lora-off=${av(SPEED)}]`).click()
const sceneSaved = await until(
  () => {
    const r = q1('select loras, lora_off from project_scenes where id = ?', sceneA.id)
    return (
      sameLoras(json(r.loras), [{ name: CROSS, strength: 0.5, triggers: ['crosscore_style'] }]) &&
      sameLoras(json(r.lora_off), [SPEED])
    )
  },
  6000,
  'scene LoRAs saved',
)
check(!!sceneSaved, 'scene A: crosscore 0.5 (crosscore_style) + project speed off saved')
await shot('scene-section-1440')

// generate A + B × 1
async function setCounts(counts) {
  const inputs = page.locator('[title="생성할 이미지 수"] input')
  await inputs.first().waitFor({ timeout: 15000 })
  const n = await inputs.count()
  for (let i = 0; i < n; i++) {
    const want = counts[i] ?? 0
    const input = inputs.nth(i)
    if ((await input.inputValue()) === String(want)) continue
    await input.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type(String(want))
    await page.keyboard.press('Enter')
    await sleep(150)
  }
}
const wsGenerate = page.locator('[data-onboarding="generation-controls"] button').last()
async function generateAndWait(label) {
  const before = q1('select coalesce(max(id),0) m from generation_batches').m
  const nPrompts = acceptedPrompts().length
  await until(async () => await wsGenerate.isEnabled(), 8000, `${label}: Generate enabled`)
  await wsGenerate.click()
  const b = await until(
    () => {
      const row = q1('select * from generation_batches where id > ?', before)
      return row && jobsOfBatch(row.id).length > 0 ? row : null
    },
    10000,
    `${label}: batch created`,
  )
  await until(
    () => b && jobsOfBatch(b.id).every((j) => ['completed', 'failed'].includes(j.status)),
    60000,
    `${label}: batch finished`,
    500,
  )
  return { batch: b, bodies: acceptedPrompts().slice(nPrompts) }
}
await setCounts([1, 1])
const gen = await generateAndWait('workspace A+B')
const wJobs = gen.batch ? jobsOfBatch(gen.batch.id) : []
check(
  wJobs.length === 2 && wJobs.every((j) => j.status === 'completed'),
  `workspace: 2 jobs completed (${wJobs.map((j) => `${j.status}${j.error_message ? ` ${j.error_message}` : ''}`).join(', ')})`,
)
const wImages = gen.batch ? imagesOfBatch(gen.batch.id) : []
const imgA = wImages.find((g) => g.project_scene_id === sceneA.id)
const imgB = wImages.find((g) => g.project_scene_id === sceneB.id)
const metaA = json(imgA?.metadata) ?? {}
const metaB = json(imgB?.metadata) ?? {}
const bodyOf = (meta) => gen.bodies.find((x) => x.promptId === meta.comfy?.promptId)?.body?.prompt
const bodyA = bodyOf(metaA)
const bodyB = bodyOf(metaB)
const sentLoras = (b) => json(b?.['11']?.inputs?.loras)
check(
  sameLoras(sentLoras(bodyA), [
    { name: BIBI, strength: 0.8 },
    { name: CROSS, strength: 0.5 },
    { name: HANZI, strength: 0.8 },
  ]),
  `scene A → 87 LoRA node: character bibi, scene crosscore, style LoRA (speed off) ${bodyA?.['11']?.inputs?.loras}`,
)
check(
  sameLoras(sentLoras(bodyB), [
    { name: SPEED, strength: 1 },
    { name: BIBI, strength: 0.8 },
    { name: HANZI, strength: 0.8 },
  ]),
  `scene B → 87 LoRA node: project speed, character bibi, style LoRA ${bodyB?.['11']?.inputs?.loras}`,
)
const inA = bodyA?.['1']?.inputs ?? {}
const inB = bodyB?.['1']?.inputs ?? {}
check(
  inA.prompt === 'crosscore_style, blender3d, blender render, 2girls, cafe',
  `scene A prompt: scene keyword first, style keyword before the style prompt ("${inA.prompt}")`,
)
check(
  inB.prompt === 'blender3d, blender render, 2girls, cafe',
  `scene B prompt: no scene keyword ("${inB.prompt}")`,
)
const charsA = json(inA.characters) ?? []
const charsB = json(inB.characters) ?? []
check(
  charsA[0]?.prompt?.startsWith('bibi25d, ') &&
    charsB[0]?.prompt?.startsWith('bibi25d, ') &&
    !charsA[1]?.prompt?.includes('bibi25d'),
  `character keyword in front of that character only ("${charsA[0]?.prompt}")`,
)
check(
  ![inA.prompt, inB.prompt, ...charsA.map((c) => c.prompt)].some((t) => /@\{sl:/.test(t ?? '')),
  'no @{sl:N} marker reaches ComfyUI',
)
check(
  bodyA?.['3']?.inputs?.model?.[0] === '11' && bodyA?.['3']?.inputs?.lora_name,
  'the workflow\'s own LoraLoader stays linked after the 87 LoRA node',
)
const fromA = (metaA.loras ?? []).map((l) => `${l.from}:${l.character ?? l.bundle ?? ''}:${l.strength}`)
check(
  fromA.join('|') === 'character:Mina:0.8|scene::0.5|style:ls-blender:0.8'.replace('Mina', chars[0].name),
  `metadata.loras of A with sources (${fromA.join(' | ')})`,
)
check(
  (metaA.loras ?? []).find((l) => l.name === CROSS)?.triggers?.join() === 'crosscore_style' &&
    (metaB.loras ?? []).find((l) => l.name === SPEED)?.from === 'project',
  'metadata.loras keep the turned-on keywords; B has the project LoRA',
)
check(
  sameLoras(imageLoraRows(imgA?.id ?? -1), [
    { lora_name: CROSS, strength: 0.5 },
    { lora_name: HANZI, strength: 0.8 },
    { lora_name: BIBI, strength: 0.8 },
  ].sort((a, b) => (a.lora_name < b.lora_name ? -1 : 1))) &&
    imageLoraRows(imgB?.id ?? -1).length === 3,
  `image_loras rows (A ${imageLoraRows(imgA?.id ?? -1).length}, B ${imageLoraRows(imgB?.id ?? -1).length})`,
)
const pngA = imgA ? pngTexts(logicalToDisk(imgA.file_path)) : {}
check(
  (pngA.parameters ?? '').startsWith('crosscore_style, blender3d, blender render, 2girls, cafe') &&
    pngA.parameters.includes(`<lora:${HANZI_DISPLAY}:0.8>`) &&
    pngA.parameters.includes('<lora:bibi_v6:0.8>') &&
    pngA.parameters.includes('<lora:crosscore:0.5>') &&
    /\nNegative prompt: /.test(pngA.parameters) &&
    /Workflow: 로라/.test(pngA.parameters),
  `PNG iTXt "parameters": prompt + <lora:…> (Chinese name intact) + Workflow (${(pngA.parameters ?? '').split('\n')[0].slice(-140)})`,
)
const png87 = json(pngA['87studio'])
check(
  png87?.engine === 'comfyui' &&
    png87?.loras?.length === 3 &&
    png87.loras.some((l) => l.name === HANZI) &&
    pngA.__last === 'IEND',
  'PNG iTXt "87studio": metadata JSON with the LoRAs (UTF-8), IEND last',
)

// ── 6. image detail, gallery ?lora=, Save as style ──
await open(`/gallery/${imgA?.id}`)
const imgLoras = page.locator('[data-image-lora]')
await imgLoras.first().waitFor({ timeout: 10000 }).catch(() => {})
const badges = await page.locator('[data-image-lora] [data-lora-from]').evaluateAll((els) =>
  els.map((e) => `${e.getAttribute('data-lora-from')}:${e.textContent.trim()}`),
)
check(
  (await imgLoras.count()) === 3 &&
    badges.join('|') === `character:${chars[0].name}|scene:씬|style:ls-blender`,
  `image detail: 3 LoRAs with source badges (${badges.join(' | ')})`,
)
check(
  (await page.locator(`[data-image-lora=${av(CROSS)}]`).innerText()).includes('crosscore_style'),
  'image detail: turned-on keywords listed',
)
await shot('image-detail-1440')
await page.locator('[data-save-as-style="open"]').first().click()
const saveDlg = page.locator('[data-save-as-style="dialog"]')
await saveDlg.waitFor({ timeout: 8000 })
const saveLoras = await saveDlg.locator('[data-save-lora]').evaluateAll((els) =>
  els.map((e) => e.getAttribute('data-save-lora')),
)
check(
  saveLoras.length === 2 && saveLoras.includes(CROSS) && saveLoras.includes(HANZI),
  `Save as style: LoRA checklist without the character LoRA (${saveLoras.map((n) => n.split('\\').pop()).join(', ')})`,
)
await shot('save-as-style-1440')
await page.keyboard.press('Escape')
async function galleryCount(lora) {
  await open(`/gallery?lora=${encodeURIComponent(lora)}`)
  await page.locator('[data-gallery-grid]').waitFor({ timeout: 10000 })
  await sleep(800)
  return page.locator('[data-gallery-grid] a[href^="/gallery/"]').count()
}
for (const [lora, label] of [
  [CROSS, 'crosscore'],
  [HANZI, 'Chinese name'],
]) {
  const want = q1('select count(*) c from image_loras where lora_name = ?', lora).c
  const got = await galleryCount(lora)
  check(
    got === want && want > 0,
    `gallery ?lora=${label}: ${got} images = image_loras ${want}`,
  )
}
check(
  (await page.locator('[data-filter-chip="lora"]').innerText()).includes(HANZI_DISPLAY),
  'gallery: LoRA chip with the display name',
)
// ＋ Filter → 로라: search + pick → ?lora=
await open('/gallery')
await page.locator('[data-gallery-grid]').waitFor({ timeout: 10000 })
await page.locator('[data-add-filter]').click()
await page.locator('[data-filter-option="lora"]').click()
const loraFilterDlg = page.locator('[data-lora-filter-dialog]')
await loraFilterDlg.waitFor({ timeout: 8000 })
await loraFilterDlg.locator('input').fill('crosscore')
await sleep(300)
const crossOpt = loraFilterDlg.locator(`[data-lora-filter-option=${av(CROSS)}]`)
check(
  (await crossOpt.count()) === 1 &&
    (await loraFilterDlg.locator(`[data-lora-filter-option=${av(BIBI)}]`).count()) === 0,
  '＋ Filter → 로라: search narrows the LoRA list',
)
await shot('gallery-lora-filter-1440')
await crossOpt.click()
await until(
  () => new URL(page.url()).searchParams.get('lora') === CROSS,
  6000,
  'lora filter in the URL',
)
await sleep(800)
check(
  new URL(page.url()).searchParams.get('lora') === CROSS &&
    (await page.locator('[data-gallery-grid] a[href^="/gallery/"]').count()) ===
      q1('select count(*) c from image_loras where lora_name = ?', CROSS).c,
  '＋ Filter → 로라: picking sets ?lora= and filters the grid',
)

// ── 5. workflow without the 87 LoRA node → warning, Generate allowed ──
await open(`/workspace/${projectId}?scene=${sceneA.id}`)
await tabs.nth(3).click()
await wfSelect.waitFor({ timeout: 10000 })
await pickWorkflow(WF_OK)
const noNode = page.locator('[data-comfy-no-lora-node]')
check(
  !!(await until(async () => (await noNode.count()) === 1, 6000, 'no-node warning')) &&
    (await noNode.innerText()).includes('이 워크플로엔 87 LoRA 노드가 없어 로라가 적용되지 않아요'),
  'Params: workflow without the 87 LoRA node → amber warning',
)
check(
  (await page.getByTestId('generate-blocked-reason').count()) === 0 && (await wsGenerate.isEnabled()),
  'Params: Generate still allowed',
)
await shot('params-no-lora-node-1440')
// generating with it: no keywords, no LoRAs recorded (like before LoRAs)
{
  await setCounts([1, 0])
  const g = await generateAndWait('no LoRA node scene A')
  const img = g.batch ? imagesOfBatch(g.batch.id)[0] : null
  const meta = json(img?.metadata) ?? {}
  const body = g.bodies.find((x) => x.promptId === meta.comfy?.promptId)?.body?.prompt
  const input = body?.['1']?.inputs ?? {}
  const sentChars = json(input.characters) ?? []
  check(
    !!img &&
      input.prompt === 'blender render, 2girls, cafe' &&
      !sentChars.some((c) => /bibi25d/.test(c.prompt ?? '')),
    `no 87 LoRA node: no keywords sent ("${input.prompt}")`,
  )
  const png = img ? pngTexts(logicalToDisk(img.file_path)) : {}
  check(
    (meta.loras ?? []).length === 0 &&
      imageLoraRows(img?.id ?? -1).length === 0 &&
      !(png.parameters ?? '').includes('<lora:') &&
      !JSON.stringify(meta).includes('@{sl:'),
    'no 87 LoRA node: no metadata.loras, no image_loras, no <lora:…> in the PNG',
  )
}
// the warning also counts library character + style LoRAs
{
  const saved = q1('select parameters from projects where id = ?', projectId).parameters
  const savedScene = q1('select loras from project_scenes where id = ?', sceneA.id).loras
  const p = json(saved)
  delete p.loras
  run('update projects set parameters = ? where id = ?', JSON.stringify(p), projectId)
  run(`update project_scenes set loras = '[]' where id = ?`, sceneA.id)
  await open(`/workspace/${projectId}?scene=${sceneA.id}`)
  await tabs.nth(3).click()
  check(
    !!(await until(async () => (await noNode.count()) === 1, 8000, 'warning from other LoRAs')),
    'Params: no-node warning also for library character / style LoRAs only',
  )
  run('update projects set parameters = ? where id = ?', saved, projectId)
  run('update project_scenes set loras = ? where id = ?', savedScene, sceneA.id)
  await open(`/workspace/${projectId}?scene=${sceneA.id}`)
  await tabs.nth(3).click()
  await page.getByTestId('engine-seg').waitFor({ timeout: 10000 })
}

// ── 4. engine NovelAI → no LoRAs, no keywords ──
await page.getByTestId('engine-seg').locator('[data-segment="nai"]').click()
await until(
  () => !json(q1('select parameters from projects where id = ?', projectId).parameters)?.engine,
  6000,
  'engine NAI saved',
)
check(
  (await page.locator('[data-lora-section="project"]').count()) === 1 &&
    (await page.locator('[data-lora-nai-note]').first().innerText()).includes('ComfyUI 엔진에서만 적용돼요'),
  'Params (NovelAI): project LoRAs kept with "ComfyUI 엔진에서만 적용돼요"',
)
check(
  (await page.locator('[data-scene-loras] [data-lora-nai-note]').count()) === 1,
  'scene LoRA section (NovelAI): the same note',
)
check(
  (await page.locator('[data-style-loras]').count()) === 0 &&
    (await page.locator('[data-style-other-engine-note]').count()) === 1,
  'Params (NovelAI): the ComfyUI style is marked "other engine", its LoRAs hidden',
)
await setCounts([1, 0])
const naiGen = await generateAndWait('NAI scene A')
const naiImg = naiGen.batch ? imagesOfBatch(naiGen.batch.id)[0] : null
const naiMeta = json(naiImg?.metadata) ?? {}
const naiPrompts = [
  naiMeta.prompts?.generalPrompt ?? '',
  ...(naiMeta.prompts?.characterPrompts ?? []).map((c) => c.prompt),
]
check(
  !!naiImg && naiMeta.engine !== 'comfyui' && naiGen.bodies.length === 0,
  'NovelAI: image generated by the mock (nothing sent to ComfyUI)',
)
check(
  naiMeta.prompts?.generalPrompt === '2girls, cafe' &&
    !naiMeta.style &&
    !naiPrompts.some((t) => /bibi25d|crosscore_style|blender3d|blender render|@\{sl:/.test(t)),
  `NovelAI: the ComfyUI style is skipped, no keywords / markers ("${naiMeta.prompts?.generalPrompt}")`,
)
check(
  !('loras' in naiMeta) && imageLoraRows(naiImg?.id ?? -1).length === 0,
  'NovelAI: no metadata.loras, no image_loras',
)

// ── 3. Quick: two styles in order (different LoRAs) ──
await open('/generate')
await page.evaluate(
  ([wf, ids]) =>
    localStorage.setItem(
      '87studio-quick-generate',
      JSON.stringify({
        generalPrompt: '1girl',
        negativePrompt: 'lowres',
        characters: [],
        parameters: {
          engine: 'comfyui',
          comfyWorkflowId: wf,
          style: { mode: 'multi', ids, pick: 'sequential' },
        },
        count: 2,
      }),
    ),
  [WF_LORA, [BLENDER_ID, CROSS_STYLE_ID]],
)
await page.reload({ waitUntil: 'load' })
// the agent client channel (SSE) never lets the network go idle
await page.waitForTimeout(800)
const quickBtn = page.getByRole('button', { name: /^\d+개 생성$/ }).first()
await quickBtn.waitFor({ timeout: 15000 })
// Quick Params: both styles' LoRAs shown read-only, grouped per style
{
  await page.getByRole('tab').nth(3).click()
  const box = page.locator('[data-style-loras]')
  await box.waitFor({ timeout: 10000 }).catch(() => {})
  check(
    (await page.locator(`[data-style-loras-group="${BLENDER_ID}"] [data-lora-row=${av(HANZI)}]`).count()) === 1 &&
      (await page.locator(`[data-style-loras-group="${CROSS_STYLE_ID}"] [data-lora-row=${av(CROSS)}]`).count()) === 1,
    'Quick Params: the chosen styles\' LoRAs shown per style (read-only)',
  )
  await box.scrollIntoViewIfNeeded().catch(() => {})
  await shot('quick-params-style-loras-1440')
}
{
  const before = q1('select coalesce(max(id),0) m from generation_batches').m
  const nPrompts = acceptedPrompts().length
  await until(async () => await quickBtn.isEnabled(), 8000, 'quick Generate enabled')
  await quickBtn.click()
  const b = await until(
    () => {
      const row = q1('select * from generation_batches where id > ?', before)
      return row && jobsOfBatch(row.id).length > 0 ? row : null
    },
    10000,
    'quick batch',
  )
  await until(
    () => b && jobsOfBatch(b.id).every((j) => ['completed', 'failed'].includes(j.status)),
    60000,
    'quick done',
    500,
  )
  const imgs = b ? imagesOfBatch(b.id) : []
  const bodies = acceptedPrompts().slice(nPrompts)
  const per = imgs.map((g) => {
    const m = json(g.metadata) ?? {}
    const body = bodies.find((x) => x.promptId === m.comfy?.promptId)?.body?.prompt
    return { m, sent: json(body?.['11']?.inputs?.loras), prompt: body?.['1']?.inputs?.prompt }
  })
  check(imgs.length === 2, `quick: 2 images (${imgs.length})`)
  check(
    sameLoras(per[0]?.sent, [{ name: HANZI, strength: 0.8 }]) &&
      sameLoras(per[1]?.sent, [{ name: CROSS, strength: 0.6 }]),
    `quick styles: image 1 → ls-blender LoRA only, image 2 → ls-cross LoRA only (${per.map((p) => JSON.stringify(p.sent)).join(' / ')})`,
  )
  check(
    per[0]?.prompt === 'blender3d, blender render, 1girl' &&
      per[1]?.prompt === 'crosscore_style, cross render, 1girl',
    `quick styles: each image only its style's keyword ("${per[0]?.prompt}" / "${per[1]?.prompt}")`,
  )
  check(
    per[0]?.m.loras?.[0]?.bundle === 'ls-blender' && per[1]?.m.loras?.[0]?.bundle === 'ls-cross',
    'quick styles: metadata.loras name the picked style',
  )
  check(
    per.length === 2 &&
      per[0].m.style?.id === BLENDER_ID &&
      per[1].m.style?.id === CROSS_STYLE_ID &&
      per.every((p) => !JSON.stringify(p.m).includes('@{sl:')),
    `quick styles: metadata.style per image, no @{sl:N} marker (${per.map((p) => p.m.style?.name).join(', ')})`,
  )
}

// ── 7. scene template LoRA → applied project scene ──
await open(`/workspace/${projectId}?scene=${sceneA.id}`)
await page.locator('button').filter({ hasText: /^씬 템플릿$/ }).first().click()
const tplDlg = page.locator('[data-testid="templates-dialog"]')
await tplDlg.waitFor({ timeout: 10000 })
await tplDlg.locator('[data-testid="pack-row"]').filter({ hasText: 'LS Pack' }).first().click()
await tplDlg.locator('[data-testid="scene-row"]').filter({ hasText: 'LS Tpl' }).first().click()
const tplSection = tplDlg.locator('[data-lora-section="template"]')
await tplSection.waitFor({ timeout: 8000 })
const tplToggle = tplSection.locator('button[aria-expanded]').first()
if ((await tplToggle.getAttribute('aria-expanded')) === 'false') await tplToggle.click()
await addLora(tplSection, CROSS)
await tplSection.locator(`[data-lora-row=${av(CROSS)}] [data-lora-trigger="crosscore_style"]`).click()
check(
  !!(await until(
    () =>
      sameLoras(json(q1('select loras from scenes where id = ?', tplSceneId).loras), [
        { name: CROSS, strength: 1, triggers: ['crosscore_style'] },
      ]),
    6000,
    'template LoRA saved',
  )),
  'scene template: LoRA crosscore (+ crosscore_style) autosaved',
)
await shot('template-1440')
const maxPs = q1('select coalesce(max(id),0) m from project_scenes').m
await tplDlg.locator('[data-testid="apply-scenes"]').click()
const applied = await until(
  () => q1('select * from project_scenes where id > ? and source_scene_id = ?', maxPs, tplSceneId),
  8000,
  'template applied',
)
check(
  !!applied &&
    sameLoras(json(applied.loras), [{ name: CROSS, strength: 1, triggers: ['crosscore_style'] }]) &&
    sameLoras(json(applied.lora_off), []),
  'apply template: the new project scene carries the template LoRA',
)
// keep the project's scene count stable for re-runs
if (applied) run('delete from project_scene_packs where id = ?', applied.project_scene_pack_id)

// ── 8. 390 screenshots ──
const m = await newPage(390, 844)
await open('/loras', m)
await m.locator('[data-lora-item]').first().waitFor({ timeout: 20000 })
await shot('page-list-390', m)
await itemOf(HANZI, m).click()
await m.locator(`[data-lora-detail=${av(HANZI)}]`).waitFor({ timeout: 10000 })
check(
  (await m.locator('[data-lora-detail] [data-lora-keyword="blender3d"]').count()) === 1,
  '390: LoRA detail opens (list → detail)',
)
await shot('page-detail-390', m)
await open(`/workspace/${projectId}?scene=${sceneA.id}`, m)
await m.getByRole('tab', { name: /Result|결과/ }).first().click().catch(() => {})
await sleep(800)
const mScene = m.locator('[data-scene-loras]').first()
await mScene.waitFor({ timeout: 10000 })
const mToggle = mScene.locator('> button[aria-expanded]')
if ((await mToggle.getAttribute('aria-expanded')) === 'false') await mToggle.click()
// at 390 the open scene sections (cast, parts, placeholders, LoRAs) are
// taller than the result panel: they scroll together with the image grid
await mScene.evaluate((el) => el.scrollIntoView({ block: 'start' }))
await sleep(300)
check(
  (await mScene.locator(`[data-lora-row=${av(CROSS)}]`).count()) === 1,
  '390: scene LoRA section shows the scene LoRA',
)
await shot('scene-section-390', m)
{
  const r = await m.evaluate(() => {
    const s = [...document.querySelectorAll('[data-scene-scroll]')].find(
      (el) => el.getClientRects().length > 0,
    )
    if (!s) return null
    s.scrollTop = s.scrollHeight
    const box = s.getBoundingClientRect()
    const last = s.lastElementChild?.getBoundingClientRect()
    const footer = [...document.querySelectorAll('[data-onboarding="generation-controls"]')]
      .map((el) => el.getBoundingClientRect())
      .find((b) => b.height > 0)
    return {
      scrolls: getComputedStyle(s).overflowY === 'auto' && s.scrollHeight > s.clientHeight,
      lastInside: !!last && last.bottom <= box.bottom + 1,
      aboveFooter: !footer || box.bottom <= footer.top + 1,
    }
  })
  await sleep(300)
  check(
    !!r && r.scrolls && r.lastInside && r.aboveFooter,
    `390: open scene sections + image grid scroll above the footer (${JSON.stringify(r)})`,
  )
  await shot('scene-scrolled-390', m)
}

await browser.close()
db.close()
wdb.close()
check(consoleErrors === 0, `no console errors (${consoleErrors})`)
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
