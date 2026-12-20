// Styles smoke (그림체, spec docs/superpowers/specs/2026-12-20-styles-split-design.md)
// against a NAI_MOCK server, with REAL writes to throwaway data.
//
// Two phases:
//   --prepare <db>  BEFORE the server starts: writes old style bundles + their
//                   references into a freshly seeded DB (the one-time
//                   migration runs at server start):
//                   sm-water / sm-oil (with an uploaded preview) / sm-ink
//                   (with a LoRA), a sequential wildcard sm-wc of water + oil,
//                   project P1 `@{slot:look}` with scene values water / oil /
//                   water…, P1 character prompt `@{bundle:sm-ink}`, project P2
//                   `@{bundle:sm-wc}` in the general prompt, project P3
//                   `@{bundle:sm-oil}` static, a template scene value, a text
//                   bundle with a style ref, an image linked to sm-water
//   (run)           against the server:
//     1. migration: styles rows, project / scene choices, prompt texts, no
//        style kind in bundles, preview copied, image_styles, no notice dialog
//     2. /styles: create, rename (duplicate name error), prompt / negative /
//        settings autosave, duplicate, delete with the usage note (project →
//        no style)
//     3. Params "One" → 1 image: style prompt in front, style negative after,
//        followed settings, metadata.style {id, name}, image_styles
//     4. Params "Several" + "In order" → 2 images, one style each; scene
//        "this scene only" → only that scene, back to the project
//     5. selection header ⋯ "Style…" on every scene, then back to follow
//     6. Save as style: gallery image (thumbnail + link, "Open style" toast),
//        /metadata upload (512px webp preview, duplicate name error), "save as
//        a text bundle" switch
//     7. gallery ?style= (count = image_styles) + ＋ Filter "Style", image
//        detail "Style: name" → /styles
//     8. Quick Generate: old local state converted once (parameters.style,
//        refs removed / text), not again after a reload; generation with the
//        migrated choice
//     9. screenshots 1440 / 390
//
// REFUSES to run unless the server shows the MOCK badge (NAI_MOCK=1) and the
// queue is idle, so it can never spend real NovelAI credits.
//
// Usage (throwaway data, dev server, from the repo root):
//   runtime/node/node.exe scripts/demo/seed.mjs --out demo-mock-styles
//   runtime/node/node.exe scripts/smoke/styles.mjs --prepare demo-mock-styles/data/studio.db
//   NAI_MOCK=1 NAI_MOCK_DELAY_MS=300 STUDIO_DATA_DIR=<repo>/demo-mock-styles/data \
//     runtime/node/node.exe node_modules/vite/bin/vite.js dev --port 3105 --strictPort
//   PW_CORE=<playwright-core> runtime/node/node.exe scripts/smoke/styles.mjs \
//     http://127.0.0.1:3105 demo-mock-styles/data/studio.db
//
// Needs a NEW seed each run (the migration runs once per DB).
// Args / env: argv[2] / SMOKE_BASE, argv[3] / SMOKE_DB, PW_CORE, CHROME,
//   SMOKE_OUT (screenshots).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const sharp = require('sharp')

// project ids in the demo seed (scripts/demo/seed.mjs)
const P1 = 5 // 6 scenes, 1 character
const P2 = 2 // 12 scenes
const P3 = 4

// ───────────────────────── --prepare ─────────────────────────
if (process.argv[2] === '--prepare') {
  const dbPath = path.resolve(process.argv[3] ?? 'demo-mock-styles/data/studio.db')
  const db = new Database(dbPath, { fileMustExist: true })
  const q1 = (sql, ...a) => db.prepare(sql).get(...a)
  const q = (sql, ...a) => db.prepare(sql).all(...a)
  const run = (sql, ...a) => db.prepare(sql).run(...a)
  if (q1(`select 1 from settings where key = 'styles_migrated'`)) {
    console.error('REFUSING: this DB was already migrated (seed a new one)')
    process.exit(2)
  }
  const bundle = (name, f) =>
    Number(
      run(
        `insert into prompt_bundles (name, kind, content, negative, style_params, loras, wildcard_mode)
         values (?, ?, ?, ?, ?, ?, ?)`,
        name,
        f.kind,
        f.content,
        f.negative ?? '',
        f.styleParams ? JSON.stringify(f.styleParams) : null,
        JSON.stringify(f.loras ?? []),
        f.mode ?? 'random',
      ).lastInsertRowid,
    )
  const water = bundle('sm-water', {
    kind: 'style',
    content: 'watercolor (medium), soft edges',
    negative: 'photo',
    styleParams: { steps: 37, cfgRescale: 0.16 },
  })
  const oil = bundle('sm-oil', {
    kind: 'style',
    content: 'oil painting (medium)',
    negative: 'flat color',
    styleParams: { scale: 7.5 },
  })
  bundle('sm-ink', {
    kind: 'style',
    content: 'ink sketch',
    loras: [{ name: 'ink.safetensors', strength: 0.7, triggers: ['inky'] }],
  })
  bundle('sm-wc', {
    kind: 'wildcard',
    mode: 'sequential',
    content: '@{bundle:sm-water}\n@{bundle:sm-oil}',
  })
  bundle('sm-textref', { kind: 'text', content: '@{bundle:sm-oil}, extra' })
  // uploaded preview of sm-oil
  const dataDir = path.dirname(dbPath)
  fs.mkdirSync(path.join(dataDir, 'bundle-previews'), { recursive: true })
  await sharp({
    create: { width: 64, height: 96, channels: 3, background: '#a06030' },
  })
    .webp()
    .toFile(path.join(dataDir, 'bundle-previews', `${oil}.webp`))
  run(
    'update prompt_bundles set preview_path = ? where id = ?',
    `data/bundle-previews/${oil}.webp`,
    oil,
  )
  // an image linked to sm-water
  const img = q1('select id from generated_images order by id limit 1')
  run('insert into image_bundles (image_id, bundle_id) values (?, ?)', img.id, water)

  // P1: per-scene style through the `look` placeholder (2nd scene = oil)
  run(
    'update projects set general_prompt = ? where id = ?',
    '1girl, @{slot:look}, maid',
    P1,
  )
  const scenes1 = q(
    `select ps.id, ps.placeholders from project_scenes ps
       join project_scene_packs sp on sp.id = ps.project_scene_pack_id
      where sp.project_id = ? order by sp.sort_order, sp.id, ps.sort_order, ps.id`,
    P1,
  )
  scenes1.forEach((s, i) => {
    const ph = JSON.parse(s.placeholders || '{}')
    ph.look = i === 1 ? '@{bundle:sm-oil}' : '@{bundle:sm-water}'
    run('update project_scenes set placeholders = ? where id = ?', JSON.stringify(ph), s.id)
  })
  const char1 = q1('select id from characters where project_id = ? order by slot_index', P1)
  run('update characters set char_prompt = ? where id = ?', 'smile, @{bundle:sm-ink}', char1.id)
  // P2: style wildcard in the general prompt
  run('update projects set general_prompt = ? where id = ?', '@{bundle:sm-wc}, 2girls', P2)
  // P3: static style
  run('update projects set general_prompt = ? where id = ?', '@{bundle:sm-oil}, cat', P3)
  // a template scene value
  const tpl = q1('select id, placeholders from scenes order by id limit 1')
  const tph = JSON.parse(tpl.placeholders || '{}')
  tph.look = '@{bundle:sm-water}'
  run('update scenes set placeholders = ? where id = ?', JSON.stringify(tph), tpl.id)
  db.close()
  console.log(`prepared ${dbPath}: 3 style bundles + references (P1 ${P1}, P2 ${P2}, P3 ${P3})`)
  process.exit(0)
}

