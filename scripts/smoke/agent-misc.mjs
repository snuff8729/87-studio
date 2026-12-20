// Studio Agent "misc tools" smoke against a NAI_MOCK server + the fake LLM,
// with REAL writes. Every tool call comes from the generic fake-llm scenario
// `[[s:call]]` (tool + args set with `POST /__control {vars}`).
//
// Exercises: update_project description (+ ↶), create_pack / update_pack
// (rename + move) live in the scene rail (+ ↶ restores the rail),
// update_bundle kind switch + tags live on /bundles (+ ↶), duplicate_style on
// /styles, references in the workspace Refs tab (add from gallery = cost
// card, update / disable live, reorder, delete = irreversible card),
// bookmarks on /tags (create + tags, add images, delete card + ↶ brings the
// row back), record_match (+ ↶ takes the wins / losses back) and Quick
// Generate count via the client channel (+ ↶). The DB is cross-checked
// read-only.
//
// REFUSES to run unless the server shows the MOCK badge (NAI_MOCK=1) and the
// fake LLM answers on FAKE_LLM.
//
// Usage (throwaway data, from the repo root):
//   node scripts/demo/seed.mjs --out demo-mock
//   NAI_MOCK=1 STUDIO_DATA_DIR=<repo>/demo-mock/data \
//     node node_modules/vite/bin/vite.js dev --port 3100 --strictPort
//   node scripts/smoke/fake-llm.mjs --port 8299      # log: OS temp folder
//   PW_CORE=<playwright-core> node scripts/smoke/agent-misc.mjs \
//     http://127.0.0.1:3100 demo-mock/data/studio.db
//
// Args / env: as in agent.mjs (SMOKE_BASE, SMOKE_DB, FAKE_LLM, PW_CORE,
// CHROME, SMOKE_OUT). Re-runnable on the same data (new names each run).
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

// ── DB (read-only) ──
if (!fs.existsSync(DB_PATH)) refuse(`DB not found: ${DB_PATH}`)
const db = new Database(DB_PATH, { readonly: true, fileMustExist: true })
const q = (sql, ...a) => db.prepare(sql).all(...a)
const q1 = (sql, ...a) => db.prepare(sql).get(...a)
const sessionRow = (id) => q1(`select * from agent_sessions where id = ?`, id)

