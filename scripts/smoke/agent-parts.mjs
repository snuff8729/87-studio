// Studio Agent "parts + LoRA tools" smoke against a NAI_MOCK server + the
// fake LLM, with REAL writes. Every tool call comes from the generic fake-llm
// scenario `[[s:call]]` (tool + args set with `POST /__control {vars}`).
//
// Exercises: library character / outfit item with a variable (created by the
// agent), renameVariables live on /characters (+ ↶ renames back), axes
// (create / reorder / delete value) and a sub-area live on the Axes tab,
// presets with variable values, workspace slot parts (link + outfit vars +
// local axis + LoRA) live in the Chars tab, scene parts / scene LoRAs,
// get_current_screen naming the selected character, update_lora keywords live
// on /loras (+ ↶), Quick Generate characters (add with parts, outfit edit
// keeps vars, duplicate + ↶), delete_outfit_item (card) + ↶ recreating it and
// relinking the slot, and detach_character + /undo "Undo all". The DB is
// cross-checked read-only; the only direct writes are the ComfyUI settings
// (`comfy_dir` = a temp folder with header-only LoRA files, `comfy_url` = an
// unused local port so nothing reaches a real ComfyUI).
//
// REFUSES to run unless the server shows the MOCK badge (NAI_MOCK=1) and the
// fake LLM answers on FAKE_LLM.
//
// Usage (throwaway data, from the repo root):
//   node scripts/demo/seed.mjs --out demo-mock
//   NAI_MOCK=1 STUDIO_DATA_DIR=<repo>/demo-mock/data \
//     node node_modules/vite/bin/vite.js dev --port 3100 --strictPort
//   node scripts/smoke/fake-llm.mjs --port 8299      # log: OS temp folder
//   PW_CORE=<playwright-core> node scripts/smoke/agent-parts.mjs \
//     http://127.0.0.1:3100 demo-mock/data/studio.db
//
// Args / env: as in agent.mjs (SMOKE_BASE, SMOKE_DB, FAKE_LLM, PW_CORE,
// CHROME, SMOKE_OUT); NO_COMFY_PORT (default 8238) = the unused port for
// `comfy_url`. Re-runnable on the same data (new names each run).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')

const PW_CORE =
  process.env.PW_CORE ??
  'C:/Users/User/AppData/Local/Temp/dp-shots/node_modules/playwright-core/index.mjs'
const { chromium } = await import(
  fs.existsSync(PW_CORE) ? pathToFileURL(PW_CORE).href : PW_CORE
)
const BASE = (
  process.argv[2] ??
  process.env.SMOKE_BASE ??
  'http://127.0.0.1:3100'
).replace(/\/$/, '')
const DB_PATH = path.resolve(
  process.argv[3] ?? process.env.SMOKE_DB ?? 'demo-mock/data/studio.db',
)
const FAKE = (process.env.FAKE_LLM ?? 'http://127.0.0.1:8299').replace(
  /\/$/,
  '',
)
const NO_COMFY = `http://127.0.0.1:${process.env.NO_COMFY_PORT ?? '8238'}`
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
async function until(fn, timeout, msg, every = 200) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = await fn()
      if (last) return last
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
if (/:8188\b/.test(NO_COMFY)) refuse('NO_COMFY_PORT is 8188 (real ComfyUI)')

