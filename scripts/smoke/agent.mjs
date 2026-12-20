// Studio Agent smoke against a NAI_MOCK server + the fake LLM, with REAL
// writes (agent settings, sessions, items). Never talks to a real model.
//
// Exercises: settings card (base URL / model / connection test), the global
// floating window (shortcut on several routes, drag + resize persisted across
// reload), streaming text + session title + unseen dot, Thinking row, tool
// rows grouped + expanded + ↗ navigation, screen context in the request,
// malformed tool args, view_images (image_url in the next request, overlay on
// thumbnail click), forbidden settings query, Stop, queued message auto-send,
// slash commands (/rename /new /clear /compact), auto-compaction, error notice
// + Retry, archive / restore / delete, 📎 gallery picker, and the 390 mobile
// sheet with the details sheet. Every menu/popover opened inside the window
// (📎, title ⋯, session row ⋯ / right-click, context ring, and 📎 with the
// window re-portaled into a dialog) is hit-tested to be painted ON TOP of it.
// Toolbar (13): model picked from the list / typed (request model, divider),
// effort → reasoning_effort, rejected effort retried without it + one
// warning (fake-llm rejectEffort), back to the settings model, the mode picker
// (default confirm-risky; menu painted on top), and the toolbar row at 390.
// The DB is cross-checked read-only.
//
// REFUSES to run unless the server shows the MOCK badge (NAI_MOCK=1) and the
// fake LLM answers on FAKE_LLM (it never sends anything to a real model).
//
// Usage (throwaway data, from the repo root):
//   node scripts/demo/seed.mjs --out demo-mock
//   NAI_MOCK=1 STUDIO_DATA_DIR=<repo>/demo-mock/data \
//     node node_modules/vite/bin/vite.js dev --port 3100 --strictPort
//   node scripts/smoke/fake-llm.mjs --port 8299      # log: OS temp folder
//   PW_CORE=<playwright-core> node scripts/smoke/agent.mjs \
//     http://127.0.0.1:3100 demo-mock/data/studio.db
//
// Args / env:
//   argv[2] / SMOKE_BASE  server URL (default http://127.0.0.1:3100)
//   argv[3] / SMOKE_DB    studio.db of that server (default demo-mock/data/studio.db)
//   FAKE_LLM              fake LLM base (default http://127.0.0.1:8299)
//   PW_CORE, CHROME, SMOKE_OUT  as in workspace.mjs
//   SMOKE_ONLY=mobile     only the 390 pass (needs the settings from a full run)
//   SMOKE_ONLY=write      settings + the phase-2 pass (modes, approvals, plan,
//                         write tools, undo, client channel, editor protection,
//                         continuous typing on /styles · /bundles · workspace
//                         never shows the "agent changed" bar)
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
const ONLY = process.env.SMOKE_ONLY ?? ''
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
const fakeState = await fake('/__state').catch(() => null)
if (!fakeState) refuse(`fake LLM not reachable at ${FAKE}`)
const requestsNow = async () => (await fake('/__state')).requests
const bodiesSince = async (n) => (await fake(`/__requests?since=${n}`)).bodies
const textOf = (m) =>
  typeof m?.content === 'string'
    ? m.content
    : Array.isArray(m?.content)
      ? m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ')
      : ''

// ── DB (read-only) ──
if (!fs.existsSync(DB_PATH)) refuse(`DB not found: ${DB_PATH}`)
const db = new Database(DB_PATH, { readonly: true, fileMustExist: true })
const q = (sql, ...a) => db.prepare(sql).all(...a)
const q1 = (sql, ...a) => db.prepare(sql).get(...a)
const sessionRow = (id) => q1(`select * from agent_sessions where id = ?`, id)
const itemsOf = (id) =>
  q(`select * from agent_items where session_id = ? order by seq`, id).map(
    (r) => ({ ...r, payload: JSON.parse(r.payload) }),
  )
const scene = q1(
  `select pk.project_id pid, ps.id sid from project_scenes ps
     join project_scene_packs pk on pk.id = ps.project_scene_pack_id
   order by pk.project_id, ps.id limit 1`,
)
if (!scene) refuse('no project scene in the DB (seed first)')