// ───────────────────────── smoke ─────────────────────────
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
  process.argv[3] ?? process.env.SMOKE_DB ?? 'demo-mock-styles/data/studio.db',
)
const DATA_DIR = path.dirname(DB_PATH)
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

if (!fs.existsSync(DB_PATH)) refuse(`DB not found: ${DB_PATH}`)
const db = new Database(DB_PATH, { fileMustExist: true })
const q = (sql, ...a) => db.prepare(sql).all(...a)
const q1 = (sql, ...a) => db.prepare(sql).get(...a)
const run = (sql, ...a) => db.prepare(sql).run(...a)
const json = (s) => {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}
const idle = () =>
  q1(
    `select count(*) c from generation_jobs where status in ('pending','running')`,
  ).c === 0

const browser = await chromium.launch({
  executablePath:
    process.env.CHROME ??
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
})
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addInitScript(() => {
  try {
    localStorage.setItem('87studio-locale', 'en')
  } catch {}
})
const page = await ctx.newPage()
page.on('console', (m) => {
  if (m.type() !== 'error') return
  if (/Failed to load resource/.test(m.text())) return
  consoleErrors++
  console.log(`  [console.error] ${m.text().slice(0, 300)}`)
})
page.on('pageerror', (e) => {
  consoleErrors++
  console.log(`  [pageerror] ${e.message.slice(0, 300)}`)
})
const shot = async (name) => {
  const file = path.join(OUT, `styles-${name}.png`)
  await page.screenshot({ path: file })
  console.log(`  shot ${file}`)
}
let welcomeHandled = false
async function open(route) {
  await page.goto(BASE + route, { waitUntil: 'load' })
  // the agent client channel (SSE) never lets the network go idle
  await page.waitForTimeout(800)
  const welcome = page
    .getByRole('dialog')
    .filter({ hasText: 'Welcome to 87 Studio' })
  if (
    !welcomeHandled &&
    (await welcome
      .waitFor({ timeout: 2500 })
      .then(() => true)
      .catch(() => false))
  ) {
    await welcome.getByRole('button', { name: 'Skip', exact: true }).click()
    await sleep(500)
    welcomeHandled = true
  }
}

/** Replace the content of the CodeMirror editor `loc` with `text` */
async function typeText(loc, text) {
  await loc.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.press('Delete')
  await page.keyboard.type(text, { delay: 5 })
  await page.keyboard.press('Escape') // close autocomplete
  await sleep(1300) // 800ms debounced save
}

/** A real PNG with a NovelAI-style "Comment" tEXt chunk (what /metadata parses) */
async function buildNaiPng(file, comment) {
  const png = await sharp({
    create: {
      width: 640,
      height: 960,
      channels: 3,
      background: { r: 200, g: 120, b: 160 },
    },
  })
    .png()
    .toBuffer()
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const text = chunk(
    'tEXt',
    Buffer.from('Comment\0' + JSON.stringify(comment), 'utf8'),
  )
  const ihdrEnd = 8 + 4 + 4 + 13 + 4
  fs.writeFileSync(
    file,
    Buffer.concat([png.subarray(0, ihdrEnd), text, png.subarray(ihdrEnd)]),
  )
}

// ── preflight (Quick old state goes in before /generate is ever loaded) ──
await open('/')
const badge = await page
  .locator('[data-testid="mock-badge"]')
  .first()
  .waitFor({ timeout: 15000 })
  .then(() => true)
  .catch(() => false)
if (!badge)
  refuse(
    `${BASE} does not show the MOCK badge (server not started with NAI_MOCK=1)`,
  )
if (!idle()) refuse('the queue of that DB is not idle (pending/running jobs)')
if (!q1(`select 1 from styles where name = 'sm-water'`))
  refuse('no migrated sm-water style (run --prepare on a new seed before starting the server)')
check(true, 'preflight: MOCK badge visible, queue idle')

const styleRow = (name) => q1('select * from styles where name = ?', name)
const S = {
  water: styleRow('sm-water'),
  oil: styleRow('sm-oil'),
  ink: styleRow('sm-ink'),
}
const projParams = (id) =>
  json(q1('select parameters p from projects where id = ?', id).p) ?? {}
const projStyle = (id) => projParams(id).style ?? null
const sameChoice = (c, mode, ids, pick) =>
  !!c &&
  c.mode === mode &&
  JSON.stringify(c.ids) === JSON.stringify(ids) &&
  (pick === undefined || c.pick === pick)
const scenesOf = (pid) =>
  q(
    `select ps.* from project_scenes ps join project_scene_packs sp on sp.id = ps.project_scene_pack_id
      where sp.project_id = ? order by sp.sort_order, sp.id, ps.sort_order, ps.id`,
    pid,
  )
const sceneStyle = (id) =>
  json(q1('select style s from project_scenes where id = ?', id)?.s)
const imgsOf = (batchId) =>
  q(
    `select i.id, i.seed, i.project_scene_id, i.metadata from generated_images i
       join generation_jobs j on j.id = i.job_id
      where j.batch_id = ? order by i.id`,
    batchId,
  ).map((r) => ({ ...r, meta: JSON.parse(r.metadata) }))