// ── fake LLM ──
const fake = async (p, body) => {
  const r = await fetch(FAKE + p, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  return r.json()
}
if (!(await fake('/__state').catch(() => null)))
  refuse(`fake LLM not reachable at ${FAKE}`)

// ── DB (read-only, + the two ComfyUI settings) ──
if (!fs.existsSync(DB_PATH)) refuse(`DB not found: ${DB_PATH}`)
const db = new Database(DB_PATH, { readonly: true, fileMustExist: true })
const q = (sql, ...a) => db.prepare(sql).all(...a)
const q1 = (sql, ...a) => db.prepare(sql).get(...a)
const json = (s) => {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}
const sessionRow = (id) => q1(`select * from agent_sessions where id = ?`, id)

// LoRA files: a temp ComfyUI folder (header-only safetensors), no server
const COMFY_DIR = fs.mkdtempSync(path.join(os.tmpdir(), '87studio-agent-parts-'))
{
  const dir = path.join(COMFY_DIR, 'models', 'loras')
  fs.mkdirSync(dir, { recursive: true })
  const write = (name, meta) => {
    const header = Buffer.from(JSON.stringify({ __metadata__: meta }))
    const len = Buffer.alloc(8)
    len.writeBigUInt64LE(BigInt(header.length))
    fs.writeFileSync(path.join(dir, name), Buffer.concat([len, header]))
  }
  write('agentbibi.safetensors', { 'modelspec.trigger_phrase': 'bibi25d' })
  write('agentflat.safetensors', {})
  const wdb = new Database(DB_PATH, { fileMustExist: true })
  wdb.pragma('busy_timeout = 8000')
  const set = wdb.prepare(
    `insert into settings (key, value) values (?, ?)
     on conflict(key) do update set value = excluded.value`,
  )
  set.run('comfy_dir', COMFY_DIR)
  set.run('comfy_url', NO_COMFY)
  wdb.close()
}
const BIBI = 'agentbibi.safetensors'

const slotRow = q1(
  `select c.id cid, c.project_id pid, c.name cname, ps.id sid
     from characters c
     join project_scene_packs pk on pk.project_id = c.project_id
     join project_scenes ps on ps.project_scene_pack_id = pk.id
    order by c.project_id, c.slot_index, ps.sort_order, ps.id limit 1`,
)
if (!slotRow) refuse('no project with a character and a scene (seed first)')
const P = slotRow.pid
const SC = slotRow.sid
const CH = slotRow.cid
const WS = `/workspace/${P}?scene=${SC}`
const tag = Date.now().toString(36)
const slot = () => q1(`select * from characters where id = ?`, CH)
const override = () =>
  q1(
    `select * from character_scene_overrides where project_scene_id = ? and character_id = ?`,
    SC,
    CH,
  )

// ── browser ──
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
  const file = path.join(OUT, `agent-parts-${name}.png`)
  await page.screenshot({ path: file })
  console.log(`  shot ${file}`)
}
async function open(route) {
  if (page.url() === BASE + route) await page.goto('about:blank')
  await page.goto(BASE + route, { waitUntil: 'load' })
  await page
    .locator('[data-agent-sidebar-button]')
    .first()
    .waitFor({ state: 'attached' })
  await sleep(600)
  const welcome = page.getByRole('dialog').filter({ hasText: '87 Studio' })
  if (
    await welcome
      .waitFor({ timeout: 1200 })
      .then(() => true)
      .catch(() => false)
  ) {
    const skip = welcome.getByRole('button', { name: /건너뛰기|Skip/ }).first()
    if (await skip.count()) await skip.click()
    await sleep(400)
  }
}
const root = () => page.locator('[data-agent-root]').first()
const input = () => root().locator('[data-agent-input]')
const card = () => root().locator('[data-agent-approval]')
const activeId = () =>
  page.evaluate(() => {
    const n = Number(localStorage.getItem('87studio-agent-session'))
    return Number.isInteger(n) && n > 0 ? n : null
  })
async function ensureOpen() {
  if (
    await root()
      .isVisible()
      .catch(() => false)
  )
    return
  let shown = false
  for (let i = 0; i < 4 && !shown; i++) {
    await page.keyboard.press('Control+Shift+L')
    shown = await root()
      .waitFor({ timeout: 4000 })
      .then(() => true)
      .catch(() => false)
  }
  if (!shown) throw new Error('agent window did not open')
}
async function hideWindow() {
  if (
    await root()
      .isVisible()
      .catch(() => false)
  ) {
    await page.keyboard.press('Control+Shift+L')
    await sleep(300)
  }
}
async function send(text) {
  await input().click()
  await input().fill(text)
  await input().press('Enter')
}
async function newSession() {
  await send('/new')
  await sleep(300)
  await send('/mode confirm-risky')
  await sleep(400)
}
const statusOf = async () => {
  const id = await activeId()
  return id ? sessionRow(id)?.status : null
}
async function settle(msg) {
  await sleep(400)
  return until(
    async () => {
      const s = await statusOf()
      return s === 'idle' || s === 'needs-input' || s === 'error'
    },
    25000,
    msg,
  )
}
/** The last tool item of the active session (payload JSON). */
const lastTool = async () => {
  const id = await activeId()
  const row = q1(
    `select payload, status from agent_items where session_id = ? and kind = 'tool' order by seq desc limit 1`,
    id,
  )
  return row ? { status: row.status, payload: json(row.payload) ?? {} } : null
}
/**
 * One tool call through `[[s:call]]`. `expectCard`: the call must stop on an
 * approval card (then approved); otherwise it must run without one.
 */