// ── browser ──
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME ??
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
})
async function newPage(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height } })
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('87studio-locale', 'en')
    } catch {}
  })
  const pg = await ctx.newPage()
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
  return pg
}
let page = await newPage(1440, 900)
const shot = async (name, pg = page) => {
  const file = path.join(OUT, `agent-${name}.png`)
  await pg.screenshot({ path: file })
  console.log(`  shot ${file}`)
}
async function open(route, pg = page) {
  if (pg.url() === BASE + route) await pg.goto('about:blank')
  // the agent stream (SSE) keeps a request open: no networkidle
  await pg.goto(BASE + route, { waitUntil: 'load' })
  await pg
    .locator('[data-agent-sidebar-button]')
    .first()
    .waitFor({ state: 'attached' })
  await sleep(600)
  const welcome = pg.getByRole('dialog').filter({ hasText: '87 Studio' })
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
const toastText = (pg = page) =>
  pg
    .locator('[data-sonner-toast]')
    .allInnerTexts()
    .then((a) => a.join(' | '))

const root = (pg = page) => pg.locator('[data-agent-root]').first()
const win = (pg = page) => pg.locator('[data-agent-window]')
const input = (pg = page) => root(pg).locator('[data-agent-input]')
const activeId = (pg = page) =>
  pg.evaluate(() => {
    const n = Number(localStorage.getItem('87studio-agent-session'))
    return Number.isInteger(n) && n > 0 ? n : null
  })
const shortcut = (pg = page) => pg.keyboard.press('Control+Shift+L')
async function ensureOpen(pg = page) {
  if (
    await root(pg)
      .isVisible()
      .catch(() => false)
  )
    return
  // a cold dev server may still be hydrating the route: retry the shortcut
  let shown = false
  for (let i = 0; i < 4 && !shown; i++) {
    await shortcut(pg)
    shown = await root(pg)
      .waitFor({ timeout: 4000 })
      .then(() => true)
      .catch(() => false)
  }
  if (!shown) {
    await pg.screenshot({
      path: path.join(OUT, 'agent-ensure-open-failed.png'),
    })
    throw new Error('agent window did not open')
  }
}
/**
 * Menus/popovers opened from inside the agent window must PAINT above it, not
 * just receive clicks (a modal menu sets pointer-events:none on everything
 * else, so a menu hidden behind the window still "works" for a blind click).
 * Forces pointer-events back on, then hit-tests the centre of `sel`: the top
 * element there must be inside it, and that point must lie over the window.
 */
async function paintedOnTop(sel, label, pg = page) {
  const loc = pg.locator(sel).first()
  const visible = await loc
    .waitFor({ state: 'visible', timeout: 3000 })
    .then(() => true)
    .catch(() => false)
  if (!check(visible, `${label} is open`)) return false
  await sleep(250) // open animation (zoom-in) settles
  const r = await loc.evaluate((el) => {
    const st = document.createElement('style')
    st.textContent = '*{pointer-events:auto!important}'
    document.head.appendChild(st)
    try {
      const b = el.getBoundingClientRect()
      const x = b.x + b.width / 2
      const y = b.y + b.height / 2
      const w = document
        .querySelector('[data-agent-window]')
        ?.getBoundingClientRect()
      const overWindow =
        !!w && x >= w.left && x <= w.right && y >= w.top && y <= w.bottom
      const hit = document.elementFromPoint(x, y)
      const desc = hit
        ? `${hit.tagName.toLowerCase()}${hit.closest('[data-agent-window]') ? ' in window' : ''}`
        : 'nothing'
      return { ok: !!hit && el.contains(hit), overWindow, desc }
    } finally {
      st.remove()
    }
  })
  check(r.overWindow, `${label} overlaps the agent window (test is meaningful)`)
  return check(r.ok, `${label} painted above the agent window (top: ${r.desc})`)
}
async function send(text, pg = page) {
  await input(pg).click()
  await input(pg).fill(text)
  await input(pg).press('Enter')
}
/** Waits until the active session exists and is idle in the DB. */
async function waitIdle(msg, pg = page, timeout = 20000) {
  return until(
    async () => {
      const id = await activeId(pg)
      if (!id) return null
      const s = sessionRow(id)
      return s && s.status !== 'running' ? s : null
    },
    timeout,
    msg,
  )
}
/** Sends and waits for the turn to finish; returns {id, before} */
async function turn(text, msg, pg = page) {
  const before = await requestsNow()
  await send(text, pg)
  await sleep(300)
  const s = await waitIdle(msg, pg)
  return { id: s?.id ?? null, before }
}

// ══════════════════════ 0. preflight + settings ══════════════════════
// A cold dev server compiles on first request: wait (≤ 60 s) until the app
// is hydrated and the MOCK badge is shown before refusing.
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

if (ONLY !== 'mobile') {
  await open('/settings#settings-agent')
  const card = page.locator('[data-agent-settings]')
  await card.waitFor({ timeout: 10000 })
  await card.scrollIntoViewIfNeeded()
  const baseUrl = card.locator('[data-agent-setting="baseUrl"]')
  await baseUrl.fill(`${FAKE}/v1`)
  await baseUrl.blur()
  const model = card.locator('[data-agent-setting="model"]')
  await model.fill('fake-model')
  await model.blur()
  await sleep(500)
  await card.locator('[data-agent-test]').click()
  const res = await until(
    () =>
      card
        .locator('[data-agent-test-result]')
        .getAttribute('data-agent-test-result'),
    10000,
    'connection test result',
  )
  check(res === 'tools', `0 connection test reports tool support (${res})`)
  await shot('settings')
  await open('/settings#settings-agent')
  check(
    (await page.locator('[data-agent-setting="baseUrl"]').inputValue()) ===
      `${FAKE}/v1`,
    '0 base URL persisted after reload',
  )
}
if (ONLY === '') {
  // ══════════════════════ 1. shortcut + window geometry ══════════════════════
  for (const route of [
    '/',
    `/workspace/${scene.pid}?scene=${scene.sid}`,
    '/gallery',
    '/generate',
  ]) {
    await open(route)
    await shortcut()
    const shown = await win()
      .waitFor({ timeout: 4000 })
      .then(() => true)
      .catch(() => false)
    check(shown, `1 shortcut opens the window on ${route}`)
    await shortcut()
    await sleep(300)
    check(!(await win().isVisible()), `1 shortcut closes it again on ${route}`)
  }
  await open('/')
  await shortcut()
  await win().waitFor()
  await sleep(500) // open animation
  const b0 = await win().boundingBox()
  const tb = await page.locator('[data-agent-titlebar]').boundingBox()
  await page.mouse.move(tb.x + 120, tb.y + tb.height / 2)
  await page.mouse.down()
  await page.mouse.move(tb.x + 20, tb.y - 60 + tb.height / 2, { steps: 8 })
  await page.mouse.up()
  const rs = await page.locator('[data-agent-resize]').boundingBox()
  await page.mouse.move(rs.x + rs.width / 2, rs.y + rs.height / 2)
  await page.mouse.down()
  await page.mouse.move(rs.x + rs.width / 2 + 60, rs.y + rs.height / 2 + 40, {
    steps: 8,
  })
  await page.mouse.up()
  const b1 = await win().boundingBox()
  check(
    Math.abs(b1.x - (b0.x - 100)) < 4 && Math.abs(b1.y - (b0.y - 60)) < 4,
    `1 drag moves the window (${Math.round(b0.x)},${Math.round(b0.y)} → ${Math.round(b1.x)},${Math.round(b1.y)})`,
  )
  check(
    Math.abs(b1.width - (b0.width + 60)) < 4 &&
      Math.abs(b1.height - (b0.height + 40)) < 4,
    `1 resize grows the window (${Math.round(b0.width)}×${Math.round(b0.height)} → ${Math.round(b1.width)}×${Math.round(b1.height)})`,
  )
  await open('/')
  await win().waitFor({ timeout: 5000 })
  const b2 = await win().boundingBox()
  check(
    Math.abs(b2.x - b1.x) < 2 &&
      Math.abs(b2.y - b1.y) < 2 &&
      Math.abs(b2.width - b1.width) < 2,
    '1 window stays open with the same rect after reload',
  )
  await shot('window')

  // ══════════════════════ 2. text + title + unseen dot ══════════════════════
  check(
    await root().locator('[data-agent-empty]').isVisible(),
    '2 new conversation shows the empty state',
  )
  await fake('/__control', { delayMs: 1500 })
  await send('[[s:text]] hello there')
  await until(activeId, 5000, 'session created on first send')
  await page.locator('[data-agent-close]').first().click()
  await sleep(300)
  check(!(await win().isVisible()), '2 window closed while the reply streams')
  const s1 = await waitIdle('text turn finished')
  await fake('/__control', { delayMs: 0 })
  const S1 = s1?.id
  const title = await until(
    () => S1 && sessionRow(S1).title,
    5000,
    'session title',
  )
  check(title === 'Fake title', `2 session titled "Fake title" (${title})`)
  const dot = await until(
    async () =>
      (await page
        .locator('[data-agent-sidebar-button]')
        .getAttribute('data-agent-dot')) === 'unseen' && 'unseen',
    15000,
    'sidebar unseen dot',
  )
  check(dot === 'unseen', `2 sidebar shows the unseen dot (${dot})`)
  await shortcut()
  await win().waitFor()
  await until(
    () => root().locator('[data-agent-assistant="done"]').first().isVisible(),
    5000,
    'reply visible',
  )
  check(
    /fake/i.test(
      await root().locator('[data-agent-assistant]').last().innerText(),
    ),
    '2 streamed reply rendered (markdown)',
  )
  check(
    (await root().locator('[data-agent-turn-footer="done"]').count()) >= 1,
    '2 turn footer shows the finished state',
  )
  await until(
    () => {
      const s = sessionRow(S1)
      return s.last_seen_at && s.last_seen_at >= s.last_activity_at
    },
    5000,
    'session marked seen after opening',
  )
  check(
    (await root().locator(`[data-agent-session="${S1}"]`).count()) >= 1,
    '2 session listed in the side list',
  )

  // ══════════════════════ 3. think ══════════════════════
  await turn('[[s:think]] think about it', 'think turn')
  const think = root().locator('[data-agent-row="reasoning"]').last()
  check(await think.isVisible(), '3 Thinking row shown')
  check(
    (await think.getAttribute('data-expanded')) == null,
    '3 Thinking row collapsed by default',
  )
  check(
    !(
      await root().locator('[data-agent-assistant]').last().innerText()
    ).includes('double-checking'),
    '3 <think> content not in the reply text',
  )

  // ══════════════════════ 4. tools on a workspace scene ══════════════════════
  await open(`/workspace/${scene.pid}?scene=${scene.sid}`)
  await ensureOpen()
  await sleep(800) // screen report debounce
  const t4 = await turn('[[s:tools]] what is on my screen?', 'tools turn')
  const bodies4 = await bodiesSince(t4.before)
  const firstUser = bodies4[0]?.messages?.filter((m) => m.role === 'user').pop()
  const screenText = textOf(firstUser)
  check(
    /\[Current screen\]/.test(screenText) &&
      screenText.includes(`"projectId":${scene.pid}`),
    '4 request carries the current screen JSON in the user message',
  )
  check(
    bodies4.some((b) =>
      b.messages.some(
        (m) => m.role === 'tool' && /"projectId"/.test(textOf(m)),
      ),
    ),
    '4 tool results sent back to the model',
  )
  const group = root().locator('[data-agent-row="group"]').last()
  check(
    (await group.getAttribute('data-agent-group-size')) === '2',
    '4 two tool rows collapsed into one group',
  )
  check(
    /read/i.test(
      await group.locator('[data-agent-row-label]').first().innerText(),
    ),
    '4 group sentence names the work',
  )
  await group.locator('[role="button"]').first().click()
  const proj = group.locator('[data-agent-tool="get_project"]')
  await proj.waitFor({ timeout: 3000 })
  check(await proj.isVisible(), '4 group expands to its rows')
  await proj.locator('[role="button"]').first().click()
  await until(
    () => proj.locator('[data-agent-row-details]').isVisible(),
    3000,
    'get_project details',
  )
  check(
    (await proj.locator('[data-agent-row-details]').innerText()).length > 0,
    '4 row details render',
  )
  await shot('tools')
  await open('/')
  await ensureOpen()
  const g2 = root().locator('[data-agent-row="group"]').last()
  await g2.locator('[role="button"]').first().click()
  const proj2 = g2.locator('[data-agent-tool="get_project"]')
  await proj2.hover()
  await proj2.locator('[data-agent-row-open]').click()
  await until(
    () => new URL(page.url()).pathname === `/workspace/${scene.pid}`,
    5000,
    '↗ navigation',
  )
  check(
    new URL(page.url()).pathname === `/workspace/${scene.pid}`,
    '4 ↗ opens the project workspace',
  )
  check(await win().isVisible(), '4 window stays open across navigation')

  // ══════════════════════ 5. bad json ══════════════════════
  await turn('[[s:bad-json]] try a broken call', 'bad-json turn')
  const badRow = root().locator('[data-agent-tool="get_project"]').last()
  check(
    (await badRow.getAttribute('data-status')) === 'error',
    '5 malformed args row shows ⚠',
  )
  check(
    /recovered/.test(
      await root().locator('[data-agent-assistant]').last().innerText(),
    ),
    '5 reply arrives after the failed call',
  )

  // ══════════════════════ 6. images ══════════════════════
  const t6 = await turn('[[s:images]] look at my images', 'images turn')
  const bodies6 = await bodiesSince(t6.before)
  check(
    bodies6.length >= 2 && JSON.stringify(bodies6[1]).includes('image_url'),
    '6 the next request carries image_url parts',
  )
  const imgRow = root().locator('[data-agent-tool="view_images"]').last()
  await imgRow.locator('[role="button"]').first().click()
  const thumb = imgRow.locator('[data-agent-image]').first()
  await thumb.waitFor({ timeout: 3000 })
  check(
    (await imgRow.locator('[data-agent-image]').count()) === 2,
    '6 two thumbnails in the details',
  )
  check(
    (await thumb.getAttribute('data-sent')) === 'sent',
    `6 "sent to model" state on the thumbnail (${await thumb.getAttribute('data-sent')})`,
  )
  const imgId = await thumb.getAttribute('data-agent-image')
  await thumb.click()
  await until(
    () => new URL(page.url()).searchParams.get('imageDetail') === imgId,
    4000,
    'imageDetail param',
  )
  check(
    new URL(page.url()).searchParams.get('imageDetail') === imgId,
    '6 thumbnail click opens the image overlay',
  )
  await shot('images-overlay')
  await page.keyboard.press('Escape')
  await sleep(400)

  // ══════════════════════ 7. sql on settings ══════════════════════
  await open('/')
  await ensureOpen()
  await turn('[[s:sql-settings]] read the settings', 'sql-settings turn')
  const sqlRow = root().locator('[data-agent-tool="query"]').last()
  check(
    (await sqlRow.getAttribute('data-status')) === 'error',
    '7 settings query row ⚠',
  )
  const sqlItem = itemsOf(S1)
    .filter((i) => i.kind === 'tool' && i.payload.name === 'query')
    .pop()
  check(
    /settings/i.test(JSON.stringify(sqlItem?.payload ?? {})) &&
      !!sqlItem?.payload?.error,
    '7 DB: tool item carries the forbidden error',
  )
  check(
    !/nai_api_key|agent_api_key/.test(JSON.stringify(sqlItem?.payload ?? {})),
    '7 DB: no settings values leaked into the item',
  )

  // ══════════════════════ 8. stop + queue ══════════════════════
  await send('/new')
  await sleep(500)
  check((await activeId()) === null, '9 /new starts an empty conversation')
  await send('[[s:slow]] go slowly')
  await until(
    () => root().locator('[data-agent-stop]').isVisible(),
    5000,
    'stop button',
  )
  const S2 = await activeId()
  await sleep(1200)
  await root().locator('[data-agent-stop]').click()
  const s8 = await waitIdle('stopped')
  check(s8?.status === 'idle', `8 Stop ends the turn (${s8?.status})`)
  const stopped = itemsOf(S2)
    .filter((i) => i.kind === 'assistant')
    .pop()
  check(
    stopped?.status === 'canceled',
    `8 DB: reply canceled (${stopped?.status})`,
  )
  check(
    (await root().locator('[data-agent-assistant="canceled"]').count()) >= 1,
    '8 canceled reply shown',
  )

  await send('[[s:slow]] slow again')
  await until(
    () => root().locator('[data-agent-stop]').isVisible(),
    5000,
    'stop button (2)',
  )
  await send('[[s:text]] queued message')
  const queued = root().locator('[data-agent-queued]')
  check(
    await until(() => queued.first().isVisible(), 4000, 'queued panel'),
    '8 message sent while running goes to the queue panel',
  )
  await shot('queue')
  await until(
    async () =>
      sessionRow(S2).status === 'idle' &&
      itemsOf(S2).some(
        (i) => i.kind === 'user' && /queued message/.test(i.payload.text),
      ) &&
      sessionRow(S2).queued === '[]',
    20000,
    'queued message auto-sent',
  )
  check(
    itemsOf(S2).some(
      (i) => i.kind === 'user' && /queued message/.test(i.payload.text),
    ),
    '8 queued message auto-sent after the turn',
  )
  await sleep(500)
  check((await queued.count()) === 0, '8 queue panel empties')

  // ══════════════════════ 10. error notice + retry ══════════════════════
  await fake('/__control', { failNext: 'auth' })
  await turn('[[s:text]] this fails first', 'auth error turn')
  const notice = root().locator('[data-agent-notice="auth"]').last()
  check(await notice.isVisible(), '10 auth error shows a notice')
  check(sessionRow(S2).status === 'error', '10 DB: session status error')
  await shot('error')
  await notice.locator('[data-agent-retry]').click()
  await sleep(500)
  await waitIdle('retry turn')
  check(sessionRow(S2).status === 'idle', '10 Retry succeeds')
  check(
    /Hello from the/.test(
      await root().locator('[data-agent-assistant]').last().innerText(),
    ),
    '10 reply after Retry',
  )
  check(
    (await notice.locator('[data-agent-retry]').count()) === 0,
    '10 the old notice no longer offers Retry',
  )

  // ══════════════════════ 9. slash + compaction ══════════════════════
  await send('/rename Smoke renamed')
  await until(
    () => sessionRow(S2).title === 'Smoke renamed',
    4000,
    '/rename in DB',
  )
  check(
    sessionRow(S2).title === 'Smoke renamed',
    '9 /rename renames the session',
  )
  await send('/compact keep it short')
  await until(
    () =>
      itemsOf(S2).some(
        (i) => i.kind === 'divider' && i.payload.kind === 'compact-manual',
      ),
    10000,
    'manual compaction divider',
  )
  check(
    await until(
      () =>
        root()
          .locator('[data-agent-divider="compact-manual"]')
          .first()
          .isVisible(),
      4000,
      'manual divider UI',
    ),
    '9 /compact adds the ✂ divider',
  )
  check(sessionRow(S2).summary === 'Fake summary', '9 DB: summary stored')
  await turn('[[s:long]] a long one', 'long turn')
  const ring = root().locator('[data-agent-ring]')
  check(
    (await ring.getAttribute('data-agent-ring')) === 'warn',
    `9 context ring at warning level (${await ring.getAttribute('data-pct')}%)`,
  )
  await ring.click()
  await paintedOnTop('[data-agent-ring-compact]', 'Z context-ring popover')
  await page.keyboard.press('Escape')
  await sleep(300)
  await turn('[[s:text]] after the long one', 'auto-compact turn')
  check(
    itemsOf(S2).some(
      (i) => i.kind === 'divider' && i.payload.kind === 'compact-auto',
    ),
    '9 DB: auto compaction before the next send',
  )
  check(
    await root().locator('[data-agent-divider="compact-auto"]').isVisible(),
    '9 ✂ auto divider shown',
  )
  await sleep(400)
  check(
    (await root().locator('[data-agent-scroll-bottom]').count()) === 0,
    '9 timeline kept following to the bottom',
  )
  const order = await root()
    .locator('[data-agent-turn]', {
      has: page.locator('[data-agent-divider="compact-manual"]'),
    })
    .evaluate((t) =>
      [...t.children]
        .map((c) =>
          c.matches('[data-agent-turn-footer]')
            ? 'footer'
            : c.querySelector('[data-agent-divider]')
              ? 'divider'
              : null,
        )
        .filter(Boolean)
        .join(','),
    )
  check(
    order === 'footer,divider',
    `9 turn footer above the ✂ divider (${order})`,
  )
  await shot('compact')
  await send('/clear')
  await until(() => sessionRow(S2).archived_at != null, 4000, '/clear archives')
  check(sessionRow(S2).archived_at != null, '9 /clear archives the session')
  check((await activeId()) === null, '9 /clear starts a new conversation')

  // ══════════════════════ 📎 gallery picker ══════════════════════
  await root().locator('[data-agent-attach]').click()
  await paintedOnTop('[data-agent-attach-gallery]', 'Z 📎 menu')
  await shot('attach-menu')
  await page.locator('[data-agent-attach-gallery]').click()
  const picker = page.locator('[data-agent-gallery-picker]')
  await picker.waitFor({ timeout: 5000 })
  await picker.locator('[data-agent-pick]').first().click()
  await picker.locator('[data-agent-picker-attach]').click()
  await sleep(300)
  check(
    (await root()
      .locator('[data-agent-tray] [data-agent-chip="image"]')
      .count()) === 1,
    '📎 gallery picker attaches an image chip',
  )
  await root()
    .locator(
      '[data-agent-tray] [data-agent-chip="image"] [data-agent-chip-remove]',
    )
    .click()
  await sleep(200)
  check(
    (await root()
      .locator('[data-agent-tray] [data-agent-chip="image"]')
      .count()) === 0,
    '📎 chip removable',
  )
  // 📎 → Upload opens the OS file chooser
  const gimg = q1(
    `select file_path from generated_images order by id desc limit 1`,
  )
  const upFile = gimg
    ? path.join(path.dirname(DB_PATH), gimg.file_path.replace(/^data[\\/]/, ''))
    : null
  if (
    check(!!upFile && fs.existsSync(upFile), `Z upload fixture (${upFile})`)
  ) {
    await root().locator('[data-agent-attach]').click()
    await paintedOnTop('[data-agent-attach-upload]', 'Z 📎 menu (Upload)')
    const chooser = page.waitForEvent('filechooser', { timeout: 4000 })
    await page.locator('[data-agent-attach-upload]').click()
    const fc = await chooser.catch(() => null)
    check(!!fc, 'Z 📎 Upload opens a file chooser')
    if (fc) {
      await fc.setFiles(upFile)
      check(
        !!(await until(
          async () =>
            (await root()
              .locator('[data-agent-tray] [data-agent-chip="upload"]')
              .count()) === 1,
          6000,
          'uploaded chip',
        )),
        'Z 📎 Upload attaches an image chip',
      )
      await root()
        .locator(
          '[data-agent-tray] [data-agent-chip="upload"] [data-agent-chip-remove]',
        )
        .click()
      await sleep(200)
    }
  }

  // title ⋯ menu → display mode
  const prevDisplay = await page.evaluate(() =>
    localStorage.getItem('87studio-agent-display'),
  )
  const nextDisplay = prevDisplay === 'full' ? 'turns' : 'full'
  await root().locator('[data-agent-more]').click()
  await paintedOnTop(`[data-agent-display="${nextDisplay}"]`, 'Z title ⋯ menu')
  await page.locator(`[data-agent-display="${nextDisplay}"]`).click()
  await sleep(200)
  check(
    (await page.evaluate(() =>
      localStorage.getItem('87studio-agent-display'),
    )) === nextDisplay,
    `Z ⋯ menu switches the display mode to ${nextDisplay}`,
  )
  await root().locator('[data-agent-more]').click()
  await page.locator(`[data-agent-display="${prevDisplay ?? 'tools'}"]`).click()
  await sleep(200)
  // ⋯ → hide the session list; the title session dropdown then works too
  const listShown = () =>
    root()
      .locator('[data-agent-session-list]')
      .isVisible()
      .catch(() => false)
  await root().locator('[data-agent-more]').click()
  await page.locator('[data-agent-toggle-list]').click()
  await sleep(300)
  check(!(await listShown()), 'Z ⋯ menu hides the session list')
  await root().locator('[data-agent-session-dropdown]').click()
  await paintedOnTop('[data-agent-new-session]', 'Z title session dropdown')
  await page.locator('[data-agent-new-session]').click()
  await sleep(300)
  check(
    (await activeId()) === null,
    'Z title dropdown → New session starts a new conversation',
  )
  await root().locator('[data-agent-more]').click()
  await page.locator('[data-agent-toggle-list]').click()
  await sleep(300)
  check(await listShown(), 'Z ⋯ menu shows the session list again')

  // ══════════════════════ 11. archive / restore / delete ══════════════════════
  const row1 = root().locator(
    `[data-agent-session-list] [data-agent-session="${S1}"]`,
  )
  await row1.click({ button: 'right' })
  await paintedOnTop(
    '[data-slot="context-menu-content"] [data-agent-session-action="archive"]',
    'Z session-row context menu',
  )
  await page.keyboard.press('Escape')
  await sleep(300)
  await row1.hover()
  await row1.locator('[data-agent-session-menu]').click()
  await paintedOnTop(
    '[data-agent-session-action="archive"]',
    'Z session-row ⋯ menu',
  )
  await page.locator('[data-agent-session-action="archive"]').click()
  await until(() => sessionRow(S1).archived_at != null, 4000, 'archive')
  check(sessionRow(S1).archived_at != null, '11 archive from the row menu')
  const toggle = root().locator('[data-agent-archived-toggle]')
  await toggle.click()
  const arch1 = root().locator(
    `[data-agent-session-list] [data-agent-session="${S1}"]`,
  )
  await arch1.waitFor({ timeout: 3000 })
  await arch1.hover()
  await arch1.locator('[data-agent-session-menu]').click()
  await page.locator('[data-agent-session-action="archive"]').click()
  await until(() => sessionRow(S1).archived_at == null, 4000, 'restore')
  check(sessionRow(S1).archived_at == null, '11 restore from Archived')
  const arch2 = root().locator(
    `[data-agent-session-list] [data-agent-session="${S2}"]`,
  )
  await arch2.waitFor({ timeout: 3000 })
  await arch2.hover()
  await arch2.locator('[data-agent-session-menu]').click()
  await page.locator('[data-agent-session-action="delete"]').click()
  const confirm = page.locator('[role="alertdialog"]')
  await confirm.waitFor({ timeout: 3000 })
  await confirm
    .getByRole('button', { name: /Delete|삭제/ })
    .last()
    .click()
  await until(() => !sessionRow(S2), 4000, 'delete')
  check(!sessionRow(S2), '11 delete removes the session')
  check(
    q1(`select count(*) c from agent_items where session_id = ?`, S2).c === 0,
    '11 DB: its items are gone',
  )
  await shot('sessions')

  // ══════════════════════ 13. toolbar: model · effort · mode ══════════════════════
  {
    const tb = (sel) => root().locator(sel)
    const modelBtn = tb('[data-agent-model]')
    const effortBtn = tb('[data-agent-effort]')
    await send('/new')
    await sleep(400)
    check((await activeId()) === null, '13 /new: no session yet')
    check(
      (await modelBtn.getAttribute('data-agent-model')) === 'fake-model',
      '13 model shows the settings model',
    )
    check(
      (await effortBtn.getAttribute('data-agent-effort')) === 'default',
      '13 effort starts at default',
    )
    // mode picker: default confirm-risky, menu with the 4 modes on top
    const modeBtn = tb('[data-agent-mode]')
    check(
      (await modeBtn.getAttribute('data-agent-mode')) === 'confirm-risky',
      '13 mode starts at confirm-risky',
    )
    await modeBtn.click()
    await paintedOnTop('[data-agent-mode-option="auto"]', 'Z mode menu')
    check(
      (await page.locator('[data-agent-mode-option]').count()) === 4,
      '13 mode menu lists 4 modes',
    )
    await page.keyboard.press('Escape')
    await sleep(200)
    await shot('toolbar')

    // picks before the first message apply to the session created on send
    await effortBtn.click()
    await paintedOnTop('[data-agent-effort-option="high"]', 'Z effort menu')
    await page.locator('[data-agent-effort-option="high"]').click()
    await sleep(200)
    check(
      (await effortBtn.getAttribute('data-agent-effort')) === 'high',
      '13 effort picked (no session yet)',
    )
    await modelBtn.click()
    await paintedOnTop(
      '[data-agent-model-option="fake-model-pro"]',
      'Z model picker',
    )
    await shot('model-picker')
    await page.locator('[data-agent-model-option="fake-model-pro"]').click()
    await sleep(200)
    check(
      (await modelBtn.getAttribute('data-agent-model')) === 'fake-model-pro',
      '13 model picked from the list (no session yet)',
    )
    const m1 = await turn('[[s:text]] which model?', 'model turn 1')
    const S3 = m1.id
    const b1 = await bodiesSince(m1.before)
    const streamed1 = b1.filter((b) => b.stream)
    check(
      streamed1.length > 0 &&
        streamed1.every(
          (b) => b.model === 'fake-model-pro' && b.reasoning_effort === 'high',
        ),
      `13 request uses the picked model + reasoning_effort (${streamed1.map((b) => `${b.model}/${b.reasoning_effort}`).join(',')})`,
    )
    const r3 = sessionRow(S3)
    check(
      r3?.model === 'fake-model-pro' && r3?.effort === 'high',
      '13 DB: session model/effort stored',
    )
    check(
      itemsOf(S3).every(
        (i) => !(i.kind === 'divider' && i.payload.kind === 'model-switch'),
      ),
      '13 no model-switch divider for picks before the first message',
    )
    await until(() => sessionRow(S3)?.title, 5000, 'S3 title')
    const titleReq = (await bodiesSince(m1.before)).filter((b) => !b.stream)
    check(
      titleReq.length > 0 &&
        titleReq.every(
          (b) => b.model === 'fake-model-pro' && !('reasoning_effort' in b),
        ),
      '13 title request: session model, no effort',
    )

    // mid-session change by typing → divider + next request uses it
    const typed = `typed-model-${Date.now().toString(36)}`
    await modelBtn.click()
    await page.locator('[data-agent-model-search]').fill(typed)
    await page.locator('[data-agent-model-use]').click()
    const div = root().locator('[data-agent-divider="model-switch"]').last()
    check(
      !!(await until(() => div.isVisible(), 4000, 'model-switch divider')),
      '13 model change adds a divider',
    )
    check(
      (await div.innerText()).includes(`fake-model-pro → ${typed}`),
      `13 divider reads "Model: fake-model-pro → ${typed}"`,
    )
    check(sessionRow(S3)?.model === typed, '13 DB: typed model stored')

    // effort rejected by the server → retried without it + one warning
    await fake('/__control', { rejectEffort: true })
    const m2 = await turn('[[s:text]] effort please', 'effort-rejected turn')
    const b2 = (await bodiesSince(m2.before)).filter((b) => b.stream)
    check(
      b2.length >= 2 &&
        b2[0].model === typed &&
        b2[0].reasoning_effort === 'high' &&
        !('reasoning_effort' in b2[1]),
      `13 rejected effort → retried without reasoning_effort (${b2.map((b) => b.reasoning_effort ?? '-').join(',')})`,
    )
    check(
      itemsOf(S3).filter(
        (i) => i.kind === 'notice' && i.payload.code === 'effort-unsupported',
      ).length === 1,
      '13 DB: one effort-unsupported notice',
    )
    check(
      await root()
        .locator('[data-agent-notice="effort-unsupported"]')
        .isVisible(),
      '13 effort warning shown',
    )
    check(sessionRow(S3)?.status === 'idle', '13 turn still completed')
    const m3 = await turn('[[s:text]] again', 'effort-cached turn')
    const b3 = (await bodiesSince(m3.before)).filter((b) => b.stream)
    check(
      b3.length > 0 && b3.every((b) => !('reasoning_effort' in b)),
      '13 known-unsupported effort is not sent again',
    )
    check(
      itemsOf(S3).filter(
        (i) => i.kind === 'notice' && i.payload.code === 'effort-unsupported',
      ).length === 1,
      '13 warning not repeated',
    )
    await fake('/__control', { rejectEffort: false })

    // back to the settings model
    await modelBtn.click()
    await page.locator('[data-agent-model-settings]').click()
    await sleep(500)
    check(sessionRow(S3)?.model == null, '13 DB: back to the settings model')
    check(
      (await root().locator('[data-agent-divider="model-switch"]').count()) ===
        2,
      '13 second divider for the switch back',
    )
    const m4 = await turn('[[s:text]] settings model', 'settings-model turn')
    const b4 = (await bodiesSince(m4.before)).filter((b) => b.stream)
    check(
      b4.length > 0 && b4.every((b) => b.model === 'fake-model'),
      '13 next request uses the settings model',
    )
    await shot('toolbar-session')
  }

  // ── window re-portaled into an open dialog: its menus still paint on top ──
  await open(`/workspace/${scene.pid}?scene=${scene.sid}`)
  await ensureOpen()
  await page.mouse.click(5, 450) // focus the page, not the agent input
  await page.keyboard.press('Control+K')
  const inDialog = await until(
    () =>
      page
        .locator('[data-slot="dialog-content"] [data-agent-window]')
        .count()
        .then((n) => n === 1),
    4000,
    'window inside the scene palette dialog',
  )
  check(!!inDialog, 'Z window re-portals into an open dialog (Ctrl+K palette)')
  if (inDialog) {
    await root().locator('[data-agent-attach]').click()
    await paintedOnTop(
      '[data-agent-attach-gallery]',
      'Z 📎 menu inside a dialog',
    )
    await shot('attach-menu-in-dialog')
    await page.keyboard.press('Escape')
    await sleep(300)
    await page.keyboard.press('Escape')
    await sleep(300)
  }

  // ── DB cross-checks ──
  const kinds = new Set(itemsOf(S1).map((i) => i.kind))
  check(
    ['user', 'assistant', 'reasoning', 'tool'].every((k) => kinds.has(k)),
    `DB: S1 has user/assistant/reasoning/tool items (${[...kinds].join(',')})`,
  )
  check(
    q1(`select count(*) c from agent_items where status = 'running'`).c === 0,
    'DB: no item left running',
  )
  await page.context().close()
}

// ══════════════════════ PHASE 2: modes · approvals · plan · writes ══════════════════════
if (ONLY === '' || ONLY === 'write') {
  // ── data: ids from the seed + library "Rina" / "Blazer" (idempotent) ──
  const wdb = new Database(DB_PATH, { fileMustExist: true })
  wdb.pragma('busy_timeout = 8000')
  wdb.pragma('foreign_keys = ON')
  const view = q1(
    `select id from library_axes where name = 'View'
       and owner_character_id is null and owner_item_id is null`,
  )
  const viewVal = (n) =>
    q1(
      `select id from library_axis_values where axis_id = ? and name = ?`,
      view?.id,
      n,
    )?.id
  if (!view || !viewVal('Front') || !viewVal('Back') || !viewVal('Side'))
    refuse('global View axis (Front/Side/Back) missing')
  const FRONT = JSON.stringify({ [view.id]: [viewVal('Front')] })
  let rina = q1(
    `select id from library_characters where name = 'Rina' and project_id is null`,
  )
  if (!rina)
    wdb.prepare(`insert into library_characters (name) values ('Rina')`).run()
  let blazer = q1(
    `select id from outfit_items where name = 'Blazer' and project_id is null`,
  )
  if (!blazer) {
    const id = Number(
      wdb.prepare(`insert into outfit_items (name) values ('Blazer')`).run()
        .lastInsertRowid,
    )
    blazer = { id }
  }
  // exactly the two Front-only fragments (reruns drop what the plan added)
  wdb.prepare(`delete from fragments where item_id = ?`).run(blazer.id)
  const insFrag = wdb.prepare(
    `insert into fragments (item_id, text, conditions, sort_order) values (?, ?, ?, ?)`,
  )
  insFrag.run(blazer.id, 'navy blazer', FRONT, 0)
  insFrag.run(blazer.id, 'blazer buttons', FRONT, 1)
  wdb.close()

  const P = 1 // project for prompt / style / reserve / editor checks
  const proj = () => q1(`select * from projects where id = ?`, P)
  const pScenes = q(
    `select ps.id from project_scenes ps join project_scene_packs pk on pk.id = ps.project_scene_pack_id
      where pk.project_id = ? order by pk.sort_order, ps.sort_order, ps.id`,
    P,
  ).map((r) => r.id)
  const WS = `/workspace/${P}?scene=${pScenes[0]}`
  // two scenes with images in another project (deleted by w-delete)
  const delScenes = q(
    `select ps.id, count(gi.id) n from project_scenes ps
       join project_scene_packs pk on pk.id = ps.project_scene_pack_id
       join generated_images gi on gi.project_scene_id = ps.id
      where pk.project_id <> ? group by ps.id having n > 0 order by ps.id limit 2`,
    P,
  )
  const twoChars = q(
    `select c.id, c.project_id pid from characters c
      where c.project_id in (select project_id from characters group by project_id having count(*) >= 2)
      order by c.project_id, c.slot_index limit 2`,
  )
  if (delScenes.length < 2 || twoChars.length < 2)
    refuse('seed has no scenes with images / no project with 2 characters')
  const tag = Date.now().toString(36)
  await fake('/__control', {
    vars: {
      pid: P,
      prompt: `agent prompt ${tag}, 1girl`,
      delScene: delScenes[0].id,
      delChar: twoChars[0].id,
      updChar: twoChars[1].id,
      charPrompt: `agent char ${tag}`,
      reserveScene: pScenes[1],
      quickPrompt: `quick agent ${tag}`,
      quickChar: `Agent ${tag}`,
    },
  })

  // only this pass's tabs may hold a client-channel connection (no-tab check)
  if (!page.isClosed()) await page.context().close()
  page = await newPage(1440, 900)
  const card = () => root().locator('[data-agent-approval]')
  const modeBtn = () => root().locator('[data-agent-mode]')
  const promptEd = () =>
    page.locator('[data-sync-field="generalPrompt"] .cm-content').first()
  /** Fresh session in `mode` (set before the first message). */
  async function freshSession(mode) {
    await ensureOpen()
    await send('/new')
    await sleep(300)
    if (mode) {
      await send(`/mode ${mode}`)
      await sleep(300)
    }
  }
  const statusOf = async () => {
    const id = await activeId()
    return id ? sessionRow(id)?.status : null
  }
  /** Sends; waits for idle or needs-input (a card). */
  async function go(text, msg) {
    const before = await requestsNow()
    await send(text)
    await sleep(400)
    await until(
      async () => {
        const s = await statusOf()
        return s === 'idle' || s === 'needs-input' || s === 'error'
      },
      25000,
      msg,
    )
    return before
  }
  const waitIdle2 = (msg) =>
    until(async () => (await statusOf()) === 'idle', 25000, msg)
  async function toolRow(name) {
    const row = root().locator(`[data-agent-tool="${name}"]`).last()
    if (!(await row.isVisible().catch(() => false))) {
      const g = root().locator('[data-agent-row="group"]').last()
      if (await g.count()) await g.locator('[role="button"]').first().click()
      await row.waitFor({ timeout: 3000 }).catch(() => {})
    }
    return row
  }
  async function details(row) {
    if (
      !(await row
        .locator('[data-agent-row-details]')
        .isVisible()
        .catch(() => false))
    )
      await row.locator('[role="button"]').first().click()
    await row
      .locator('[data-agent-row-details]')
      .waitFor({ timeout: 3000 })
      .catch(() => {})
    return row.locator('[data-agent-row-details]')
  }
  /** Editor text without the CodeMirror placeholder. */
  const docText = (loc) =>
    loc.evaluate((el) =>
      [...el.querySelectorAll('.cm-line')]
        .map((l) => {
          const c = l.cloneNode(true)
          c.querySelectorAll('.cm-placeholder').forEach((p) => p.remove())
          return c.textContent
        })
        .join('\n'),
    )
  /** Scene ids in rail order (rendered rows). */
  const railIds = () =>
    page
      .locator('[data-scene-id]')
      .evaluateAll((els) => [
        ...new Set(els.map((e) => Number(e.dataset.sceneId))),
      ])
  const itemsByTool = (sid, name) =>
    itemsOf(sid).filter((i) => i.kind === 'tool' && i.payload.name === name)
  const changesOf = (sid) =>
    q(`select * from agent_changes where session_id = ? order by seq`, sid)
  const dataDir = path.dirname(DB_PATH)
  const onDisk = (p) =>
    fs.existsSync(path.join(dataDir, p.replace(/^data[\\/]/, '')))

  await open(WS)
  await ensureOpen()

  // ── P1. mode picker ──
  {
    await freshSession()
    await go('[[s:text]] hello modes', 'P1 first turn')
    check(
      (await modeBtn().getAttribute('data-agent-mode')) === 'confirm-risky',
      'P1 mode starts at confirm-risky',
    )
    await modeBtn().click()
    await paintedOnTop('[data-agent-mode-option="auto"]', 'P1 mode menu')
    check(
      (await page.locator('[data-agent-mode-option]').count()) === 4,
      'P1 mode menu lists the 4 modes',
    )
    await page.locator('[data-agent-mode-option="auto"]').click()
    await sleep(400)
    check(
      (await modeBtn().getAttribute('data-agent-mode')) === 'auto',
      'P1 picked auto from the menu',
    )
    check(
      /\btext-amber-400\b/.test((await modeBtn().getAttribute('class')) ?? ''),
      'P1 auto shows the warning colour (amber)',
    )
    const sid = await activeId()
    check(
      !!(await until(
        () => root().locator('[data-agent-divider="mode-switch"]').count(),
        4000,
        'mode-switch divider',
      )),
      'P1 a mode change mid-conversation adds a divider',
    )
    check(sessionRow(sid)?.mode === 'auto', 'P1 DB: session mode auto')
    await send('/mode plan')
    await sleep(500)
    check(
      (await modeBtn().getAttribute('data-agent-mode')) === 'plan',
      'P1 /mode plan switches the mode',
    )
    await input().click()
    await page.keyboard.press('Control+Shift+M')
    await sleep(400)
    check(
      (await modeBtn().getAttribute('data-agent-mode')) === 'confirm-all',
      'P1 Ctrl+Shift+M cycles plan → confirm-all',
    )
    await send('/mode auto')
    await sleep(400)
    check(
      (await modeBtn().getAttribute('data-agent-mode')) === 'auto',
      'P1 /mode auto',
    )
    await shot('p2-mode-auto')
  }

  // ── P2. confirm-risky: update applies without a card + undo ──
  {
    await freshSession()
    const before = proj().general_prompt
    await go('[[s:w-prompt]] change the prompt', 'P2 w-prompt')
    check((await card().count()) === 0, 'P2 no approval card in confirm-risky')
    const sid = await activeId()
    check(
      proj().general_prompt.startsWith('agent prompt'),
      'P2 DB: prompt updated',
    )
    const row = await toolRow('update_project')
    const det = await details(row)
    check(
      (await det.locator('[data-agent-diff] [data-diff="add"]').count()) > 0 &&
        (await det.locator('[data-agent-diff] [data-diff="del"]').count()) > 0,
      'P2 row shows a word diff',
    )
    check(
      !!(await until(
        async () => (await promptEd().innerText()).startsWith('agent prompt'),
        6000,
        'panel shows the agent prompt',
      )),
      'P2 open prompt panel shows the new text',
    )
    await shot('p2-update-row')
    const undoBtn = det.locator('[data-agent-undo]').first()
    await undoBtn.click()
    await until(() => proj().general_prompt === before, 6000, 'undo restores')
    check(proj().general_prompt === before, 'P2 undo restores the prompt (DB)')
    check(
      !!(await until(
        async () => (await promptEd().innerText()) === before,
        6000,
        'panel after undo',
      )),
      'P2 panel follows the undo',
    )
    const b = await go('[[s:text]] after undo', 'P2 next turn')
    const bodies = (await bodiesSince(b)).filter((x) => x.stream)
    check(
      bodies.some((x) =>
        x.messages.some(
          (m) => m.role === 'user' && /\[Note\] The user undid/.test(textOf(m)),
        ),
      ),
      'P2 next request carries "[Note] The user undid"',
    )
    const ch = changesOf(sid)
    check(
      ch.length === 1 && ch[0].target_type === 'project' && !!ch[0].undone_at,
      'P2 DB: one project change, marked undone',
    )
  }

  // ── P3. delete approval: reject with a reason, then auto + approve ──
  {
    await freshSession()
    const A = delScenes[0].id
    await go('[[s:w-delete]] delete that scene', 'P3 w-delete')
    const c = card().first()
    check(
      await c.isVisible(),
      'P3 delete shows an approval card in confirm-risky',
    )
    check(
      await c.locator('[data-agent-irreversible]').isVisible(),
      'P3 card has the irreversible red line',
    )
    const reason = (
      await c.locator('[data-agent-irreversible]').innerText()
    ).trim()
    const reasonCount = await c.getByText(reason, { exact: true }).count()
    check(
      !!reason && reasonCount === 1,
      `P3 the irreversible line shows once (${reasonCount}× "${reason}")`,
    )
    check(
      (await c.locator('[data-diff="del"]').count()) === 0,
      'P3 a delete card shows the target without a struck-through diff',
    )
    check(
      (await page.locator('[data-agent-turn-footer="waiting"]').count()) ===
        1 &&
        (await page
          .locator('[data-agent-turn]')
          .last()
          .locator('[data-agent-worked]')
          .count()) === 0,
      'P3 the suspended turn shows "Waiting for you", not "Worked for"',
    )
    await shot('p2-delete-card')
    const b = await go(
      'keep it, I still need those images',
      'P3 reject by message',
    )
    await waitIdle2('P3 rejected turn ends')
    check(
      !!q1(`select id from project_scenes where id = ?`, A),
      'P3 rejected: scene kept',
    )
    const bodies = (await bodiesSince(b)).filter((x) => x.stream)
    check(
      bodies.some((x) =>
        x.messages.some(
          (m) =>
            m.role === 'tool' &&
            /Reason: keep it, I still need/.test(textOf(m)),
        ),
      ),
      'P3 the rejection reason reaches the model',
    )
    // auto + another scene: still asks (irreversible)
    const B = delScenes[1].id
    const imgs = q(
      `select file_path from generated_images where project_scene_id = ?`,
      B,
    )
    await fake('/__control', { vars: { delScene: B } })
    await send('/mode auto')
    await sleep(400)
    await go('[[s:w-delete]] delete the other one', 'P3 w-delete auto')
    check(
      (await card().count()) === 1,
      'P3 irreversible delete asks even in auto',
    )
    await card().first().locator('[data-agent-approve]').click()
    await waitIdle2('P3 approved delete')
    check(
      !q1(`select id from project_scenes where id = ?`, B),
      'P3 approved: scene deleted',
    )
    check(
      q1(
        `select count(*) c from generated_images where project_scene_id = ?`,
        B,
      ).c === 0,
      `P3 its ${imgs.length} images left the gallery`,
    )
    check(
      imgs.length > 0 && imgs.every((i) => onDisk(i.file_path)),
      'P3 image files stay on disk',
    )
    const row = await toolRow('delete_scene')
    const det = await details(row)
    check(
      (await det.locator('[data-agent-undo]').count()) === 0 &&
        (await det.locator('[data-agent-change]').count()) > 0,
      'P3 no Undo button for the irreversible delete',
    )
  }

  // ── P3b. approve re-checks: a scene that got images meanwhile → card again ──
  {
    const E = q1(
      `select ps.id from project_scenes ps
         join project_scene_packs pk on pk.id = ps.project_scene_pack_id
        where pk.project_id <> ? and ps.id not in (?, ?)
          and not exists (select 1 from generated_images gi where gi.project_scene_id = ps.id)
        order by ps.id limit 1`,
      P,
      delScenes[0].id,
      delScenes[1].id,
    )
    const job = q1(`select id, project_id from generation_jobs limit 1`)
    if (!E || !job) {
      check(false, 'P3b seed has an image-less scene and a job')
    } else {
      const proj3b = q1(
        `select pk.project_id pid from project_scenes ps join project_scene_packs pk on pk.id = ps.project_scene_pack_id where ps.id = ?`,
        E.id,
      ).pid
      await freshSession()
      await fake('/__control', { vars: { delScene: E.id } })
      await go('[[s:w-delete]] delete the empty scene', 'P3b w-delete')
      const c = card().first()
      check(
        (await c.isVisible()) &&
          (await c.locator('[data-agent-irreversible]').count()) === 0,
        'P3b an image-less scene delete asks without the irreversible line',
      )
      // meanwhile the scene gets an image (another tab generated)
      const w = new Database(DB_PATH, { fileMustExist: true })
      w.pragma('busy_timeout = 8000')
      const ins = w
        .prepare(
          `insert into generated_images (job_id, project_id, project_scene_id, file_path) values (?, ?, ?, ?)`,
        )
        .run(
          job.id,
          proj3b,
          E.id,
          `data/images/${proj3b}/smoke-refresh-${tag}.png`,
        )
      await c.locator('[data-agent-approve]').click()
      check(
        !!(await until(
          async () =>
            (await card().first().locator('[data-agent-refreshed]').count()) ===
              1 &&
            (await card()
              .first()
              .locator('[data-agent-irreversible]')
              .count()) === 1,
          8000,
          'refreshed card',
        )),
        'P3b approve shows the card again, now irreversible + "changed" note',
      )
      check(
        !!q1(`select id from project_scenes where id = ?`, E.id),
        'P3b nothing was deleted on that approve',
      )
      await shot('p2-refreshed-card')
      await card().first().locator('[data-agent-reject]').click()
      await waitIdle2('P3b rejected')
      check(
        !!q1(`select id from project_scenes where id = ?`, E.id),
        'P3b rejected: scene kept',
      )
      w.prepare(`delete from generated_images where id = ?`).run(
        ins.lastInsertRowid,
      )
      w.close()
    }
  }

  // ── P4. two calls in one step: delete waits for its card, update waits ──
  {
    await freshSession()
    const [dc, uc] = twoChars
    await go('[[s:w-two]] fix the characters', 'P4 w-two')
    const sid = await activeId()
    check((await card().count()) === 1, 'P4 one card (the delete)')
    const upd = itemsByTool(sid, 'update_character')[0]
    check(
      upd?.status === 'waiting',
      `P4 update_character waits (${upd?.status})`,
    )
    // reload while awaiting: the card is still there
    await open(WS)
    await ensureOpen()
    await until(() => card().first().isVisible(), 6000, 'card after reload')
    check(await card().first().isVisible(), 'P4 card survives a reload')
    await card().first().locator('[data-agent-approve]').click()
    await waitIdle2('P4 approved')
    check(
      !q1(`select id from characters where id = ?`, dc.id),
      'P4 character deleted',
    )
    check(
      q1(
        `select char_prompt from characters where id = ?`,
        uc.id,
      )?.char_prompt.startsWith('agent char'),
      'P4 the waiting update ran after approval',
    )
    const del = itemsByTool(sid, 'delete_character')[0]
    const up2 = itemsByTool(sid, 'update_character')[0]
    const ch = changesOf(sid)
    check(
      del?.status === 'done' &&
        up2?.status === 'done' &&
        ch.length >= 2 &&
        ch[0].target_type === 'character' &&
        ch[0].op === 'delete',
      'P4 both ran, delete first',
    )
  }

  // ── P5. plan mode: plan card → execute → fragments; session undo; bad kind ──
  {
    await open(`/characters?tab=outfits&id=${blazer.id}`)
    await ensureOpen()
    const frags = page.locator('[data-fragment-row]')
    await until(
      async () => (await frags.count()) === 2,
      8000,
      'Blazer fragments shown',
    )
    await freshSession('plan')
    await go('[[s:w-plan]] add back and side views to the blazer', 'P5 w-plan')
    const sid = await activeId()
    const pc = root().locator('[data-agent-plan-card]')
    check(await pc.isVisible(), 'P5 plan card shown')
    check(
      (await pc.locator('[data-agent-plan-step="library"]').count()) === 1,
      'P5 plan card lists the step',
    )
    await shot('p2-plan-card')
    await pc.locator('[data-agent-approve]').click()
    await waitIdle2('P5 plan executed')
    const rows = q(
      `select text, conditions from fragments where item_id = ? order by sort_order, id`,
      blazer.id,
    )
    const back = rows.find((r) => r.text === 'blazer, from behind')
    const side = rows.find((r) => r.text === 'blazer, side view')
    check(
      rows.length === 4 &&
        back?.conditions === JSON.stringify({ [view.id]: [viewVal('Back')] }) &&
        side?.conditions === JSON.stringify({ [view.id]: [viewVal('Side')] }),
      `P5 DB: fragments with the right condition ids (${rows.map((r) => r.conditions).join(' ')})`,
    )
    check(
      !!(await until(
        async () => (await frags.count()) === 4,
        8000,
        'outfit detail follows',
      )),
      'P5 open outfit detail shows the new fragments',
    )
    const planItem = itemsOf(sid).find((i) => i.payload?.plan)
    check(
      planItem?.payload.plan.status === 'executed',
      `P5 plan status executed (${planItem?.payload.plan.status})`,
    )
    // session undo
    await send('/undo')
    const dlg = page.locator('[data-agent-undo-all]')
    await dlg.waitFor({ timeout: 4000 })
    await shot('p2-undo-all')
    await dlg.getByRole('button', { name: 'Undo all' }).click()
    await until(
      () =>
        q(`select id from fragments where item_id = ?`, blazer.id).length === 2,
      6000,
      'session undo removes the fragments',
    )
    check(
      q(`select id from fragments where item_id = ?`, blazer.id).length === 2,
      'P5 session undo removes them',
    )
    check(
      !!(await until(
        async () => (await frags.count()) === 2,
        8000,
        'detail after undo',
      )),
      'P5 outfit detail follows the undo',
    )
    // a write outside the plan's kinds is refused
    const before = proj().general_prompt
    await freshSession('plan')
    await go('[[s:w-bad-kind]] tidy', 'P5 w-bad-kind')
    await root().locator('[data-agent-plan-card] [data-agent-approve]').click()
    await waitIdle2('P5 bad-kind run')
    const sid2 = await activeId()
    const bad = itemsByTool(sid2, 'update_project')[0]
    check(
      bad?.status === 'error' &&
        /Not in the approved plan/.test(bad.payload.result ?? ''),
      'P5 write of a kind not in the plan is refused',
    )
    check(proj().general_prompt === before, 'P5 refused write changed nothing')
  }

  // ── P6. request 1: style from the project (confirm-all → 3 cards) ──
  {
    const pr = proj()
    const pp = JSON.parse(pr.parameters || '{}')
    const styleParams = Object.fromEntries(
      [
        'width',
        'height',
        'steps',
        'scale',
        'cfgRescale',
        'sampler',
        'scheduler',
      ]
        .filter((k) => pp[k] !== undefined)
        .map((k) => [k, pp[k]]),
    )
    const styleName = `Agent style ${tag}`
    await fake('/__control', {
      vars: {
        styleName,
        styleEngine: 'nai',
        stylePrompt: 'masterpiece, watercolor',
        styleNegative: pr.negative_prompt,
        styleParams,
        promptNoStyle: `1girl, solo, ${tag}`,
      },
    })
    await open(WS)
    await freshSession('confirm-all')
    await go('[[s:w-style]] make a style from this project', 'P6 w-style')
    let approved = 0
    for (let i = 0; i < 3; i++) {
      const ok = await until(
        async () => (await card().count()) === 1,
        15000,
        `P6 card ${i + 1}`,
      )
      if (!ok) break
      if (i === 0) await shot('p2-style-card')
      await card().first().locator('[data-agent-approve]').click()
      approved++
      await until(
        async () => {
          const s = await statusOf()
          return s === 'idle' || s === 'needs-input'
        },
        15000,
        'after approve',
      )
      await sleep(500)
    }
    check(approved === 3, `P6 three cards approved in sequence (${approved})`)
    await waitIdle2('P6 done')
    const st = q1(`select * from styles where name = ?`, styleName)
    check(
      st &&
        st.engine === 'nai' &&
        st.negative === pr.negative_prompt &&
        JSON.stringify(JSON.parse(st.params || '{}')) ===
          JSON.stringify(styleParams),
      'P6 DB: NovelAI style with the project negative and params',
    )
    const choice = JSON.parse(proj().parameters || '{}').style
    check(
      choice?.mode === 'single' && choice.ids?.[0] === st?.id,
      `P6 DB: project style points to it (${JSON.stringify(choice)})`,
    )
    check(
      proj().general_prompt === `1girl, solo, ${tag}`,
      'P6 DB: prompt without the style tags',
    )
  }

  // ── P7. Quick Generate writes (client channel) ──
  {
    const quickState = (pg = page) =>
      pg.evaluate(() =>
        JSON.parse(localStorage.getItem('87studio-quick-generate') || '{}'),
      )
    await open('/generate')
    const qEd = page
      .locator('[data-sync-field="generalPrompt"] .cm-content')
      .first()
    await qEd.waitFor({ timeout: 15000 })
    await page.getByRole('tab', { name: /^Char/ }).click()
    const chips = page.locator('[data-character-chip]')
    const chips0 = await chips.count()
    await page.getByRole('tab', { name: /^Prompt/ }).click()
    const before = await quickState()
    await freshSession()
    await go('[[s:w-quick]] set up quick generate', 'P7 w-quick')
    await waitIdle2('P7 done')
    check(
      !!(await until(
        async () => (await qEd.innerText()).startsWith('quick agent'),
        6000,
        'quick prompt',
      )),
      'P7 visible Quick prompt updated',
    )
    await page.getByRole('tab', { name: /^Char/ }).click()
    check(
      !!(await until(
        async () => (await chips.count()) === chips0 + 1,
        5000,
        'chip added',
      )),
      'P7 a character chip was added',
    )
    await shot('p2-quick')
    await send('/undo')
    await page
      .locator('[data-agent-undo-all]')
      .getByRole('button', { name: 'Undo all' })
      .click()
    check(
      !!(await until(
        async () => (await chips.count()) === chips0,
        6000,
        'chip removed',
      )),
      'P7 undo removes the character',
    )
    const after = await quickState()
    check(
      (after.generalPrompt ?? '') === (before.generalPrompt ?? '') &&
        (after.characters ?? []).length === (before.characters ?? []).length,
      'P7 undo restores the stored Quick state',
    )
    await page.getByRole('tab', { name: /^Prompt/ }).click()
    check(
      (await docText(qEd)) === (before.generalPrompt ?? ''),
      `P7 visible prompt restored ("${await docText(qEd)}")`,
    )

    // two tabs: one applies, the other follows; the character is added once
    // page2 = a DUPLICATED tab: it starts with page 1's sessionStorage tab id
    const tabKey = '87studio-tab-id'
    const id1 = await page.evaluate((k) => sessionStorage.getItem(k), tabKey)
    const page2 = await page.context().newPage()
    await page2.addInitScript(
      ([k, v]) => {
        if (!sessionStorage.getItem(k + '-smoke')) {
          sessionStorage.setItem(k, v)
          sessionStorage.setItem(k + '-smoke', '1')
        }
      },
      [tabKey, id1],
    )
    await page2.goto(BASE + '/generate', { waitUntil: 'load' })
    const q2 = page2
      .locator('[data-sync-field="generalPrompt"] .cm-content')
      .first()
    await q2.waitFor({ timeout: 15000 })
    check(
      !!id1 &&
        !!(await until(
          async () =>
            (await page2.evaluate((k) => sessionStorage.getItem(k), tabKey)) !==
            id1,
          8000,
          'duplicate tab renews its id',
        )),
      'P7 a duplicated tab (same tab id) picks a new id',
    )
    await sleep(800)
    await page.bringToFront()
    await fake('/__control', {
      vars: { quickPrompt: `quick two tabs ${tag}`, quickChar: `Twin ${tag}` },
    })
    await go('[[s:w-quick]] again', 'P7 w-quick two tabs')
    await waitIdle2('P7 two tabs done')
    const st1 = await quickState()
    check(
      (st1.characters ?? []).filter((c) => c.name === `Twin ${tag}`).length ===
        1,
      `P7 two tabs: the character is added exactly once (${(st1.characters ?? []).map((c) => c.name).join('|')})`,
    )
    check(
      !!(await until(
        async () => (await q2.innerText()).startsWith('quick two tabs'),
        6000,
        'tab 2 follows',
      )) &&
        !!(await until(
          async () =>
            (
              await page
                .locator('[data-sync-field="generalPrompt"] .cm-content')
                .first()
                .innerText()
            ).startsWith('quick two tabs'),
          6000,
          'tab 1 follows',
        )),
      'P7 both tabs show the new prompt',
    )
    await sleep(1200)
    const st2 = await quickState(page2)
    check(
      st2.generalPrompt === `quick two tabs ${tag}` &&
        (st2.characters ?? []).filter((c) => c.name === `Twin ${tag}`)
          .length === 1,
      `P7 no stale write-back from either tab (${st2.generalPrompt} / ${(st2.characters ?? []).map((c) => c.name).join('|')})`,
    )
    await page2.close()
  }

  // ── P8. reserve counts follow in the rail ──
  {
    await open(WS)
    await ensureOpen()
    await page
      .locator('[data-scene-id] input')
      .first()
      .waitFor({ timeout: 10000 })
    const sc = (await railIds())[1]
    await fake('/__control', { vars: { reserveScene: sc } })
    const stepper = page.locator(`[data-scene-id="${sc}"] input`).first()
    await stepper.waitFor({ timeout: 8000 })
    await freshSession()
    await go('[[s:w-reserve]] reserve 3', 'P8 w-reserve')
    await waitIdle2('P8 done')
    check(
      !!(await until(
        async () => (await stepper.inputValue()) === '3',
        6000,
        'stepper 3',
      )),
      'P8 visible reserve stepper updated',
    )
    const other = page
      .locator(`[data-scene-id="${(await railIds())[2]}"] input`)
      .first()
    check(
      !!(await until(
        async () => (await other.inputValue()) === '2',
        4000,
        'default 2',
      )),
      'P8 default count applied to the other scenes',
    )
  }

  // ── P9. editor protection + caret regression ──
  {
    await open(WS)
    await ensureOpen()
    const ed = promptEd()
    await ed.waitFor({ timeout: 10000 })
    // regression: typing while no outside change keeps caret + text; undo/redo
    const orig = await ed.innerText()
    await ed.click()
    await page.keyboard.press('Control+Home')
    await page.keyboard.insertText('가나다')
    await sleep(1800) // autosave + reload round trip
    await page.keyboard.insertText('라')
    check(
      (await ed.innerText()).startsWith('가나다라' + orig.slice(0, 5)),
      'P9 caret kept across autosave (Korean insert)',
    )
    await page.keyboard.press('Control+z')
    await sleep(200)
    check(
      (await ed.innerText()).startsWith('가나다' + orig.slice(0, 5)),
      'P9 Ctrl+Z undoes the last insert',
    )
    await page.keyboard.press('Control+y')
    await sleep(200)
    check((await ed.innerText()).startsWith('가나다라'), 'P9 Ctrl+Y redoes it')
    await sleep(1500)
    // protection
    const agentText = `protected ${tag}`
    await fake('/__control', { vars: { prompt: agentText }, delayMs: 2500 })
    await freshSession()
    await send('[[s:w-prompt]] change it while I type')
    await sleep(300)
    await ed.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' typed9')
    await waitIdle2('P9 agent turn')
    await fake('/__control', { delayMs: 0 })
    const bar = page.locator(
      '[data-sync-field="generalPrompt"] [data-external-change]',
    )
    check(
      !!(await until(() => bar.isVisible(), 5000, 'bar')),
      'P9 bar shown on the focused editor',
    )
    check((await ed.innerText()).includes('typed9'), 'P9 typed text kept')
    await sleep(2000)
    check(
      proj().general_prompt === agentText,
      `P9 DB keeps the agent value (${proj().general_prompt})`,
    )
    await shot('p2-editor-bar')
    await bar.locator('[data-external-change-load]').click()
    check(
      !!(await until(
        async () => (await ed.innerText()) === agentText,
        4000,
        'load',
      )),
      'P9 [Load] adopts the agent value',
    )
  }

  // ── P12. continuous typing across autosaves never shows the bar ──
  // (the user's own save coming back while they keep typing is not an
  // outside change; saves are slowed so a save is in flight mid-typing)
  {
    const wdb2 = new Database(DB_PATH, { fileMustExist: true })
    wdb2.pragma('busy_timeout = 8000')
    const styleId = Number(
      wdb2
        .prepare(`insert into styles (name, prompt) values (?, '')`)
        .run(`typing ${tag}`).lastInsertRowid,
    )
    wdb2.close()
    const bundle = q1(
      `select id, name from prompt_bundles where kind = 'text' order by id limit 1`,
    )
    if (!bundle) refuse('seed has no text bundle')
    await page.addInitScript(() => {
      window.__sawExternalBar = false
      const watch = () => {
        new MutationObserver(() => {
          if (document.querySelector('[data-external-change]'))
            window.__sawExternalBar = true
        }).observe(document.documentElement, { childList: true, subtree: true })
      }
      if (document.documentElement) watch()
      else document.addEventListener('DOMContentLoaded', watch)
    })
    let slowed = 0
    const slowSaves = async (r) => {
      if (r.request().method() === 'POST') {
        slowed++
        await sleep(700)
      }
      await r.continue().catch(() => {})
    }
    await page.route(/\/_serverFn\//, slowSaves)
    /** Types in bursts with pauses past the 800 ms autosave; returns the text. */
    async function typeAcross(ed, label) {
      await ed.waitFor({ timeout: 15000 })
      // the floating agent window may cover the editor: focus it directly then
      await ed
        .click({ timeout: 4000 })
        .catch(() => ed.evaluate((el) => el.focus()))
      await page.keyboard.press('Control+End')
      let typed = ''
      for (let i = 0; i < 3; i++) {
        const chunk = ` ${label}${i}x${tag}`
        await page.keyboard.type(chunk, { delay: 45 })
        typed += chunk
        await sleep(950) // a save fires (and is still in flight) mid-typing
        await page.keyboard.type(`q${i}`, { delay: 45 })
        typed += `q${i}`
      }
      return typed
    }
    const sawBar = () => page.evaluate(() => window.__sawExternalBar === true)

    // style prompt
    await open(`/styles?style=${styleId}`)
    const sEd = page.locator('[data-style-prompt] .cm-content').first()
    const sTyped = await typeAcross(sEd, 's')
    await page.mouse.click(5, 450)
    const sDb = await until(
      () =>
        q1(`select prompt p from styles where id = ?`, styleId).p === sTyped,
      8000,
      'style saved',
    )
    check(!(await sawBar()), 'P12 style: no "agent changed" bar while typing')
    check(
      !!sDb,
      `P12 style: DB has the typed text (${q1(`select prompt p from styles where id = ?`, styleId).p})`,
    )

    // bundle content
    const bBefore = q1(`select content c from prompt_bundles where id = ?`, bundle.id).c
    await open(`/bundles?bundle=${encodeURIComponent(bundle.name)}`)
    const bEd = page.locator('[data-bundle-content] .cm-content').first()
    const bTyped = await typeAcross(bEd, 'b')
    await page.mouse.click(5, 450)
    const bDb = await until(
      () =>
        q1(`select content c from prompt_bundles where id = ?`, bundle.id).c ===
        bBefore + bTyped,
      8000,
      'bundle saved',
    )
    check(!(await sawBar()), 'P12 bundle: no "agent changed" bar while typing')
    check(!!bDb, 'P12 bundle: DB has the typed text')

    // workspace general prompt
    const wBefore = proj().general_prompt
    await open(WS)
    const wTyped = await typeAcross(promptEd(), 'w')
    await page.mouse.click(5, 450)
    const wDb = await until(
      () => proj().general_prompt === wBefore + wTyped,
      8000,
      'workspace saved',
    )
    check(
      !(await sawBar()),
      'P12 workspace: no "agent changed" bar while typing',
    )
    check(!!wDb, `P12 workspace: DB has the typed text`)
    check(slowed > 0, `P12 saves were slowed (${slowed} POSTs)`)
    await page.unroute(/\/_serverFn\//, slowSaves)
  }

  // ── P10. session undo with one manually edited field ──
  {
    await open(WS)
    await ensureOpen()
    await page
      .locator('[data-scene-id] input')
      .first()
      .waitFor({ timeout: 10000 })
    const sc = (await railIds())[3]
    await fake('/__control', { vars: { reserveScene: sc } })
    const stepper = page.locator(`[data-scene-id="${sc}"] input`).first()
    await stepper.waitFor({ timeout: 8000 })
    const reserveBefore = await stepper.inputValue()
    await fake('/__control', { vars: { prompt: `session undo ${tag}` } })
    await freshSession()
    await go('[[s:w-prompt]] one', 'P10 w-prompt')
    await waitIdle2('P10 a')
    await fake('/__control', { vars: { reserveScene: sc } })
    await go('[[s:w-reserve]] two', 'P10 w-reserve')
    await waitIdle2('P10 b')
    const sid = await activeId()
    // the user edits the prompt by hand
    const ed = promptEd()
    await ed.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' by hand')
    await page.mouse.click(5, 450)
    await until(
      () => proj().general_prompt.endsWith(' by hand'),
      5000,
      'manual save',
    )
    await send('/undo')
    await page
      .locator('[data-agent-undo-all]')
      .getByRole('button', { name: 'Undo all' })
      .click()
    const notice = await until(
      () =>
        itemsOf(sid).find(
          (i) => i.kind === 'notice' && i.payload.code === 'undo',
        ),
      8000,
      'undo notice',
    )
    const res = notice?.payload.undo ?? []
    check(
      res.some((o) => o.result === 'skip-changed') &&
        res.some((o) => o.result === 'undone'),
      `P10 session undo: undone + one skipped (${res.map((o) => o.result).join(',')})`,
    )
    check(
      proj().general_prompt.endsWith(' by hand'),
      'P10 the hand-edited prompt is kept',
    )
    check(
      !!(await until(
        async () => (await stepper.inputValue()) === reserveBefore,
        5000,
        'reserve restored',
      )),
      `P10 reserve restored (${reserveBefore})`,
    )
    check(/skipped 1/.test(await toastText()), 'P10 toast reports the skip')
  }

  // ── P7b. no app tab: quick/reserve tools fail with no-tab ──
  {
    const ctx = page.context()
    await ctx.route('**/api/agent/client**', (r) => r.abort())
    await open(WS)
    await ensureOpen()
    await sleep(1500)
    await freshSession()
    await go('[[s:w-reserve]] with no tab', 'P7b w-reserve no tab')
    await waitIdle2('P7b done')
    const sid = await activeId()
    const it = itemsByTool(sid, 'set_reserve_counts')[0]
    check(
      it?.payload.errorCode === 'no-tab',
      `P7b no tab → ToolError no-tab (${it?.payload.errorCode})`,
    )
    const row = await toolRow('set_reserve_counts')
    check(
      /No open app tab/.test(await row.innerText().catch(() => '')) ||
        /No open app tab/.test(await (await details(row)).innerText()),
      'P7b row shows the localized no-tab text',
    )
    await ctx.unroute('**/api/agent/client**')
  }
  await page.context().close()

  // ── P11. mobile 390: mode picker + reachable card buttons ──
  {
    page = await newPage(390, 844)
    await open(WS)
    await shortcut()
    await page.locator('[data-agent-sheet]').waitFor({ timeout: 5000 })
    await sleep(600)
    await send('/new')
    await sleep(300)
    await modeBtn().click()
    await page.locator('[data-agent-mode-option="confirm-all"]').click()
    await sleep(300)
    check(
      (await modeBtn().getAttribute('data-agent-mode')) === 'confirm-all',
      'P11 mode picker works at 390',
    )
    await fake('/__control', { vars: { prompt: `mobile ${tag}` } })
    await go('[[s:w-prompt]] mobile', 'P11 w-prompt')
    const ap = card().first().locator('[data-agent-approve]')
    const rj = card().first().locator('[data-agent-reject]')
    const bx = await ap.boundingBox()
    const by = await rj.boundingBox()
    check(
      bx &&
        by &&
        bx.x >= 0 &&
        bx.x + bx.width <= 390 &&
        bx.y + bx.height <= 844 &&
        by.x >= 0,
      'P11 approval buttons fit the 390 screen',
    )
    await shot('p2-mobile-card')
    await ap.click()
    await waitIdle2('P11 approved')
    check(
      proj().general_prompt === `mobile ${tag}`,
      'P11 approve works on mobile',
    )
    await page.context().close()
  }
  check(
    q1(
      `select count(*) c from agent_items where status in ('running','awaiting','waiting')`,
    ).c === 0,
    'P DB: nothing left running/awaiting',
  )
}

// ══════════════════════ 12. mobile 390 ══════════════════════
if (ONLY === '' || ONLY === 'mobile') {
  page = await newPage(390, 844)
  await open(`/workspace/${scene.pid}?scene=${scene.sid}`)
  await shortcut()
  const sheet = page.locator('[data-agent-sheet]')
  check(
    await sheet
      .waitFor({ timeout: 5000 })
      .then(() => true)
      .catch(() => false),
    '12 shortcut opens the bottom sheet at 390',
  )
  check((await win().count()) === 0, '12 no floating window on mobile')
  await sleep(800)
  {
    // toolbar row: 📎 · model · effort · mode · ring/send on one line, compact
    const boxes = await Promise.all(
      [
        '[data-agent-attach]',
        '[data-agent-model]',
        '[data-agent-effort]',
        '[data-agent-mode]',
        '[data-agent-send]',
      ].map((s) => root().locator(s).boundingBox()),
    )
    const mids = boxes.map((b) => (b ? b.y + b.height / 2 : -1))
    check(
      boxes.every(Boolean) && mids.every((m) => Math.abs(m - mids[0]) < 4),
      `12 toolbar on one row at 390 (${mids.map(Math.round).join(',')})`,
    )
    check(
      boxes.every((b) => b && b.x + b.width <= 390),
      '12 toolbar fits the sheet width',
    )
    check(
      (await root().locator('[data-agent-effort] span').first().innerText()) !==
        '' &&
        !(await root().locator('[data-agent-effort]').innerText()).includes(
          'effort:',
        ),
      '12 effort shows the compact label',
    )
    await shot('mobile-toolbar')
  }
  await turn('[[s:tools]] mobile check', 'mobile tools turn')
  const mg = root().locator('[data-agent-row="group"]').last()
  await mg.locator('[role="button"]').first().click()
  const mrow = mg.locator('[data-agent-tool="get_project"]')
  await mrow.waitFor({ timeout: 3000 })
  await mrow.locator('[role="button"]').first().click()
  const dsheet = page.locator('[data-agent-details-sheet]')
  check(
    await dsheet
      .waitFor({ timeout: 3000 })
      .then(() => true)
      .catch(() => false),
    '12 tapping a row opens the details sheet',
  )
  await shot('mobile-details')
  await page.keyboard.press('Escape')
  await sleep(400)
  await shot('mobile-sheet')
  await page.keyboard.press('Escape')
  await sleep(400)
  // sidebar entry on mobile
  await page.locator('[data-sidebar="trigger"]').first().click()
  await page.locator('[data-agent-sidebar-button]').click()
  check(
    await sheet
      .waitFor({ timeout: 4000 })
      .then(() => true)
      .catch(() => false),
    '12 sidebar entry opens the sheet',
  )
  await page.context().close()
}

await browser.close()
db.close()
check(consoleErrors === 0, `no console errors (${consoleErrors})`)
console.log(failures ? `\n${failures} FAILED` : '\nALL PASS')
process.exit(failures ? 1 : 0)