const linkedStyles = (imageId) =>
  q('select style_id s from image_styles where image_id = ? order by 1', imageId).map(
    (r) => r.s,
  )

// ── 1. migration ──
check(
  !!S.water &&
    !!S.oil &&
    !!S.ink &&
    S.water.prompt === 'watercolor (medium), soft edges' &&
    S.water.negative === 'photo' &&
    json(S.water.params)?.steps === 37 &&
    json(S.ink.loras)?.[0]?.name === 'ink.safetensors',
  'migration: 3 style bundles → styles rows (prompt, negative, params, LoRAs)',
)
check(
  S.ink?.engine === 'comfyui' && S.water?.engine === 'nai' && S.oil?.engine === 'nai',
  `migration: engine from the old bundle (LoRAs → ComfyUI) ink=${S.ink?.engine} water=${S.water?.engine}`,
)
check(
  q1(`select count(*) c from prompt_bundles where kind = 'style'`).c === 0 &&
    q1(`select 1 from prompt_bundles where name = 'sm-wc'`) != null,
  'migration: style bundles deleted, the wildcard bundle kept',
)
check(
  S.oil?.preview_path === `data/style-previews/${S.oil?.id}.webp` &&
    fs.existsSync(path.join(DATA_DIR, 'style-previews', `${S.oil?.id}.webp`)),
  `migration: sm-oil preview copied to style-previews (${S.oil?.preview_path})`,
)
const firstImage = q1('select id from generated_images order by id limit 1').id
check(
  linkedStyles(firstImage).includes(S.water?.id),
  'migration: image_bundles link → image_styles',
)
const p1Scenes = scenesOf(P1)
check(
  sameChoice(projStyle(P1), 'single', [S.water.id]),
  `migration P1: project style = water (majority) ${JSON.stringify(projStyle(P1))}`,
)
check(
  sameChoice(json(p1Scenes[1].style), 'single', [S.oil.id]) &&
    p1Scenes.filter((_, i) => i !== 1).every((s) => s.style == null),
  'migration P1: 2nd scene "this scene only" = oil, the others follow',
)
check(
  p1Scenes.every((s) => !(s.placeholders ?? '').includes('@{bundle:')) &&
    json(p1Scenes[0].placeholders)?.look === '',
  'migration P1: adopted scene refs removed from the placeholder values',
)
check(
  q1('select char_prompt c from characters where project_id = ? order by slot_index', P1).c ===
    'smile, ink sketch',
  'migration P1: character prompt ref → style text',
)
check(
  sameChoice(projStyle(P2), 'multi', [S.water.id, S.oil.id], 'sequential') &&
    q1('select general_prompt g from projects where id = ?', P2).g === '2girls',
  `migration P2: style wildcard → several, in order (${JSON.stringify(projStyle(P2))})`,
)
check(
  sameChoice(projStyle(P3), 'single', [S.oil.id]) &&
    q1('select general_prompt g from projects where id = ?', P3).g === 'cat',
  'migration P3: static ref → one style, removed from the prompt',
)
check(
  q1(`select content c from prompt_bundles where name = 'sm-textref'`).c ===
    'oil painting (medium), extra' &&
    json(q1('select placeholders p from scenes order by id limit 1').p)?.look ===
      'watercolor (medium), soft edges',
  'migration: text bundle + template scene refs → style text',
)
const summary = json(q1(`select value v from settings where key = 'styles_migrated'`)?.v)
check(
  summary?.styles === 3 && summary?.lostLoraRefs === 1 && summary?.seen === false,
  `migration summary (${JSON.stringify(summary)})`,
)
await open('/bundles')
await page.locator('[data-list-row]').first().waitFor({ timeout: 15000 })
check(
  (await page.locator('[data-list-row]', { hasText: 'sm-water' }).count()) === 0 &&
    (await page.locator('[data-list-row]', { hasText: 'sm-wc' }).count()) === 1,
  'bundles page: no style bundles listed',
)

// no migration notice on /styles (the move is silent)
await open('/styles')
await page.locator('[data-style-item]').first().waitFor({ timeout: 10000 })
await sleep(800)
check(
  (await page.locator('[role="dialog"]').count()) === 0,
  'styles page: no migration notice dialog',
)
check(
  await page
    .locator(`[data-style-item="${S.oil.id}"] img[src*="/api/style-previews/"]`)
    .evaluate((img) => img.complete && img.naturalWidth > 0)
    .catch(() => false),
  'styles list: sm-oil thumbnail from the copied preview loads',
)

// ── 2. /styles CRUD ──
await page.locator('[data-new-style]').click()
await page.locator('[data-new-style-popover]').waitFor({ timeout: 5000 })
await shot('new-choice-1440')
await page.locator('[data-new-style-engine="nai"]').click()
const created = await until(
  () => q1(`select * from styles where name like 'New style%' order by id desc`),
  8000,
  'new style created',
)
const nameInput = page.locator('[data-style-name]')
await nameInput.waitFor({ timeout: 8000 })
check(
  created?.engine === 'nai' &&
    (await page.locator('[data-style-engine="nai"]').count()) === 1 &&
    (await page.locator('[data-lora-section="style"]').count()) === 0 &&
    (await page.locator('[data-style-sampler]').count()) === 1 &&
    (await page.locator('[data-style-comfy-sampler]').count()) === 0,
  `styles: ＋ New → NovelAI style (engine ${created?.engine}), one sampler row, no LoRA section`,
)
await nameInput.fill('sm-water')
check(
  await page
    .locator('[data-style-name-error]')
    .waitFor({ timeout: 4000 })
    .then(() => true)
    .catch(() => false),
  'styles: duplicate name → inline error',
)
await nameInput.fill('sm-new')
await until(() => styleRow('sm-new')?.id === created?.id, 6000, 'rename saved')
check(styleRow('sm-new')?.id === created?.id, 'styles: rename autosaved')
await typeText(page.locator('[data-style-prompt] .cm-content'), 'pastel, flat shading')
await page.locator('[data-style-negative] button[aria-expanded]').first().click()
await typeText(page.locator('[data-style-negative] .cm-content'), 'newneg')
const slider = page.locator('[data-style-settings] [role="slider"]').first()
await slider.focus()
for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
await sleep(1500)
const sNew = styleRow('sm-new')
check(
  sNew?.prompt === 'pastel, flat shading' &&
    sNew?.negative === 'newneg' &&
    json(sNew?.params)?.steps != null,
  `styles: prompt / negative / steps autosaved (${sNew?.prompt} | ${sNew?.negative} | ${sNew?.params})`,
)
// A → B → A without a reload: the edit is shown, not a stale cached copy
await page.locator(`[data-style-item="${S.water.id}"]`).click()
await page.locator(`[data-style-detail="${S.water.id}"]`).waitFor({ timeout: 8000 })
await page.locator(`[data-style-item="${created?.id}"]`).click()
await page.locator(`[data-style-detail="${created?.id}"]`).waitFor({ timeout: 8000 })
await sleep(500)
check(
  /pastel, flat shading/.test(await page.locator('[data-style-prompt] .cm-content').innerText()) &&
    (await page.locator('[data-style-name]').inputValue()) === 'sm-new',
  'styles: A → B → A shows the edited values',
)
await page.reload({ waitUntil: 'load' })
// the agent client channel (SSE) never lets the network go idle
await page.waitForTimeout(800)
await page.locator(`[data-style-detail="${created?.id}"]`).waitFor({ timeout: 10000 })
check(
  /pastel, flat shading/.test(await page.locator('[data-style-prompt] .cm-content').innerText()),
  'styles: edits survive a reload',
)
await shot('detail-1440')

