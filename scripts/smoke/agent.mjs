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
  await shortcut(pg)
  await root(pg).waitFor({ timeout: 5000 })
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

// ══════════════════════ 12. mobile 390 ══════════════════════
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

await browser.close()
db.close()
check(consoleErrors === 0, `no console errors (${consoleErrors})`)
console.log(failures ? `\n${failures} FAILED` : '\nALL PASS')
process.exit(failures ? 1 : 0)