async function call(
  tool,
  args,
  label,
  { expectCard = false, expectError = false } = {},
) {
  await fake('/__control', { vars: { tool, args } })
  await send(`[[s:call]] ${label}`)
  await settle(`${label}: turn`)
  const asked = (await card().count()) > 0
  check(asked === expectCard, `${label}: ${expectCard ? 'asks' : 'no card'}`)
  if (asked) await card().first().locator('[data-agent-approve]').click()
  await until(async () => (await statusOf()) === 'idle', 25000, `${label} idle`)
  const t = await lastTool()
  const want = expectError ? 'error' : 'done'
  check(t?.status === want, `${label}: tool ${want} (${t?.status})`)
  return t
}
async function toolRow(name) {
  const row = root().locator(`[data-agent-tool="${name}"]`).last()
  if (!(await row.isVisible().catch(() => false))) {
    const g = root().locator('[data-agent-row="group"]').last()
    if (await g.count()) await g.locator('[role="button"]').first().click()
    await row.waitFor({ timeout: 3000 }).catch(() => {})
  }
  return row
}
/** Clicks ↶ on the last row of `name` (its first change). */
async function undoRow(name) {
  const row = await toolRow(name)
  const det = row.locator('[data-agent-row-details]')
  if (!(await det.isVisible().catch(() => false)))
    await row.locator('[role="button"]').first().click()
  await det.waitFor({ timeout: 3000 }).catch(() => {})
  const btn = det.locator('[data-agent-undo]').first()
  const ok = await btn
    .waitFor({ timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  if (check(ok, `${name}: ↶ shown`)) await btn.click()
}
async function undoAll() {
  await send('/undo')
  const dlg = page.locator('[data-agent-undo-all]')
  await dlg.waitFor({ timeout: 4000 })
  await dlg.getByRole('button', { name: 'Undo all' }).click()
}

// ══════════════════════ 0. preflight + settings ══════════════════════
{
  const end = Date.now() + 60_000
  let ready = false
  while (!ready && Date.now() < end) {
    try {
      await open('/')
      ready = await page
        .locator('[data-testid="mock-badge"]')
        .waitFor({ timeout: 10_000 })
        .then(() => true)
        .catch(() => false)
    } catch {
      await sleep(1000)
    }
  }
  if (!ready)
    refuse('no MOCK badge after 60 s — start the server with NAI_MOCK=1')
}
{
  await open('/settings#settings-agent')
  const c = page.locator('[data-agent-settings]')
  await c.waitFor({ timeout: 10000 })
  await c.scrollIntoViewIfNeeded()
  const baseUrl = c.locator('[data-agent-setting="baseUrl"]')
  await baseUrl.fill(`${FAKE}/v1`)
  await baseUrl.blur()
  const model = c.locator('[data-agent-setting="model"]')
  await model.fill('fake-model')
  await model.blur()
  await sleep(800)
}

// ══════════════════════ 1. library: character, item, variables ══════════════
const LIB = `Agent Rina ${tag}`
const COAT = `Agent Coat ${tag}`
const libChar = () => q1(`select * from library_characters where name = ?`, LIB)
const coat = () => q1(`select * from outfit_items where name = ?`, COAT)
const coatFrags = () =>
  q(`select * from fragments where item_id = ? order by sort_order, id`, coat()?.id)
{
  await open('/characters?tab=outfits')
  await ensureOpen()
  await newSession()
  await call('create_library_character', { name: LIB }, '1a create character')
  await call(
    'add_fragments',
    { owner: { characterId: libChar()?.id }, fragments: [{ text: 'silver hair' }] },
    '1a character fragment',
  )
  await call('create_outfit_item', { name: COAT, areas: ['Top'] }, '1b create item')
  await call(
    'update_outfit_item',
    { id: coat()?.id, variables: [{ name: 'color', default: 'navy' }] },
    '1b item variable',
  )
  await call(
    'add_fragments',
    {
      owner: { itemId: coat()?.id },
      fragments: [{ text: '@{var:color} coat' }, { text: 'long coat' }],
    },
    '1b item fragments',
  )
  await call(
    'create_axis',
    { name: 'Buttons', owner: { itemId: coat()?.id }, values: ['Closed', 'Open'] },
    '1b local axis',
  )
  check(!!libChar() && coatFrags().length === 2, '1 DB: character + item + fragments')
  await call(
    'add_fragments',
    { owner: { itemId: coat()?.id }, fragments: [{ text: 'first piece' }], index: 0 },
    '1c insert fragment at 0',
  )
  check(coatFrags()[0]?.text === 'first piece', '1c DB: inserted first')

  await hideWindow()
  await open(`/characters?tab=outfits&id=${coat().id}`)
  await page.locator('[data-variable-row="color"]').waitFor({ timeout: 8000 })
  await ensureOpen()
  await call(
    'update_outfit_item',
    { id: coat().id, renameVariables: { color: 'tone' } },
    '1d rename variable',
  )
  check(
    coatFrags().some((f) => f.text === '@{var:tone} coat'),
    '1d DB: fragment token renamed',
  )
  check(
    !!(await until(
      () => page.locator('[data-variable-row="tone"]').count(),
      8000,
      'variable row renamed',
    )),
    '1d detail shows the renamed variable live',
  )
  await shot('variable')
  await undoRow('update_outfit_item')
  check(
    !!(await until(
      () => coatFrags().some((f) => f.text === '@{var:color} coat'),
      6000,
      'variable undo',
    )),
    '1d ↶ renames the token back',
  )
}

// ══════════════════════ 2. axes, areas, presets ══════════════════════
const MOOD = `Agent Mood ${tag}`
const AREA = `Agent Collar ${tag}`
const PRESET = `Agent Uniform ${tag}`
{
  await call('create_axis', { name: MOOD, values: ['Calm', 'Angry', 'Sad'] }, '2a axis')
  const axis = q1(`select * from library_axes where name = ?`, MOOD)
  const valuesOf = () =>
    q(
      `select name from library_axis_values where axis_id = ? order by sort_order, id`,
      axis?.id,
    ).map((v) => v.name)
  await call(
    'update_axis',
    { axis: MOOD, renameValues: { Angry: 'Mad' }, values: ['Mad', 'Calm', 'Sad'] },
    '2b reorder + rename values',
  )
  check(valuesOf().join() === 'Mad,Calm,Sad', '2b DB: new order, renamed')
  await call('delete_axis_value', { axis: MOOD, value: 'Sad' }, '2c delete value', {
    expectCard: true,
  })
  check(valuesOf().join() === 'Mad,Calm', '2c DB: value deleted')
  await call('create_area', { name: AREA, parent: 'Top' }, '2d sub-area')
  const area = q1(`select * from library_areas where name = ?`, AREA)
  const top = q1(`select * from library_areas where name = 'Top'`)
  check(area?.parent_id === top?.id, '2d DB: area under Top')
  await hideWindow()
  await open('/characters?tab=axes')
  check(
    !!(await until(
      () => page.getByText(MOOD).first().isVisible(),
      8000,
      'axis listed',
    )),
    '2 Axes tab lists the new axis',
  )
  await page.getByText('Body areas').first().click()
  check(
    !!(await until(
      () => page.getByText(AREA).first().isVisible(),
      8000,
      'area listed',
    )),
    '2 Axes tab lists the new sub-area',
  )
  await shot('axes')
  await ensureOpen()
  await call(
    'create_preset',
    {
      name: PRESET,
      items: [{ item: COAT, vars: { color: 'red' } }],
    },
    '2e preset with a variable value',
  )
  const preset = q1(`select * from outfit_presets where name = ?`, PRESET)
  check(
    JSON.stringify(json(preset?.item_ids)) ===
      JSON.stringify([{ id: coat().id, vars: { color: 'red' } }]),
    '2e DB: preset entry keeps the variable value',
  )
}

// ══════════════════════ 3. workspace slot + scene parts, LoRAs ══════════════
{
  await hideWindow()
  await open(WS)
  await page.getByRole('tab', { name: /^Chars/ }).first().click()
  await sleep(500)
  await ensureOpen()
  await newSession()
  await call(
    'update_character',
    {
      characterId: CH,
      libraryCharacter: LIB,
      outfit: [{ item: COAT, vars: { color: 'red' } }],
      axes: { Buttons: 'Open' },
      loras: [{ name: 'agentbibi', strength: 0.7 }],
    },
    '3a slot parts',
  )
  const c = slot()
  check(c.library_character_id === libChar().id, '3a DB: linked')
  check(
    JSON.stringify(json(c.outfit_item_ids)) ===
      JSON.stringify([{ id: coat().id, vars: { color: 'red' } }]),
    '3a DB: outfit with variable value',
  )
  check(
    json(c.loras)?.[0]?.name === BIBI &&
      json(c.loras)?.[0]?.triggers?.[0] === 'bibi25d',
    '3a DB: LoRA resolved with its default keyword',
  )
  check(
    !!(await until(
      async () =>
        (await page
          .locator('[data-outfit-var="color"]')
          .first()
          .inputValue()
          .catch(() => '')) === 'red',
      8000,
      'outfit var shown',
    )),
    '3a Chars tab shows the outfit variable live',
  )
  await shot('chars')
  // re-sending the outfit by name keeps the variable value
  await call(
    'update_character',
    { characterId: CH, outfit: [COAT] },
    '3b outfit without vars',
  )
  check(
    json(slot().outfit_item_ids)?.[0]?.vars?.color === 'red',
    '3b DB: variable value kept',
  )

  // the screen names the selected character
  await call('get_current_screen', {}, '3c get_current_screen')
  const scr = String((await lastTool())?.payload?.result ?? '')
  check(
    new RegExp(`"characterId":\\s*${CH}\\b`).test(scr),
    '3c screen has the selected character id',
  )
  check(/"names"/.test(scr), '3c screen has the names map')

  await call(
    'set_character_scene_parts',
    {
      sceneIds: [SC],
      characterId: CH,
      outfit: [{ item: COAT, vars: { color: 'black' } }],
      axes: { View: 'Back' },
    },
    '3d scene parts',
  )
  check(
    json(override()?.outfit_item_ids)?.[0]?.vars?.color === 'black',
    '3d DB: scene outfit with its own value',
  )
  await call(
    'set_scene_loras',
    { sceneIds: [SC], add: [{ name: 'agentflat', strength: 0.5 }] },
    '3e scene LoRA',
  )
  check(
    json(q1(`select loras from project_scenes where id = ?`, SC)?.loras)?.some(
      (l) => l.name === 'agentflat.safetensors' && l.strength === 0.5,
    ),
    '3e DB: scene LoRA added',
  )
  await call(
    'update_project_parameters',
    { projectId: P, set: { loras: [] } },
    '3f loras via parameters is refused',
    { expectError: true },
  )
  const refused = await lastTool()
  check(
    /set_project_loras|Unknown parameter/.test(String(refused?.payload?.result)),
    '3f update_project_parameters points at set_project_loras',
  )

  // delete the item (card) → the slot loses it; ↶ recreates and relinks
  const oldCoat = coat().id
  await call('delete_outfit_item', { id: oldCoat }, '3g delete item', {
    expectCard: true,
  })
  check(!coat(), '3g DB: item deleted')
  check(
    json(slot().outfit_item_ids)?.[0]?.id === oldCoat,
    '3g DB: slot keeps the (now broken) entry',
  )
  await undoRow('delete_outfit_item')
  check(
    !!(await until(() => !!coat(), 6000, 'item recreated')),
    '3g ↶ recreates the item',
  )
  check(
    !!(await until(
      () => json(slot().outfit_item_ids)?.[0]?.id === coat()?.id,
      6000,
      'slot relinked',
    )),
    '3g ↶ puts it back into the slot outfit (new id, variable kept)',
  )
  check(
    json(slot().outfit_item_ids)?.[0]?.vars?.color === 'red',
    '3g variable value kept after recreate',
  )
  check(coatFrags().length === 3, '3g fragments recreated')

  // detach in a fresh session, then /undo → Undo all
  await newSession()
  await call('detach_character', { characterId: CH }, '3h detach')
  const copy = q1(
    `select * from library_characters where id = ?`,
    slot().library_character_id,
  )
  check(copy?.project_id === P, '3h DB: slot uses a project-only copy')
  check(
    !!(await until(
      () => page.getByText('Project only').first().isVisible(),
      8000,
      'project-only badge',
    )),
    '3h Chars tab shows the project-only copy live',
  )
  await undoAll()
  check(
    !!(await until(
      () => slot().library_character_id === libChar().id,
      8000,
      'detach undone',
    )),
    '3h Undo all relinks the global character',
  )
  check(
    !q1(`select id from library_characters where id = ?`, copy?.id),
    '3h Undo all removes the copy',
  )
}

// ══════════════════════ 4. LoRA info (/loras) ══════════════════════
{
  await hideWindow()
  await open(`/loras?lora=${encodeURIComponent(BIBI)}`)
  await page.locator('[data-lora-detail]').waitFor({ timeout: 10000 })
  const keywords = page.locator('[data-lora-detail] [data-lora-keyword]')
  await until(async () => (await keywords.count()) >= 1, 8000, 'keywords shown')
  const n0 = await keywords.count()
  await ensureOpen()
  await newSession()
  await call(
    'update_lora',
    { name: 'agentbibi', add: ['twin tails'], defaultStrength: 0.8 },
    '4a update_lora',
  )
  const row = () => q1(`select * from loras where name = ?`, BIBI)
  check(row()?.default_strength === 0.8, '4a DB: default strength')
  check(
    !!(await until(async () => (await keywords.count()) === n0 + 1, 8000, 'kw')),
    '4a /loras shows the new keyword live',
  )
  await shot('lora')
  await undoRow('update_lora')
  check(
    !!(await until(() => row()?.default_strength === 1, 6000, 'lora undo')),
    '4a ↶ restores the LoRA info',
  )
}

// ══════════════════════ 5. Quick Generate characters ══════════════════════
{
  await hideWindow()
  await open('/generate')
  await ensureOpen()
  await newSession()
  const quick = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem('87studio-quick-generate') ?? '{}'),
    )
  const chars0 = (await quick()).characters?.length ?? 0
  const NAME = `Quick ${tag}`
  await call(
    'quick_add_character',
    {
      name: NAME,
      position: { mode: 'fixed', x: 0.3, y: 0.5 },
      outfit: [{ item: COAT, vars: { color: 'white' } }],
      loras: ['agentflat'],
    },
    '5a add with parts',
  )
  const added = (await quick()).characters?.at(-1)
  check(
    added?.name === NAME &&
      added?.outfit?.[0]?.vars?.color === 'white' &&
      added?.position?.mode === 'fixed' &&
      added?.loras?.[0]?.name === 'agentflat.safetensors',
    '5a local state: outfit var, position, LoRA',
  )
  await call(
    'quick_update_character',
    { name: NAME, outfit: [COAT] },
    '5b outfit edit',
  )
  check(
    (await quick()).characters?.at(-1)?.outfit?.[0]?.vars?.color === 'white',
    '5b outfit edit keeps the variable value',
  )
  await call('quick_duplicate_character', { name: NAME }, '5c duplicate')
  check(
    (await quick()).characters?.length === chars0 + 2 &&
      (await quick()).characters?.at(-1)?.name === `${NAME} copy`,
    '5c copy added at the end',
  )
  await undoRow('quick_duplicate_character')
  check(
    !!(await until(
      async () => (await quick()).characters?.length === chars0 + 1,
      8000,
      'dup undo',
    )),
    '5c ↶ removes the copy',
  )
  await shot('quick')
}

console.log(
  `\n${failures ? 'FAILED' : 'OK'}: ${failures} failure(s), ${consoleErrors} console error(s)`,
)
await browser.close()
db.close()
fs.rmSync(COMFY_DIR, { recursive: true, force: true })
process.exit(failures || consoleErrors ? 1 : 0)