// ＋ New → ComfyUI: its own sampler row + LoRAs; switching to NovelAI asks
{
  await page.locator('[data-new-style]').click()
  await page.locator('[data-new-style-engine="comfyui"]').click()
  const c = await until(
    () =>
      q1(
        `select * from styles where name like 'New style%' and engine = 'comfyui' order by id desc`,
      ),
    8000,
    'ComfyUI style created',
  )
  await page.locator(`[data-style-detail="${c?.id}"]`).waitFor({ timeout: 8000 })
  await page.locator('[data-style-name]').fill('sm-comfy')
  await until(() => styleRow('sm-comfy')?.id === c?.id, 6000, 'comfy rename saved')
  check(
    (await page.locator('[data-style-engine="comfyui"]').count()) === 1 &&
      (await page.locator('[data-lora-section="style"]').count()) === 1 &&
      (await page.locator(`[data-style-item="${c?.id}"] [data-style-engine-badge="comfyui"]`).count()) === 1,
    'styles: ＋ New → ComfyUI style (LoRA section, ComfyUI badge in the list)',
  )
  // values only ComfyUI can use, then switch → confirm lists them
  run(
    'update styles set params = ?, loras = ? where id = ?',
    JSON.stringify({ steps: 24, comfySampler: 'euler', comfyScheduler: 'simple' }),
    JSON.stringify([{ name: 'ink.safetensors', strength: 0.6, triggers: [] }]),
    c.id,
  )
  await page.reload({ waitUntil: 'load' })
  await page.waitForTimeout(800)
  await page.locator(`[data-style-detail="${c.id}"]`).waitFor({ timeout: 10000 })
  await page.locator('[data-lora-row]').first().waitFor({ timeout: 8000 }).catch(() => {})
  await shot('detail-comfy-1440')
  await page.locator('[data-style-engine] [data-segment="nai"]').click()
  const ask = page.locator('[data-style-engine-confirm]')
  check(
    await ask
      .waitFor({ timeout: 5000 })
      .then(
        async () =>
          (await ask.locator('[data-style-engine-loss="sampler"]').count()) === 1 &&
          (await ask.locator('[data-style-engine-loss="loras"]').count()) === 1,
      )
      .catch(() => false),
    'styles: switching ComfyUI → NovelAI asks first (sampler + LoRAs listed)',
  )
  await ask.getByRole('button').last().click()
  await until(() => styleRow('sm-comfy')?.engine === 'nai', 6000, 'engine switched')
  const sw = styleRow('sm-comfy')
  check(
    sw?.engine === 'nai' &&
      JSON.stringify(json(sw?.params)) === JSON.stringify({ steps: 24 }) &&
      JSON.stringify(json(sw?.loras)) === '[]',
    `styles: switched → ComfyUI sampler + LoRAs cleared (${sw?.params} ${sw?.loras})`,
  )
  // back to ComfyUI: nothing to lose → no question
  await page.locator('[data-style-engine] [data-segment="comfyui"]').click()
  await until(() => styleRow('sm-comfy')?.engine === 'comfyui', 6000, 'engine back')
  check(
    styleRow('sm-comfy')?.engine === 'comfyui' &&
      (await page.locator('[data-style-engine-confirm]').count()) === 0,
    'styles: switching with nothing to clear does not ask',
  )
  // back to sm-new for the duplicate / delete steps
  await page.locator(`[data-style-item="${created?.id}"]`).click()
  await page.locator(`[data-style-detail="${created?.id}"]`).waitFor({ timeout: 8000 })
}
// duplicate
await page.locator('[data-style-menu]').click()
await page.locator('[data-style-duplicate]').click()
const dup = await until(
  () => q1(`select * from styles where name like 'sm-new (Copy%'`),
  6000,
  'duplicate created',
)
check(
  dup?.prompt === 'pastel, flat shading' && dup?.negative === 'newneg',
  `styles: duplicate "${dup?.name}" copies the values`,
)
// delete while used by a project → note, project → no style
run(
  'update projects set parameters = ? where id = ?',
  JSON.stringify({ ...projParams(P3), style: { mode: 'single', ids: [dup.id], pick: 'random' } }),
  P3,
)
await open(`/styles?style=${dup.id}`)
await page.locator(`[data-style-detail="${dup.id}"]`).waitFor({ timeout: 10000 })
await page.locator('[data-style-menu]').click()
await page.locator('[data-style-delete]').click()
const usage = page.locator('[data-style-usage]')
check(
  await usage
    .waitFor({ timeout: 5000 })
    .then(async () => /1 projects/.test(await usage.innerText()))
    .catch(() => false),
  'styles: delete dialog names the project using it',
)
await page.getByRole('alertdialog').getByRole('button').last().click()
await until(() => !styleRow(dup.name), 6000, 'duplicate deleted')
check(
  !styleRow(dup.name) && !(projStyle(P3)?.ids ?? []).includes(dup.id) &&
    (projStyle(P3) == null || projStyle(P3).mode === 'none'),
  `styles: deleted → the project has no style (${JSON.stringify(projStyle(P3))})`,
)
run(
  'update projects set parameters = ? where id = ?',
  JSON.stringify({ ...projParams(P3), style: { mode: 'single', ids: [S.oil.id], pick: 'random' } }),
  P3,
)