const pair = q1(
  `select gi.project_scene_id sid, pk.project_id pid
     from generated_images gi
     join project_scenes ps on ps.id = gi.project_scene_id
     join project_scene_packs pk on pk.id = ps.project_scene_pack_id
    group by gi.project_scene_id having count(*) >= 2
    order by pk.project_id, gi.project_scene_id limit 1`,
)
if (!pair) refuse('no scene with 2+ images (seed first)')
const P = pair.pid
const SC = pair.sid
const [IMG1, IMG2] = q(
  `select id from generated_images where project_scene_id = ? order by id limit 2`,
  SC,
).map((r) => r.id)
const bundle = q1(
  `select id, name from prompt_bundles where kind = 'text' order by id limit 1`,
)
if (!bundle) refuse('no text bundle (seed first)')
const tag = Date.now().toString(36)
const WS = `/workspace/${P}?scene=${SC}`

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
  const file = path.join(OUT, `agent-misc-${name}.png`)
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
async function send(text) {
  await input().click()
  await input().fill(text)
  await input().press('Enter')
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
/**
 * One tool call through `[[s:call]]`. `expectCard`: the call must stop on an
 * approval card (then approved); otherwise it must run without one.
 */
async function call(tool, args, label, { expectCard = false, check: c } = {}) {
  await fake('/__control', { vars: { tool, args } })
  await send(`[[s:call]] ${label}`)
  await settle(`${label}: turn`)
  const asked = (await card().count()) > 0
  check(asked === expectCard, `${label}: ${expectCard ? 'asks' : 'no card'}`)
  if (asked) {
    if (c) await c(card().first())
    await card().first().locator('[data-agent-approve]').click()
  }
  await until(async () => (await statusOf()) === 'idle', 25000, `${label} idle`)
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

// ══════════════════════ 1. project + packs (workspace) ══════════════════════
await open(WS)
await ensureOpen()
await send('/new')
await sleep(300)
await send('/mode confirm-risky')
await sleep(400)
const proj = () => q1(`select * from projects where id = ?`, P)
const packsOf = () =>
  q(
    `select id, name from project_scene_packs where project_id = ? order by sort_order, id`,
    P,
  )
const railPacks = () =>
  page
    .locator('[data-pack-header]')
    .evaluateAll((els) => [
      ...new Set(els.map((e) => Number(e.getAttribute('data-pack-header')))),
    ])
/** Scrolls the (virtualized) scene rail to the end / top. */
const railScroll = (end) =>
  page.evaluate((toEnd) => {
    let el = document.querySelector('[data-scene-id]')
    while (
      el &&
      !(
        el.scrollHeight > el.clientHeight + 4 &&
        /auto|scroll/.test(getComputedStyle(el).overflowY)
      )
    )
      el = el.parentElement
    if (el) el.scrollTop = toEnd ? el.scrollHeight : 0
  }, end)
{
  const before = proj().description
  await call(
    'update_project',
    { projectId: P, description: `agent desc ${tag}` },
    '1a update_project description',
  )
  check(
    proj().description === `agent desc ${tag}`,
    '1a DB: description updated',
  )
  await undoRow('update_project')
  check(
    !!(await until(() => proj().description === before, 6000, 'desc undo')),
    '1a ↶ restores the description',
  )

  const packName = `Agent pack ${tag}`
  await call('create_pack', { projectId: P, name: packName }, '1b create_pack')
  const created = packsOf().find((p) => p.name === packName)
  check(!!created, '1b DB: pack created at the end')
  check(
    !!(await until(
      async () => {
        await railScroll(true)
        return (await railPacks()).includes(created?.id)
      },
      8000,
      'rail shows the new pack',
    )),
    '1b rail shows the new (empty) pack live (at the end)',
  )
  await railScroll(false)
  await sleep(300)
  const renamed = `Agent first ${tag}`
  await call(
    'update_pack',
    { packId: created.id, newName: renamed, position: 0 },
    '1c update_pack rename + move',
  )
  check(
    packsOf()[0]?.id === created.id && packsOf()[0]?.name === renamed,
    '1c DB: renamed and first',
  )
  check(
    !!(await until(
      async () => (await railPacks())[0] === created.id,
      8000,
      'rail order',
    )),
    '1c rail shows it first',
  )
  await shot('packs')
  await undoRow('update_pack')
  check(
    !!(await until(
      async () =>
        packsOf().at(-1)?.name === packName &&
        (await railPacks())[0] !== created.id,
      8000,
      'pack undo',
    )),
    '1c ↶ restores name + position (DB and rail)',
  )
  // delete the empty pack: delete grade → card in confirm-risky
  await call('delete_pack', { packId: created.id }, '1d delete_pack', {
    expectCard: true,
  })
  check(
    !packsOf().some((p) => p.id === created.id),
    '1d DB: empty pack deleted',
  )
}

// ══════════════════════ 2. references (workspace Refs tab) ══════════════════
{
  await page.keyboard.press('Control+Shift+L') // hide the window for the tab
  await sleep(300)
  await page.getByRole('tab', { name: /^Refs/ }).first().click()
  await sleep(300)
  // show the Precise list (project parameter, a real write)
  await page
    .getByRole('button', { name: 'Precise Reference', exact: true })
    .click()
  await sleep(800)
  await ensureOpen()
  const refs = () =>
    q(
      `select * from reference_images where project_id = ? and type = 'precise' order by sort_order, id`,
      P,
    )
  const n0 = refs().length
  await call(
    'add_reference',
    { projectId: P, type: 'precise', imageId: IMG1 },
    '2a add_reference (cost)',
    { expectCard: true },
  )
  await call(
    'add_reference',
    { projectId: P, type: 'precise', imageId: IMG2 },
    '2b add_reference #2',
    { expectCard: true },
  )
  const added = refs().slice(n0)
  check(added.length === 2, '2 DB: two references added')
  const [r1, r2] = added
  const uiRef = (id) => page.locator(`[data-reference-id="${id}"]`)
  check(
    !!(await until(async () => (await uiRef(r2?.id).count()) > 0, 8000, 'ui')),
    '2 Refs tab shows the new references live',
  )
  await call(
    'update_reference',
    { referenceId: r1.id, strength: 0.25, enabled: false },
    '2c update_reference',
  )
  check(
    q1(`select * from reference_images where id = ?`, r1.id).enabled === 0,
    '2c DB: disabled + strength',
  )
  check(
    !!(await until(
      async () =>
        (await uiRef(r1.id).getAttribute('data-reference-enabled')) === 'off',
      6000,
      'ui disabled',
    )),
    '2c Refs tab shows it off live',
  )
  await undoRow('update_reference')
  check(
    !!(await until(
      async () =>
        q1(`select enabled from reference_images where id = ?`, r1.id)
          .enabled === 1 &&
        (await uiRef(r1.id).getAttribute('data-reference-enabled')) === 'on',
      6000,
      'ref undo',
    )),
    '2c ↶ turns it back on (DB and UI)',
  )
  const order = refs().map((r) => r.id)
  const wanted = [...order.slice(0, n0), r2.id, r1.id]
  await call(
    'reorder_references',
    { referenceIds: wanted },
    '2d reorder_references',
  )
  check(
    JSON.stringify(refs().map((r) => r.id)) === JSON.stringify(wanted),
    '2d DB: new order',
  )
  await call(
    'delete_reference',
    { referenceId: r2.id },
    '2e delete_reference',
    {
      expectCard: true,
      check: async (c) =>
        check(
          (await c.locator('[data-agent-irreversible]').count()) > 0,
          '2e card says it cannot be undone',
        ),
    },
  )
  check(
    !q1(`select id from reference_images where id = ?`, r2.id),
    '2e DB: reference deleted',
  )
  check(
    !!(await until(async () => (await uiRef(r2.id).count()) === 0, 6000, 'ui')),
    '2e Refs tab drops it live',
  )
  await shot('refs')
  // clean up the other one (cost-free delete, card again)
  await call('delete_reference', { referenceId: r1.id }, '2f delete #1', {
    expectCard: true,
  })
}

// ══════════════════════ 3. tournament ══════════════════════
{
  const img = (id) =>
    q1(
      `select tournament_wins w, tournament_losses l from generated_images where id = ?`,
      id,
    )
  const a0 = img(IMG1)
  const b0 = img(IMG2)
  await call(
    'record_match',
    { sceneId: SC, leftImageId: IMG1, rightImageId: IMG2, result: 'left' },
    '3 record_match',
  )
  check(
    img(IMG1).w === a0.w + 1 && img(IMG2).l === b0.l + 1,
    '3 DB: wins / losses counted',
  )
  await undoRow('record_match')
  check(
    !!(await until(
      () => img(IMG1).w === a0.w && img(IMG2).l === b0.l,
      6000,
      'match undo',
    )),
    '3 ↶ takes the wins / losses back',
  )
}

// ══════════════════════ 4. bundle kind + tags (/bundles) ══════════════════
{
  await open(`/bundles?bundle=${encodeURIComponent(bundle.name)}`)
  await ensureOpen()
  const row = () => q1(`select * from prompt_bundles where id = ?`, bundle.id)
  const tagsOf = () =>
    q(
      `select t.name from bundle_tag_assignments a join bundle_tags t on t.id = a.tag_id where a.bundle_id = ? order by t.name`,
      bundle.id,
    ).map((r) => r.name)
  const tags0 = tagsOf()
  const seg = page.locator('[data-bundle-kind] [data-segment="wildcard"]')
  await call(
    'update_bundle',
    { id: bundle.id, kind: 'wildcard', tags: [`agent-${tag}`] },
    '4 update_bundle kind + tags',
  )
  check(row().kind === 'wildcard', '4 DB: kind wildcard')
  check(
    JSON.stringify(tagsOf()) === JSON.stringify([`agent-${tag}`]),
    '4 DB: tags replaced',
  )
  check(
    !!(await until(
      async () => (await seg.getAttribute('aria-checked')) === 'true',
      6000,
      'kind ui',
    )),
    '4 open editor shows Wildcard live',
  )
  await shot('bundle')
  await undoRow('update_bundle')
  check(
    !!(await until(
      async () =>
        row().kind === 'text' &&
        JSON.stringify(tagsOf()) === JSON.stringify(tags0) &&
        (await seg.getAttribute('aria-checked')) === 'false',
      6000,
      'bundle undo',
    )),
    '4 ↶ restores kind + tags (DB and editor)',
  )
}

// ══════════════════════ 5. style duplicate (/styles) ══════════════════════
{
  let style = q1(`select id, name from styles order by id limit 1`)
  await open('/styles')
  await ensureOpen()
  if (!style) {
    await call(
      'create_style',
      { name: `Agent style ${tag}`, engine: 'nai', prompt: 'watercolor' },
      '5 create_style (seed had none)',
    )
    style = q1(
      `select id, name from styles where name = ?`,
      `Agent style ${tag}`,
    )
  }
  const before = q(`select id from styles`).map((r) => r.id)
  await call('duplicate_style', { id: style.id }, '5 duplicate_style')
  const copy = q1(
    `select * from styles where id not in (${before.join(',') || 0}) order by id desc limit 1`,
  )
  check(
    !!copy && copy.name.startsWith(`${style.name} (Copy`),
    `5 DB: copy "${copy?.name}"`,
  )
  check(
    !!(await until(
      async () =>
        (await page.locator(`[data-style-item="${copy?.id}"]`).count()) > 0,
      8000,
      'style list',
    )),
    '5 /styles list shows the copy live',
  )
}

// ══════════════════════ 6. bookmarks (/tags) ══════════════════════
{
  await open('/tags')
  await ensureOpen()
  const name = `agent_tag_${tag}`
  const bm = () => q1(`select * from tag_bookmarks where name = ?`, name)
  const uiRow = () => page.locator(`[data-bookmark-row="${name}"]`)
  await call(
    'create_bookmark',
    { name, memo: 'from the agent', tags: ['agent'] },
    '6a create_bookmark',
  )
  check(bm()?.memo === 'from the agent', '6a DB: bookmark created')
  check(
    !!(await until(async () => (await uiRow().count()) > 0, 8000, 'bm ui')),
    '6a /tags list shows it live',
  )
  await call(
    'add_bookmark_images',
    { name, imageIds: [IMG1, IMG2] },
    '6b add_bookmark_images',
  )
  const imgCount = () =>
    q1(
      `select count(*) c from tag_bookmark_images where bookmark_id = ?`,
      bm()?.id ?? 0,
    ).c
  check(imgCount() === 2, '6b DB: two images')
  await call('delete_bookmark', { name }, '6c delete_bookmark', {
    expectCard: true,
  })
  check(!bm(), '6c DB: deleted')
  check(
    !!(await until(async () => (await uiRow().count()) === 0, 6000, 'gone')),
    '6c /tags list drops it',
  )
  await undoRow('delete_bookmark')
  check(
    !!(await until(
      async () => !!bm() && imgCount() === 2 && (await uiRow().count()) > 0,
      8000,
      'bookmark undo',
    )),
    '6c ↶ brings it back with its images (DB and list)',
  )
  await shot('bookmarks')
}

// ══════════════════════ 7. Quick Generate count ══════════════════════
{
  await open('/generate')
  await ensureOpen()
  const box = page.locator('[data-quick-count]')
  const c0 = Number(await box.getAttribute('data-quick-count'))
  const next = c0 === 7 ? 8 : 7
  await call('quick_update', { count: next }, '7 quick_update count')
  check(
    !!(await until(
      async () => Number(await box.getAttribute('data-quick-count')) === next,
      6000,
      'count ui',
    )),
    `7 stepper shows ${next} live`,
  )
  await undoRow('quick_update')
  check(
    !!(await until(
      async () => Number(await box.getAttribute('data-quick-count')) === c0,
      6000,
      'count undo',
    )),
    `7 ↶ restores ${c0}`,
  )
}

// every call recorded its changes
{
  const sid = await activeId()
  const types = new Set(
    q(`select target_type t from agent_changes where session_id = ?`, sid).map(
      (r) => r.t,
    ),
  )
  for (const t of [
    'project',
    'pack',
    'reference',
    'match',
    'bundle',
    'style',
    'bookmark',
    'bookmark-image',
    'quick',
  ])
    check(types.has(t), `DB: agent_changes has a "${t}" change`)
}

await browser.close()
db.close()
check(consoleErrors === 0, `no console errors (${consoleErrors})`)
console.log(failures ? `\n${failures} FAILED` : '\nALL PASS')
process.exit(failures ? 1 : 0)