// ── 3. Params "One" → 1 image ──
async function setCounts(want) {
  const inputs = page.locator('[title="Images to generate"] input')
  await inputs.first().waitFor({ timeout: 15000 })
  const n = await inputs.count()
  for (let i = 0; i < n; i++) {
    const w = want[i] ?? 0
    const input = inputs.nth(i)
    if ((await input.inputValue()) === String(w)) continue
    await input.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type(String(w))
    await page.keyboard.press('Enter')
    await sleep(120)
  }
}
async function generate(label, expect) {
  const before = q1('select coalesce(max(id),0) m from generation_batches').m
  await page
    .getByRole('button', { name: /^Generate \d+$/ })
    .first()
    .click()
  const b = await until(
    () => q1('select * from generation_batches where id > ?', before),
    10000,
    `${label}: batch created`,
  )
  await until(
    () => b && idle() && imgsOf(b.id).length >= expect,
    60000,
    `${label}: finished`,
    400,
  )
  return b ? imgsOf(b.id) : []
}
const paramsTab = () => page.getByRole('tab', { name: 'Params' }).click()
const styleSection = page.locator('[data-style-section]')

const p1Before = projParams(P1)
await open(`/workspace/${P1}?scene=${p1Scenes[0].id}`)
await paramsTab()
await styleSection.waitFor({ timeout: 10000 })
check(
  (await styleSection.locator('[data-style-choice]').getAttribute('data-style-choice')) ===
    'single' &&
    /sm-water/.test(await styleSection.locator('[data-style-select]').innerText()),
  'Params: migrated project shows One · sm-water',
)
check(
  (await page.locator('[data-param-value="steps"]').innerText()) === 'Style · 37' &&
    (await page.locator('[data-style-follow="steps"]').getAttribute('aria-checked')) === 'true',
  'Params: steps follows the style ("Style · 37")',
)
// None → One → pick sm-water through the UI
await styleSection.locator('[data-segment="none"]').click()
await until(() => projStyle(P1) == null, 6000, 'style none saved')
check(
  projStyle(P1) == null && (await page.locator('[data-style-follow]').count()) === 0,
  'Params: None → parameters.style removed, no follow switches',
)
await styleSection.locator('[data-segment="single"]').click()
await styleSection.locator('[data-style-select]').click()
await page.locator(`[role="option"][data-style-option="${S.water.id}"]`).waitFor({ timeout: 5000 })
check(
  (await page.locator(`[role="option"][data-style-option="${S.ink.id}"]`).count()) === 0,
  'Params (NovelAI project): the ComfyUI style sm-ink is not offered',
)
await page.locator(`[role="option"][data-style-option="${S.water.id}"]`).click()
await until(() => sameChoice(projStyle(P1), 'single', [S.water.id]), 6000, 'single water saved')
check(sameChoice(projStyle(P1), 'single', [S.water.id]), 'Params: One · sm-water saved')
await shot('params-1440')
await setCounts([1])
const one = await generate('single', 1)
const oneImg = one[0]
const baseSteps = p1Before.steps ?? 28
check(
  oneImg?.meta.prompts.generalPrompt.startsWith('watercolor (medium), soft edges, 1girl') &&
    !oneImg?.meta.prompts.generalPrompt.includes('@{'),
  `single: style prompt in front of the general prompt ("${oneImg?.meta.prompts.generalPrompt}")`,
)
check(
  oneImg?.meta.prompts.negativePrompt.endsWith(', photo'),
  `single: style negative after the negative (…${oneImg?.meta.prompts.negativePrompt.slice(-30)})`,
)
check(
  oneImg?.meta.parameters.steps === 37 && oneImg?.meta.parameters.cfgRescale === 0.16,
  `single: followed settings (steps ${oneImg?.meta.parameters.steps} vs project ${baseSteps})`,
)
check(
  oneImg?.meta.style?.id === S.water.id &&
    oneImg?.meta.style?.name === 'sm-water' &&
    oneImg?.meta.style?.applied?.includes('steps') &&
    oneImg?.meta.style?.bundle === undefined,
  `single: metadata.style ${JSON.stringify(oneImg?.meta.style)}`,
)
check(
  JSON.stringify(linkedStyles(oneImg?.id)) === JSON.stringify([S.water.id]),
  'single: image_styles row',
)

// ── 4. Several + In order → 2 images; scene override ──
await styleSection.locator('[data-segment="multi"]').click()
await until(
  () => sameChoice(projStyle(P1), 'multi', [S.water.id]),
  6000,
  'switch to several keeps water',
)
await styleSection.locator('[data-style-add]').click()
await page.locator(`[data-style-picker] [data-style-option="${S.oil.id}"]`).click()
await styleSection.locator('[data-style-pick] [data-segment="sequential"]').click()
await until(
  () => sameChoice(projStyle(P1), 'multi', [S.water.id, S.oil.id], 'sequential'),
  6000,
  'several in order saved',
)
check(
  sameChoice(projStyle(P1), 'multi', [S.water.id, S.oil.id], 'sequential') &&
    (await styleSection.locator('[data-style-chip]').count()) === 2,
  'Params: Several [water, oil] · In order saved (2 chips)',
)
check(
  (await page.locator('[data-param-value="steps"]').innerText()) === 'Style · per image',
  'Params: several → "Style · per image"',
)
await setCounts([2])
const multi = await generate('several in order', 2)
check(
  multi.length === 2 &&
    multi[0].meta.style?.name === 'sm-water' &&
    multi[1].meta.style?.name === 'sm-oil' &&
    multi[1].meta.prompts.generalPrompt.startsWith('oil painting (medium), 1girl') &&
    multi[1].meta.prompts.negativePrompt.endsWith(', flat color') &&
    multi[1].meta.parameters.scale === 7.5,
  `several in order: image 1 water, image 2 oil (${multi.map((m) => m.meta.style?.name)})`,
)
check(
  JSON.stringify(linkedStyles(multi[1]?.id)) === JSON.stringify([S.oil.id]),
  'several: image_styles = the picked style',
)
// a project without a style: scene "One" / "Several" without a pick keeps
// following the project (nothing stored)
{
  const P0 = 1
  const s0 = scenesOf(P0)[0]
  check(projStyle(P0) == null, 'project 1 has no style (seed)')
  await open(`/workspace/${P0}?scene=${s0.id}`)
  const r0 = page.locator('[data-scene-style]')
  await r0.waitFor({ timeout: 10000 })
  await r0.locator('[data-scene-style-change]').click()
  const p0 = page.locator('[data-scene-style-popover]')
  await p0.waitFor({ timeout: 5000 })
  await p0.locator('[data-segment="single"]').click()
  await p0.locator('[data-segment="multi"]').click()
  await sleep(1500) // past the debounced save
  check(
    q1('select style s from project_scenes where id = ?', s0.id).s == null &&
      (await r0.getAttribute('data-scene-style')) === 'follow',
    'scene row: "One" / "Several" without a pick keeps following the project (style NULL)',
  )
  await page.keyboard.press('Escape')
}
// scene 3 "this scene only" = oil
const s3 = p1Scenes[2]
await open(`/workspace/${P1}?scene=${s3.id}`)
const row = page.locator('[data-scene-style]')
await row.waitFor({ timeout: 10000 })
check(
  (await row.getAttribute('data-scene-style')) === 'follow' &&
    /sm-water/.test(await row.locator('[data-scene-style-value]').innerText()),
  'scene row: follows the project',
)
await row.locator('[data-scene-style-change]').click()
const pop = page.locator('[data-scene-style-popover]')
await pop.waitFor({ timeout: 5000 })
await pop.locator('[data-segment="single"]').click()
await pop.locator('[data-style-select]').click()
await page.locator(`[role="option"][data-style-option="${S.oil.id}"]`).waitFor({ timeout: 5000 })
check(
  (await page.locator(`[role="option"][data-style-option="${S.ink.id}"]`).count()) === 0,
  'scene row (NovelAI project): the ComfyUI style is not offered',
)
await page.locator(`[role="option"][data-style-option="${S.oil.id}"]`).click()
await until(() => sameChoice(sceneStyle(s3.id), 'single', [S.oil.id]), 6000, 'scene style saved')
check(
  sameChoice(sceneStyle(s3.id), 'single', [S.oil.id]),
  'scene row: "this scene only" = oil saved',
)
await page.keyboard.press('Escape')
await until(async () => (await row.getAttribute('data-scene-style')) === 'scene', 4000, 'own badge')
check(
  (await row.locator('[data-scene-style-own]').count()) === 1 &&
    /sm-oil/.test(await row.locator('[data-scene-style-value]').innerText()),
  'scene row: "This scene only" badge + sm-oil',
)
await shot('scene-row-1440')
// scene 1 + scene 3 → scene 1 water (in order, index 0), scene 3 oil
await setCounts([1, 0, 1])
const mix = await generate('scene override', 2)
const mix1 = mix.find((m) => m.project_scene_id === p1Scenes[0].id)
const mix3 = mix.find((m) => m.project_scene_id === s3.id)
check(
  mix1?.meta.style?.name === 'sm-water' &&
    mix3?.meta.style?.name === 'sm-oil' &&
    mix3?.meta.prompts.generalPrompt.startsWith('oil painting (medium), 1girl'),
  `scene override: scene 1 project style, scene 3 its own (${mix1?.meta.style?.name} / ${mix3?.meta.style?.name})`,
)
// a ComfyUI style left in a NovelAI choice: shown as "other engine", skipped
run(
  'update project_scenes set style = ? where id = ?',
  JSON.stringify({ mode: 'multi', ids: [S.oil.id, S.ink.id], pick: 'sequential' }),
  s3.id,
)
await open(`/workspace/${P1}?scene=${s3.id}`)
await row.waitFor({ timeout: 10000 })
await row.locator('[data-scene-style-change]').click()
await pop.waitFor({ timeout: 5000 })
check(
  (await pop.locator(`[data-style-chip][data-style-other-engine]`).count()) === 1,
  'scene row: a ComfyUI style in a NovelAI choice is marked "other engine"',
)
await shot('other-engine-1440')
await page.keyboard.press('Escape')
await setCounts([0, 0, 2])
const skip = await generate('other engine skipped', 2)
check(
  skip.length === 2 &&
    skip.every(
      (m) =>
        m.meta.style?.name === 'sm-oil' &&
        !m.meta.prompts.generalPrompt.includes('ink sketch'),
    ),
  `other engine: the ComfyUI style is skipped, Generate not blocked (${skip.map((m) => m.meta.style?.name)})`,
)
await row.locator('[data-scene-style-change]').click()
await pop.locator('[data-scene-style-reset]').click()
await until(() => sceneStyle(s3.id) == null, 6000, 'back to project')
await page.keyboard.press('Escape')
check(
  sceneStyle(s3.id) == null &&
    (await until(async () => (await row.getAttribute('data-scene-style')) === 'follow', 4000, 'follow row')),
  'scene row: back to the project (NULL)',
)

// ── 5. bulk "Style…" ──
async function bulkStyle(apply) {
  await page.getByRole('button', { name: 'More scene options' }).first().click()
  await page.getByRole('menuitem', { name: 'Select', exact: true }).click()
  const header = page.locator('[data-selection-header]').first()
  await header.waitFor({ timeout: 5000 })
  await header.getByRole('checkbox').click()
  await header.locator('button[aria-label="More selection actions"]').click()
  await page.locator('[data-bulk-style-item]').click()
  const dlg = page.locator('[data-bulk-style]')
  await dlg.waitFor({ timeout: 4000 })
  await apply(dlg)
  await dlg.locator('[data-bulk-style-apply]').click()
  await dlg.waitFor({ state: 'hidden', timeout: 6000 })
  await page.keyboard.press('Escape')
}
await bulkStyle(async (dlg) => {
  await dlg.locator('[data-segment="set"]').click()
  await dlg.locator('[data-segment="single"]').click()
  await dlg.locator('[data-style-select]').click()
  await page.locator(`[role="option"][data-style-option="${S.oil.id}"]`).click()
  await shot('bulk-1440')
})
await until(
  () => p1Scenes.every((s) => sameChoice(sceneStyle(s.id), 'single', [S.oil.id])),
  6000,
  'bulk set',
)
check(
  p1Scenes.every((s) => sameChoice(sceneStyle(s.id), 'single', [S.oil.id])),
  `bulk: all ${p1Scenes.length} scenes = oil (this scene only)`,
)
await open(`/workspace/${P1}?scene=${s3.id}`)
await bulkStyle(async () => {}) // default target = follow the project
await until(() => p1Scenes.every((s) => sceneStyle(s.id) == null), 6000, 'bulk follow')
check(
  p1Scenes.every((s) => sceneStyle(s.id) == null),
  'bulk: all scenes back to the project',
)

// ── 6. Save as style ──
const saveDlg = page.locator('[data-save-as-style="dialog"]')
await open(`/gallery/${oneImg.id}`)
await page.locator('[data-save-as-style="open"]').first().click()
await saveDlg.waitFor({ timeout: 10000 })
await saveDlg.locator('[data-save-negative] .cm-content').waitFor({ timeout: 10000 })
check(
  /watercolor/.test(await saveDlg.locator('.cm-content').first().innerText()) &&
    (await saveDlg.locator('[data-save-setting]').count()) >= 4,
  'save as style (gallery): prefilled prompt + settings',
)
await saveDlg.locator('[data-save-name]').fill('sm-saved')
await saveDlg.locator('[data-save-submit]').click()
const saved = await until(() => styleRow('sm-saved'), 8000, 'sm-saved created')
check(
  saved?.thumbnail_image_id === oneImg.id &&
    linkedStyles(oneImg.id).includes(saved?.id) &&
    saved?.prompt.startsWith('watercolor (medium), soft edges, 1girl') &&
    json(saved?.params)?.steps === 37,
  'save as style (gallery): thumbnail + image_styles link + prompt + settings',
)
const openAction = page.locator('[data-sonner-toast] [data-button]').first()
await openAction.waitFor({ timeout: 8000 })
await openAction.click()
await page.waitForURL(new RegExp(`/styles\\?.*style=${saved?.id}`), { timeout: 10000 })
check(
  await page
    .locator(`[data-style-detail="${saved?.id}"]`)
    .waitFor({ timeout: 10000 })
    .then(() => true)
    .catch(() => false),
  'save as style: toast action opens the new style',
)
// /metadata upload
const pngFile = path.join(OUT, 'styles-smoke-nai.png')
await buildNaiPng(pngFile, {
  prompt: 'artist:smokeartist, soft shading',
  uc: 'lowres, watermark',
  steps: 28,
  scale: 5.5,
  cfg_rescale: 0.16,
  width: 832,
  height: 1216,
  sampler: 'k_euler_ancestral',
  noise_schedule: 'karras',
  seed: 1234,
})
await open('/metadata')
await page.locator('input[type="file"]').first().setInputFiles(pngFile)
await page.locator('[data-save-as-style="open"]').click()
await saveDlg.waitFor({ timeout: 10000 })
await saveDlg.locator('[data-save-name]').fill('sm-saved')
check(
  await saveDlg
    .locator('[data-save-name-error]')
    .waitFor({ timeout: 5000 })
    .then(async () => await saveDlg.locator('[data-save-submit]').isDisabled())
    .catch(() => false),
  'save as style (/metadata): duplicate name → inline error, Save disabled',
)
await saveDlg.locator('[data-save-name]').fill('sm-meta')
await shot('save-dialog-1440')
await saveDlg.locator('[data-save-submit]').click()
const meta = await until(() => styleRow('sm-meta'), 8000, 'sm-meta created')
const pv = path.join(DATA_DIR, 'style-previews', `${meta?.id}.webp`)
const pvMeta = fs.existsSync(pv) ? await sharp(pv).metadata() : null
check(
  meta?.prompt === 'artist:smokeartist, soft shading' &&
    meta?.negative === 'lowres, watermark' &&
    json(meta?.params)?.scale === 5.5 &&
    meta?.preview_path === `data/style-previews/${meta?.id}.webp` &&
    pvMeta?.format === 'webp' &&
    Math.max(pvMeta.width, pvMeta.height) === 512,
  `save as style (/metadata): values + 512px webp preview (${pvMeta?.width}x${pvMeta?.height})`,
)
// text bundle switch
await open('/metadata')
await page.locator('input[type="file"]').first().setInputFiles(pngFile)
await page.locator('[data-save-as-style="open"]').click()
await saveDlg.waitFor({ timeout: 10000 })
await saveDlg.locator('[data-save-as-text] [role="switch"]').click()
check(
  (await saveDlg.locator('[data-save-negative]').count()) === 0 &&
    (await saveDlg.locator('[data-save-settings]').count()) === 0,
  'save as text bundle: negative / settings hidden',
)
await saveDlg.locator('[data-save-name]').fill('sm-text')
await saveDlg.locator('[data-save-submit]').click()
await until(
  () => q1(`select * from prompt_bundles where name = 'sm-text'`),
  8000,
  'sm-text created',
)
check(
  q1(`select kind, content from prompt_bundles where name = 'sm-text'`)?.kind === 'text' &&
    !styleRow('sm-text'),
  'save as text bundle: a text bundle, not a style',
)

// ── 7. gallery ?style= + image detail ──
const waterCount = q1('select count(*) c from image_styles where style_id = ?', S.water.id).c
await open(`/gallery?style=${S.water.id}`)
await page.locator('[data-gallery-grid]').waitFor({ timeout: 10000 })
await sleep(800)
const gotCount = await page.locator('[data-gallery-grid] a[href^="/gallery/"]').count()
check(
  gotCount === waterCount && waterCount >= 3,
  `gallery ?style=water: ${gotCount} images = image_styles ${waterCount}`,
)
check(
  /sm-water/.test(await page.locator('[data-filter-chip="style"]').innerText()),
  'gallery: style chip with the name',
)
await open('/gallery')
await page.locator('[data-gallery-grid]').waitFor({ timeout: 10000 })
await page.locator('[data-add-filter]').click()
await page.locator('[data-filter-option="style"]').click()
const sfd = page.locator('[data-style-filter-dialog]')
await sfd.waitFor({ timeout: 8000 })
await sfd.locator(`[data-style-filter-option="${S.oil.id}"]`).click()
await until(
  () => new URL(page.url()).searchParams.get('style') === String(S.oil.id),
  6000,
  'style filter in the URL',
)
check(
  new URL(page.url()).searchParams.get('style') === String(S.oil.id),
  '＋ Filter → Style: picking sets ?style=',
)
await open(`/gallery/${multi[1].id}`)
const infoStyle = page.locator('[data-image-style]').first()
await infoStyle.waitFor({ timeout: 10000 })
check(
  (await infoStyle.getAttribute('data-image-style')) === String(S.oil.id) &&
    /sm-oil/.test(await infoStyle.innerText()),
  'image detail: "Style: sm-oil"',
)
await infoStyle.locator('a').click()
await page.waitForURL(new RegExp(`/styles\\?.*style=${S.oil.id}`), { timeout: 10000 })
await page.locator(`[data-style-detail="${S.oil.id}"]`).waitFor({ timeout: 10000 })
check(
  (await page.locator('[data-style-image]').count()) >= 1,
  'image detail → /styles detail with "Images with this style"',
)
// overlay from /styles walks only that style's images (detailStyle)
{
  const waterIds = new Set(
    q('select image_id i from image_styles where style_id = ?', S.water.id).map((r) => r.i),
  )
  await open(`/styles?style=${S.water.id}`)
  await page.locator('[data-style-image]').first().click()
  const param = (k) => new URL(page.url()).searchParams.get(k)
  await until(() => param('imageDetail'), 6000, 'overlay opened')
  const seen = new Set([Number(param('imageDetail'))])
  // walk both ways until the ends (no next / prev = the URL stops changing)
  for (const key of ['ArrowRight', 'ArrowLeft']) {
    for (let i = 0; i < waterIds.size + 2; i++) {
      await sleep(1200) // the overlay binds the arrow keys once its data loads
      const before = param('imageDetail')
      await page.keyboard.press(key)
      let moved = false
      for (let t = 0; t < 10 && !moved; t++) {
        await sleep(250)
        moved = param('imageDetail') !== before
      }
      if (!moved) break
      seen.add(Number(param('imageDetail')))
    }
  }
  check(
    param('detailStyle') === String(S.water.id) &&
      seen.size === waterIds.size &&
      [...seen].every((id) => waterIds.has(id)),
    `overlay from /styles: detailStyle walk stays in the style (${seen.size}/${waterIds.size})`,
  )
  await page.keyboard.press('Escape')
}

// ── 8. Quick: old local state converted once ──
const QUICK_KEY = '87studio-quick-generate'
const oldQuick = {
  generalPrompt: '@{bundle:sm-wc}, quickgirl',
  negativePrompt: 'qneg, @{bundle:sm-ink}',
  characters: [],
  parameters: {},
  count: 2,
}
await page.evaluate(
  ([k, v]) => {
    localStorage.removeItem('87studio-quick-styles-migrated')
    localStorage.setItem(k, JSON.stringify(v))
  },
  [QUICK_KEY, oldQuick],
)
await open('/generate')
const quickState = () =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), QUICK_KEY)
const converted = await until(
  async () => {
    const s = await quickState()
    return s?.parameters?.style ? s : null
  },
  10000,
  'quick state converted',
)
check(
  sameChoice(converted?.parameters?.style, 'multi', [S.water.id, S.oil.id], 'sequential') &&
    converted?.generalPrompt === 'quickgirl' &&
    converted?.negativePrompt === 'qneg, ink sketch',
  `Quick: converted once (${JSON.stringify(converted?.parameters?.style)}, "${converted?.generalPrompt}", "${converted?.negativePrompt}")`,
)
check(
  (await page.evaluate(() => localStorage.getItem('87studio-quick-styles-migrated'))) != null,
  'Quick: migration marker stored',
)
// a reload does not convert again (old refs put back stay as they are)
await page.evaluate(
  ([k, v]) => localStorage.setItem(k, JSON.stringify(v)),
  [QUICK_KEY, { ...oldQuick, parameters: { style: converted.parameters.style } }],
)
await page.reload({ waitUntil: 'load' })
// the agent client channel (SSE) never lets the network go idle
await page.waitForTimeout(800)
await sleep(1500)
check(
  (await quickState())?.generalPrompt === '@{bundle:sm-wc}, quickgirl',
  'Quick: second load does not convert again',
)
// generate with the migrated choice (plain prompt)
await page.evaluate(
  ([k, v]) => localStorage.setItem(k, JSON.stringify(v)),
  [QUICK_KEY, { ...converted, generalPrompt: 'quickgirl', count: 2 }],
)
await page.reload({ waitUntil: 'load' })
// the agent client channel (SSE) never lets the network go idle
await page.waitForTimeout(800)
await page.getByRole('tab', { name: 'Params' }).click().catch(() => {})
check(
  (await styleSection
    .locator('[data-style-choice]')
    .getAttribute('data-style-choice')
    .catch(() => null)) === 'multi' &&
    (await styleSection.locator('[data-style-chip]').count()) === 2,
  'Quick Params: Several with 2 chips',
)
const quickImgs = await generate('quick', 2)
check(
  quickImgs.length === 2 &&
    quickImgs[0].meta.style?.name === 'sm-water' &&
    quickImgs[1].meta.style?.name === 'sm-oil' &&
    quickImgs[0].meta.prompts.generalPrompt === 'watercolor (medium), soft edges, quickgirl',
  `Quick: styles per image in order (${quickImgs.map((m) => m.meta.style?.name)})`,
)

// ── 6b. settings: delay jitter (kept from the style-bundle smoke) ──
await open('/settings')
const jitter = page.locator('[data-delay-jitter]')
await jitter.waitFor({ timeout: 10000 })
const jitterBefore = await jitter.getAttribute('aria-checked')
await jitter.click()
await until(
  () =>
    q1(`select value v from settings where key = 'generation_delay_jitter'`)?.v ===
    (jitterBefore === 'true' ? '0' : '1'),
  8000,
  'jitter setting saved',
)
check(true, 'settings: "Vary delay randomly" saved')

// ── 9. screenshots 390 ──
await page.setViewportSize({ width: 390, height: 844 })
await open(`/styles?style=${S.water.id}`)
await page.locator(`[data-style-detail="${S.water.id}"]`).waitFor({ timeout: 10000 })
await shot('detail-390')
await open(`/workspace/${P1}?scene=${p1Scenes[0].id}`)
await page.getByRole('tab', { name: 'Params' }).click().catch(() => {})
await styleSection.waitFor({ timeout: 10000 }).catch(() => {})
await shot('params-390')
const overflow = await page.evaluate(
  () => document.documentElement.scrollWidth > window.innerWidth + 1,
)
check(!overflow, '390: no horizontal overflow on the Params tab')
await page.setViewportSize({ width: 1440, height: 900 })

check(consoleErrors === 0, `no console errors (${consoleErrors})`)
await browser.close()
db.close()
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
