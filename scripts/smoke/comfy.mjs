// ComfyUI engine smoke against a NAI_MOCK server + the fake ComfyUI
// (scripts/smoke/fake-comfy.mjs), with REAL writes to the throwaway data.
//
// Covers spec §4.5 + review focus 1/3/5 + the Task 5 review list:
//   settings: wrong folder error, parent folder normalised, address + connection,
//     87 node install (copied into the fixture copy's custom_nodes), workflow
//     browser (has87 chips), registration: OK / no extra.studio87 ("ComfyUI에서
//     열어 저장해 주세요", no force button) / no 87 nodes / missing LoRA value
//     (force) and the status badges
//   workspace: engine ComfyUI → workflow → unwired pin dimmed → Fixed character →
//     2 scenes × 2 runs → DB metadata (engine, comfy.workflowName, sentPrompts,
//     characters JSON positions) == the /prompt bodies; KSampler #8 (randomize,
//     not wired to the 87 seed) gets a different seed each run
//   Quick Generate: NAI → SD prompt conversion, unset values send the Params
//     defaults, one run returning 2 images → 2 rows (_0/_1), completedCount 1
//   image detail: "ComfyUI · <name>" + control values
//   failures: ComfyUI down at Generate → queued → banner "ComfyUI에 연결할 수
//     없어요" → back up → Retry completes; node_errors → banner text → file
//     re-saved (fixed) → Retry uses the new api + "최신 워크플로로 다시 시도";
//     Retry while the workflow is not ready → stays failed, readable reason;
//     missing LoRA = warning only (registers without force, amber badge,
//     Generate allowed) → 2-scene Generate fails on scene 1 → fixed save →
//     Resume → BOTH scenes run the new save (pending job refreshed too);
//     stopped / removed from ComfyUI's own UI → readable failures + Retry
//   reinstall of the 87 nodes removes stale files; extra_pnginfo.workflow sent
//   pause / cancel while a ComfyUI run is in flight → /interrupt, no image rows,
//     pending / cancelled, no error banner
//   sync: rename/move → list name updated, generation continues; delete →
//     "파일 없음", Generate blocked; restore → back to normal
//   screenshots 1440 + 390: settings ComfyUI card, Params tab
//
// REFUSES to run unless the server shows the MOCK badge, its queue is idle and
// FAKE_COMFY answers as the fake (version contains "fake"); it never talks to a
// real ComfyUI. The fixture folder is copied to a temp folder first.
//
// Usage (throwaway data, from the repo root):
//   runtime/node/node.exe scripts/demo/seed.mjs --out demo-mock
//   NAI_MOCK=1 NAI_MOCK_DELAY_MS=1500 STUDIO_DATA_DIR=<repo>/demo-mock/data \
//     runtime/node/node.exe node_modules/vite/bin/vite.js dev --port 3100 --strictPort
//   runtime/node/node.exe scripts/smoke/fake-comfy.mjs --port 8199
//   PW_CORE=<playwright-core> runtime/node/node.exe scripts/smoke/comfy.mjs \
//     http://127.0.0.1:3100 demo-mock/data/studio.db
//
// Args / env:
//   argv[2] / SMOKE_BASE   server URL (default http://localhost:3001)
//   argv[3] / SMOKE_DB     studio.db of that server (default demo/data/studio.db)
//   FAKE_COMFY             fake ComfyUI URL (default http://127.0.0.1:8199)
//   COMFY_FIXTURE_DIR      where the fixture folder is copied (default: a new
//                          temp folder); the source is scripts/smoke/fixtures/comfy
//   PW_CORE, CHROME, SMOKE_OUT  as in queue.mjs
//   SMOKE_PROJECT          workspace project (default: first with 2 characters)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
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

// ── fake ComfyUI ──
if (/:8188\b/.test(FAKE)) refuse('FAKE_COMFY points at port 8188 (real ComfyUI)')
const fakeState = async () => (await fetch(`${FAKE}/__state`)).json()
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
  const s = await fakeState()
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
/** Fake log entries (prompt / interrupt / queue) */
const fakeEntries = () =>
  fs
    .readFileSync(fakeLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
const acceptedPrompts = () =>
  fakeEntries().filter((e) => e.type === 'prompt' && !e.rejected)

// ── fixture copy ──
const FIXTURE_SRC = path.join(here, 'fixtures/comfy')
const WORK =
  process.env.COMFY_FIXTURE_DIR ??
  fs.mkdtempSync(path.join(os.tmpdir(), '87studio-comfy-fixture-'))
fs.rmSync(WORK, { recursive: true, force: true })
fs.cpSync(FIXTURE_SRC, WORK, { recursive: true })
const COMFY_DIR = path.join(WORK, 'ComfyUI')
const WF_DIR = path.join(COMFY_DIR, 'user/default/workflows')
const wfFile = (rel) => path.join(WF_DIR, rel)
const readWf = (rel) => JSON.parse(fs.readFileSync(wfFile(rel), 'utf8'))
const writeWf = (rel, obj) => {
  fs.mkdirSync(path.dirname(wfFile(rel)), { recursive: true })
  fs.writeFileSync(wfFile(rel), JSON.stringify(obj))
}
const ORIGINAL_OK = readWf('정상.json')
/** A copy "re-saved in ComfyUI": the change in graph + api, new fingerprint. */
function resaved(wf, mutate) {
  const w = structuredClone(wf)
  mutate(w)
  w.extra.studio87.fingerprint = fingerprintGraph(w)
  return w
}
/** Same change but saved without the extension: api/fingerprint stale. */
function savedWithoutExtension(wf, mutate) {
  const w = structuredClone(wf)
  mutate(w)
  return w
}
const setKSampler8Steps = (steps) => (w) => {
  w.nodes.find((n) => n.id === 8).widgets_values[2] = steps
  if (w.extra.studio87) w.extra.studio87.api['8'].inputs.steps = steps
}
console.log(`fixture copy: ${COMFY_DIR}`)

// ── DB (read-only) ──
if (!fs.existsSync(DB_PATH)) refuse(`DB not found: ${DB_PATH}`)
const db = new Database(DB_PATH, { readonly: true, fileMustExist: true })
const q = (sql, ...a) => db.prepare(sql).all(...a)
const q1 = (sql, ...a) => db.prepare(sql).get(...a)
const idle = () =>
  q1(
    `select count(*) c from generation_jobs where status in ('pending','running')`,
  ).c === 0
const setting = (k) => q1('select value from settings where key = ?', k)?.value
const json = (s) => {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}
const logicalToDisk = (p) => path.join(DATA_ROOT, p.replace(/^\.?\/?data\//, ''))
const imagesOfJob = (jobId) =>
  q('select * from generated_images where job_id = ? order by id', jobId)
const jobsOfBatch = (batchId) =>
  q('select * from generation_jobs where batch_id = ? order by queue_order, id', batchId)

// ── browser ──
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
})
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await ctx.addInitScript(() => {
  try {
    localStorage.setItem('87studio-locale', 'ko')
  } catch {}
})
const page = await ctx.newPage()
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
watch(page)
const shot = async (name, pg = page) => {
  const file = path.join(OUT, `comfy-${name}.png`)
  await pg.screenshot({ path: file })
  console.log(`  shot ${file}`)
}
async function open(route, pg = page) {
  // same URL + #hash would only scroll (no reload, no re-check)
  if (pg.url() === BASE + route) await pg.goto('about:blank')
  await pg.goto(BASE + route, { waitUntil: 'load' })
  // the agent client channel (SSE) never lets the network go idle
  await pg.waitForTimeout(800)
  // onboarding welcome on a fresh seed; skipping it is stored server-side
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
const toastText = () =>
  page
    .locator('[data-sonner-toast]')
    .allInnerTexts()
    .then((a) => a.join(' | '))
// removing sonner's DOM can crash React on the next toast: wait them out
const waitNoToasts = () =>
  until(
    async () => (await page.locator('[data-sonner-toast]').count()) === 0,
    20000,
    'toasts gone',
  )
const clearToasts = () =>
  page.evaluate(() =>
    document.querySelectorAll('[data-sonner-toast]').forEach((t) => t.remove()),
  )

// ── 0. preflight ──
await open('/')
const badge = await page
  .locator('[data-testid="mock-badge"]')
  .first()
  .waitFor({ timeout: 15000 })
  .then(() => true)
  .catch(() => false)
if (!badge) refuse(`${BASE} does not show the MOCK badge (NAI_MOCK=1)`)
if (!idle()) refuse('the queue of that DB is not idle')
check(true, 'preflight: MOCK badge, idle queue, fake ComfyUI reachable')
const base = {
  batch: q1('select coalesce(max(id),0) m from generation_batches').m,
  image: q1('select coalesce(max(id),0) m from generated_images').m,
}

// ── 1. settings › ComfyUI ──
await open('/settings#settings-comfyui')
const card = page.locator('[data-comfy-card]')
await card.waitFor({ timeout: 15000 })
await card.scrollIntoViewIfNeeded()
const dirInput = page.getByTestId('comfy-dir-input')
const urlInput = page.getByTestId('comfy-url-input')
async function fillAndCommit(input, value) {
  await input.click()
  await input.fill(value)
  await input.press('Enter')
  await sleep(600)
}
// a folder without main.py
await fillAndCommit(dirInput, path.join(COMFY_DIR, 'custom_nodes'))
check(
  /ComfyUI 폴더가 아니에요/.test(
    (await page
      .locator('[data-comfy-dir-error]')
      .innerText({ timeout: 5000 })
      .catch(() => '')) ?? '',
  ),
  'settings: wrong folder → "ComfyUI 폴더가 아니에요 (main.py를 찾지 못함)"',
)
check(!setting('comfy_dir'), 'settings: wrong folder not saved')
// the parent folder (portable layout) is normalised to …/ComfyUI
await fillAndCommit(dirInput, WORK)
check(
  !!(await until(
    () => path.resolve(setting('comfy_dir') ?? '') === path.resolve(COMFY_DIR),
    5000,
    'comfy_dir saved',
  )),
  `settings: parent folder normalised to ${setting('comfy_dir')}`,
)
check(
  path.resolve(await dirInput.inputValue()) === path.resolve(COMFY_DIR),
  'settings: folder field shows the normalised path',
)
await fillAndCommit(urlInput, 'ftp://nope')
check(
  (await card.innerText()).includes('http:// 또는 https:// 주소를 입력해 주세요'),
  'settings: bad address → inline error',
)
await fillAndCommit(urlInput, FAKE)
check(
  !!(await until(() => setting('comfy_url') === FAKE, 5000, 'comfy_url saved')),
  'settings: address saved',
)
const conn = page.getByTestId('comfy-conn')
check(
  !!(await until(
    async () => (await conn.getAttribute('data-connected')) === '1',
    10000,
    'connected',
  )),
  `settings: connection dot "${(await conn.innerText()).trim()}"`,
)
check(
  /0\.47\.0-fake/.test(await conn.innerText()),
  'settings: shows the ComfyUI version',
)
// 87 nodes install → copied into the fixture copy's custom_nodes
const installBtn = page.getByTestId('comfy-nodes-install')
check(
  /설치 안 됨/.test(await card.locator('[data-comfy-nodes-state]').innerText()),
  'settings: 87 nodes "설치 안 됨"',
)
await installBtn.click()
const installed = await until(
  () =>
    fs.existsSync(path.join(COMFY_DIR, 'custom_nodes/ComfyUI-87studio/__init__.py')) &&
    fs.existsSync(path.join(COMFY_DIR, 'custom_nodes/ComfyUI-87studio/web/studio87.js')),
  10000,
  'node pack copied',
)
check(!!installed, 'settings: install copied the node pack into custom_nodes')
check(
  !!(await until(
    async () => /설치했어요\. ComfyUI를 재시작해 주세요\./.test(await toastText()),
    5000,
    'install toast',
  )),
  'settings: toast "설치했어요. ComfyUI를 재시작해 주세요."',
)
check(
  !!(await until(
    async () =>
      /설치됨 v2/.test(await card.locator('[data-comfy-nodes-state]').innerText()),
    8000,
    'installed v2',
  )),
  'settings: 87 nodes "설치됨 v2" (fake /object_info has the nodes)',
)
// reinstall replaces the folder: a file not in the pack doesn't linger
const NODES_DEST = path.join(COMFY_DIR, 'custom_nodes/ComfyUI-87studio')
const stale = path.join(NODES_DEST, 'web/stale-old.js')
fs.writeFileSync(stale, '// left over from an older pack')
fs.writeFileSync(path.join(COMFY_DIR, 'custom_nodes/other-pack.txt'), 'keep')
await waitNoToasts()
await installBtn.click()
check(
  !!(await until(
    async () => /설치했어요/.test(await toastText()) && !fs.existsSync(stale),
    10000,
    'reinstall',
  )) &&
    fs.existsSync(path.join(NODES_DEST, 'web/studio87.js')) &&
    fs.existsSync(path.join(COMFY_DIR, 'custom_nodes/other-pack.txt')),
  'settings: reinstall removes stale files of the old pack (other custom_nodes untouched)',
)

// workflow browser + registration
async function openBrowser() {
  await page.getByTestId('comfy-wf-register').click()
  const dlg = page.getByTestId('comfy-wf-browser')
  await dlg.waitFor({ timeout: 8000 })
  await dlg.locator('[data-testid="comfy-wf-file"]').first().waitFor({ timeout: 8000 })
  return dlg
}
const fileBtn = (dlg, rel) => dlg.locator(`[data-testid="comfy-wf-file"][data-path="${rel}"]`)
let dlg = await openBrowser()
check(
  (await dlg.locator('[data-testid="comfy-wf-file"]').count()) === 4,
  'browser: lists the 4 fixture workflows',
)
check(
  (await fileBtn(dlg, '정상.json').getAttribute('data-has87')) === '1' &&
    (await fileBtn(dlg, '87없음.json').getAttribute('data-has87')) === '0' &&
    (await fileBtn(dlg, '저장필요.json').getAttribute('data-has87')) === '1',
  'browser: has87 chips (정상 yes / 87없음 no / 저장필요 yes)',
)
await shot('browser-1440')
// (g) saved before the extension: "ComfyUI에서 열어 저장해 주세요", no force
await fileBtn(dlg, '저장필요.json').click()
const problem = dlg.locator('[data-comfy-register-problem]')
await problem.waitFor({ timeout: 8000 })
check(
  (await problem.getAttribute('data-comfy-register-problem')) === 'noId' &&
    (await problem.innerText()).includes('ComfyUI에서 열어 저장해 주세요'),
  '(g) no extra.studio87 → "ComfyUI에서 열어 저장해 주세요"',
)
check(
  (await dlg.locator('[data-comfy-force]').count()) === 0,
  '(g) no "그래도 등록" button for a file without extra.studio87',
)
await shot('browser-noid-1440')
// no 87 nodes at all: the reason is the missing node, not "save again"
await fileBtn(dlg, '87없음.json').click()
await sleep(800)
const no87Text = await problem.innerText()
check(
  no87Text.includes('87 입력 노드 없음'),
  `register 87없음: reason "87 입력 노드 없음" shown (${no87Text.replace(/\n/g, ' / ').slice(0, 120)})`,
)
check(
  (await dlg.locator('[data-comfy-force]').count()) === 0,
  'register 87없음: no force button (no id to track)',
)
// missing LoRA value → a warning only: registered right away (no force),
// the warning listed in the register toast
await waitNoToasts()
await fileBtn(dlg, '없는값.json').click()
await dlg.waitFor({ state: 'hidden', timeout: 8000 })
check(
  !!q1(`select id from comfy_workflows where path = '없는값.json'`),
  'register 없는값: registered without "그래도 등록" (missing value = warning)',
)
const warnToast = await until(
  async () => {
    const t = await toastText()
    return /없는값.*등록했어요/.test(t) && t
  },
  6000,
  'warning toast',
)
check(
  !!warnToast &&
    warnToast.includes('없는 값: LoraLoader #3 lora_name = missing_lora.safetensors') &&
    warnToast.includes('생성은 할 수 있어요'),
  'register 없는값: toast lists "없는 값: LoraLoader #3 lora_name = missing_lora.safetensors" + not-blocking hint',
)
dlg = await openBrowser()
await fileBtn(dlg, '정상.json').click()
await dlg.waitFor({ state: 'hidden', timeout: 8000 })
const okRow = q1(`select * from comfy_workflows where path = '정상.json'`)
check(
  !!okRow && okRow.name === '정상' && okRow.uid === ORIGINAL_OK.extra.studio87.id,
  `register 정상: row (name "${okRow?.name}", uid from extra.studio87.id)`,
)
check(
  /정상.*등록했어요/.test(await toastText()) &&
    (await toastText()).includes('87 시드에 연결 안 된 시드 1개'),
  'register 정상: toast + uncontrolled-seed info line',
)
const WF_ID = okRow?.id
const rowOf = (id) => page.locator(`[data-testid="comfy-wf-row"][data-workflow-id="${id}"]`)
const statusOf = (id) => rowOf(id).locator('[data-testid="comfy-wf-status"]').first()
await until(async () => (await rowOf(WF_ID).count()) === 1, 8000, 'row listed')
check(
  (await statusOf(WF_ID).getAttribute('data-status')) === 'ok' &&
    (await statusOf(WF_ID).innerText()).includes('정상'),
  'list: 정상 → ✓ 정상',
)
const badId = q1(`select id from comfy_workflows where path = '없는값.json'`)?.id
check(
  (await statusOf(badId).getAttribute('data-status')) === 'ok' &&
    (await statusOf(badId).getAttribute('data-warn')) === '' &&
    (await statusOf(badId).innerText()).includes('경고: 없는 값') &&
    (await rowOf(badId).locator('[data-comfy-warn]').count()) === 1,
  'list: 없는값 → amber "경고: 없는 값" (status ok) + warning list with hint',
)
await card.scrollIntoViewIfNeeded()
await shot('settings-1440')

// ── 2. workspace: engine, workflow, unwired pin, Fixed character, 2 × 2 ──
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
console.log(`workspace project ${projectId}`)
await open(`/workspace/${projectId}`)
const tabs = page.getByRole('tab')
await tabs.nth(3).click() // Params
const engineSeg = page.getByTestId('engine-seg')
await engineSeg.waitFor({ timeout: 10000 })
await engineSeg.locator('[data-segment="comfyui"]').click()
const wfSelect = page.getByTestId('comfy-workflow-select')
await wfSelect.waitFor({ timeout: 8000 })
check(
  (await page.getByTestId('generate-blocked-reason').innerText()).includes(
    'Params에서 ComfyUI 워크플로를 골라 주세요',
  ),
  'workspace: no workflow → Generate blocked with a reason',
)
await wfSelect.click()
await page.locator(`[role="option"][data-workflow-id="${WF_ID}"]`).click()
await until(
  () => json(q1('select parameters from projects where id = ?', projectId).parameters)?.comfyWorkflowId === WF_ID,
  6000,
  'workflow saved',
)
const params = json(q1('select parameters from projects where id = ?', projectId).parameters)
check(
  params.engine === 'comfyui' && params.comfyWorkflowId === WF_ID,
  'workspace: engine + workflow stored in project parameters',
)
check(
  (await page.locator('[data-testid="param-unused"]').count()) >= 1 &&
    (await page.locator('[data-testid="param-unused"][data-param="cfgRescale"]').count()) === 1,
  'workspace: unwired pin (cfg_rescale) dimmed with "이 워크플로에선 안 쓰임"',
)
check(
  (await page.getByTestId('generate-blocked-reason').count()) === 0,
  'workspace: Generate allowed with a ready workflow',
)
await shot('params-workspace-1440')
// character 1 → Fixed (positions go to the characters JSON)
await tabs.nth(1).click()
const posField = page.locator('[data-character-position]').first()
await posField.waitFor({ timeout: 10000 })
check(
  (await page.locator('[data-comfy-position-note]').count()) === 1,
  'chars: ComfyUI position note shown',
)
await posField.getByRole('radio', { name: '고정' }).click()
const c1pos = await until(
  () => json(q1('select position from characters where id = ?', chars[0].id).position),
  6000,
  'char 1 Fixed saved',
)
check(c1pos?.mode === 'fixed', `chars: character 1 Fixed (${JSON.stringify(c1pos)})`)
// 2 scenes × 2 runs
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
await setCounts([2, 2])
const wsGenerate = page.locator('[data-onboarding="generation-controls"] button').last()
check(
  /4개 생성/.test(await wsGenerate.innerText()),
  `workspace: footer reads "${(await wsGenerate.innerText()).trim()}"`,
)
const promptsBefore = acceptedPrompts().length
const beforeBatch = q1('select coalesce(max(id),0) m from generation_batches').m
await wsGenerate.click()
const W = await until(
  () => q1('select * from generation_batches where id > ?', beforeBatch),
  10000,
  'workspace batch created',
)
await until(
  () => W && jobsOfBatch(W.id).every((j) => j.status === 'completed'),
  60000,
  'workspace batch completed',
  500,
)
const wJobs = jobsOfBatch(W.id)
check(
  wJobs.length === 2 && wJobs.every((j) => j.status === 'completed' && j.completed_count === 2),
  `workspace: 2 jobs × 2 runs completed (${wJobs.map((j) => `${j.status}:${j.completed_count}`).join(', ')})`,
)
const snapOf = (job) => json(job.resolved_parameters)?.comfy
check(
  wJobs.every((j) => snapOf(j)?.workflowId === WF_ID && snapOf(j)?.api && snapOf(j)?.inputNodeId === '1'),
  'workspace: jobs carry the workflow snapshot (resolved_parameters.comfy)',
)
const wImages = q(
  `select g.* from generated_images g join generation_jobs j on j.id = g.job_id where j.batch_id = ? order by g.id`,
  W?.id ?? -1,
)
const wBodies = acceptedPrompts().slice(promptsBefore)
check(wImages.length === 4 && wBodies.length === 4, `workspace: 4 images, 4 /prompt bodies (${wImages.length}, ${wBodies.length})`)
const metas = wImages.map((g) => json(g.metadata))
check(
  metas.every(
    (m) => m.engine === 'comfyui' && m.comfy?.workflowName === '정상' && m.comfy?.workflowId === WF_ID,
  ),
  'DB: metadata.engine = comfyui, comfy.workflowName = 정상',
)
let bodyMatches = 0
for (const m of metas) {
  const b = wBodies.find((x) => x.promptId === m.comfy.promptId)?.body?.prompt
  const inp = b?.['1']?.inputs
  if (
    inp &&
    inp.prompt === m.comfy.sentPrompts.prompt &&
    inp.negative === m.comfy.sentPrompts.negative &&
    inp.characters === JSON.stringify(m.comfy.sentPrompts.characters) &&
    inp.seed === m.parameters.seed &&
    b['8'].inputs.seed === m.comfy.controlValues['8.seed']
  )
    bodyMatches++
}
check(bodyMatches === 4, `DB ↔ fake: sentPrompts/characters/seeds equal the /prompt bodies (${bodyMatches}/4)`)
check(
  wBodies.every((b) => {
    const wf = b.body.extra_data?.extra_pnginfo?.workflow
    return (
      Array.isArray(wf?.nodes) &&
      wf.nodes.length === ORIGINAL_OK.nodes.length &&
      wf.extra &&
      !('studio87' in wf.extra)
    )
  }),
  'extra_data.extra_pnginfo.workflow sent (saved graph without extra.studio87), like ComfyUI Run',
)
check(
  wImages.every((g, k) => g.seed === metas[k].parameters.seed),
  'seed pin wired: generated_images.seed = parameters.seed = the 87 seed',
)
const k8 = wBodies.map((b) => b.body.prompt['8'].inputs.seed)
check(
  new Set(k8).size === k8.length,
  `(a) KSampler #8 (randomize, not wired to the 87 seed) got a new seed each run: ${k8.join(', ')}`,
)
// characters JSON: Chars order; Fixed spec (default or the scene override)
// sent as is; the other character gets a coordinate too (not null)
let charsOk = 0
const sentPositions = []
for (const mt of metas) {
  const b = wBodies.find((x) => x.promptId === mt.comfy.promptId)?.body?.prompt
  const sent = json(b?.['1']?.inputs?.characters) ?? []
  const spec = mt.prompts.characterPrompts[0]?.position
  sentPositions.push(JSON.stringify(sent.map((c) => c.position)))
  if (
    sent.length === 2 &&
    sent.map((c) => c.name).join() === chars.map((c) => c.name).join() &&
    spec?.mode === 'fixed' &&
    Math.abs(sent[0].position?.x - spec.x) < 1e-6 &&
    Math.abs(sent[0].position?.y - spec.y) < 1e-6 &&
    sent[1].position !== null &&
    JSON.stringify(sent.map((c) => c.position)) ===
      JSON.stringify(mt.characterPositions?.centers)
  )
    charsOk++
}
check(
  charsOk === 4,
  `characters JSON: Chars order, Fixed position sent, other char gets a coordinate, = metadata centers (${charsOk}/4: ${sentPositions.join(' ')})`,
)
check(
  metas.some((mt) => mt.prompts.characterPrompts[0]?.position?.x === c1pos.x),
  'characters JSON: the Chars-tab Fixed default is used where the scene does not override',
)
check(
  metas.every((m) => m.characterPositions?.useCoords === true),
  'DB: metadata.characterPositions recorded (useCoords)',
)
const inp0 = wBodies[0]?.body.prompt['1'].inputs ?? {}
check(
  inp0.cfg === params.scale && inp0.steps === params.steps && inp0.width === params.width,
  `workspace: shared values sent (steps ${inp0.steps}, cfg ${inp0.cfg}, ${inp0.width}×${inp0.height})`,
)
check(
  inp0.sampler === 'euler' && inp0.scheduler === 'simple',
  'workspace: no ComfyUI sampler chosen → the workflow widget value is kept (no NAI name sent)',
)
check(
  wImages.every(
    (g) =>
      fs.existsSync(logicalToDisk(g.file_path)) &&
      fs.existsSync(logicalToDisk(g.thumbnail_path)) &&
      fs.readFileSync(logicalToDisk(g.file_path)).subarray(1, 4).toString() === 'PNG',
  ),
  'workspace: image files + thumbnails on disk',
)

// ── 3. Quick Generate ──
async function quick({ prompt = 'smoke comfy quick', count = 1, parameters = {} } = {}) {
  await open('/generate')
  await page.evaluate(
    ([p, c, params]) =>
      localStorage.setItem(
        '87studio-quick-generate',
        JSON.stringify({
          generalPrompt: p,
          negativePrompt: 'lowres, {bad anatomy}',
          characters: [],
          parameters: params,
          count: c,
        }),
      ),
    [prompt, count, { engine: 'comfyui', comfyWorkflowId: WF_ID, ...parameters }],
  )
  await page.reload({ waitUntil: 'load' })
  // the agent client channel (SSE) never lets the network go idle
  await page.waitForTimeout(800)
}
const quickBtn = () => page.getByRole('button', { name: /^\d+개 생성$/ }).first()
async function quickGenerate(label, opts) {
  await quick(opts)
  const btn = quickBtn()
  await btn.waitFor({ timeout: 15000 })
  await until(async () => await btn.isEnabled(), 8000, `${label}: Generate enabled`)
  const before = q1('select coalesce(max(id),0) m from generation_batches').m
  await btn.click()
  // batch and job rows are separate commits: wait until the job is visible
  const b = await until(
    () => {
      const row = q1('select * from generation_batches where id > ?', before)
      return row && jobsOfBatch(row.id).length > 0 ? row : null
    },
    10000,
    `${label}: batch created`,
  )
  return b ? jobsOfBatch(b.id)[0] : null
}
const jobRow = (id) => q1('select * from generation_jobs where id = ?', id)
const waitJob = (id, statuses, ms, label) =>
  until(() => statuses.includes(jobRow(id)?.status) && jobRow(id), ms, label, 300)

await ctl({ images: 2 })
let n0 = acceptedPrompts().length
const qj = await quickGenerate('quick 2-image run', {
  prompt: 'smoke comfy, {smile}, hatsune miku (cosplay), -1::bad hands::, 1.2::blue eyes::',
})
await waitJob(qj?.id, ['completed', 'failed'], 30000, 'quick job done')
const qImgs = imagesOfJob(qj?.id ?? -1)
check(jobRow(qj?.id)?.status === 'completed', 'quick: job completed')
check(
  qImgs.length === 2 && jobRow(qj.id).completed_count === 1 && jobRow(qj.id).total_count === 1,
  `(b) one run returning 2 images → 2 rows, completedCount 1 (${qImgs.length} rows, ${jobRow(qj?.id)?.completed_count}/${jobRow(qj?.id)?.total_count})`,
)
check(
  qImgs.length === 2 &&
    /_0\.png$/.test(qImgs[0].file_path) &&
    /_1\.png$/.test(qImgs[1].file_path) &&
    qImgs[0].file_path !== qImgs[1].file_path,
  `(b) unique filenames _0/_1 (${qImgs.map((g) => path.basename(g.file_path)).join(', ')})`,
)
const qBody = acceptedPrompts()[n0]?.body.prompt['1'].inputs ?? {}
const qMeta = json(qImgs[0]?.metadata) ?? {}
check(
  qBody.prompt === 'smoke comfy, (smile:1.05), hatsune miku \\(cosplay\\), (blue eyes:1.2)' &&
    qBody.negative === 'lowres, (bad anatomy:1.05)',
  `NAI → SD conversion sent: "${qBody.prompt}" / "${qBody.negative}"`,
)
check(
  qMeta.prompts?.generalPrompt?.includes('{smile}') &&
    qMeta.comfy?.sentPrompts?.prompt === qBody.prompt,
  'DB: metadata.prompts keep 87 syntax, comfy.sentPrompts = converted',
)
check(
  qBody.width === 832 && qBody.height === 1216 && qBody.steps === 28 && qBody.cfg === 5 && qBody.cfg_rescale === 0,
  `unset values send the Params defaults (${qBody.width}×${qBody.height}, steps ${qBody.steps}, cfg ${qBody.cfg}, rescale ${qBody.cfg_rescale})`,
)
check(
  qBody.sampler === 'euler' && qBody.scheduler === 'simple' && qBody.characters === '[]',
  'unset sampler/scheduler keep the widget; no characters → "[]"',
)
check(
  !('randomResolution' in (qMeta.parameters ?? {})) && !('model' in (qMeta.parameters ?? {})),
  'DB: comfy metadata.parameters has no NAI-only keys',
)
await ctl({ images: 1 })

// ── 4. (h) image detail ──
await open(`/gallery/${qImgs[0]?.id}`)
const engineLabel = page.getByTestId('image-engine').first()
await engineLabel.waitFor({ timeout: 10000 }).catch(() => {})
check(
  (await engineLabel.innerText().catch(() => '')).trim() === 'ComfyUI · 정상',
  `(h) image detail shows "${(await engineLabel.innerText().catch(() => '')).trim()}"`,
)
const cv = page.locator('[data-comfy-control-values]').first()
check(
  /노드 #8 seed/.test(await cv.innerText().catch(() => '')) &&
    (await cv.innerText().catch(() => '')).includes(String(qMeta.comfy?.controlValues?.['8.seed'])),
  '(h) image detail lists controlValues ("노드 #8 seed <value>")',
)
await shot('image-detail-1440')

// ── 5. (c) ComfyUI down at Generate → queued → banner → back up → Retry ──
const banner = page.locator('[data-queue-error]')
await ctl({ down: true })
const cj = await quickGenerate('offline')
check(!!cj, '(c) ComfyUI down: Generate still queued the job (file checks pass)')
await waitJob(cj?.id, ['failed'], 20000, 'offline job failed')
check(
  /ComfyUI에 연결할 수 없어요 \(http:\/\/127\.0\.0\.1:\d+\)/.test(jobRow(cj?.id)?.error_message ?? ''),
  `(c) job failed: "${jobRow(cj?.id)?.error_message}"`,
)
await open('/queue')
await banner.waitFor({ timeout: 10000 })
check(
  (await banner.innerText()).includes('ComfyUI에 연결할 수 없어요'),
  '(c) queue banner "ComfyUI에 연결할 수 없어요"',
)
await shot('queue-offline-1440')
await ctl({ down: false })
await banner.getByRole('button', { name: '재시도', exact: true }).click()
check(
  !!(await waitJob(cj?.id, ['completed'], 20000, 'offline job retried')),
  '(c) fake back up → Retry → job completed',
)
check(imagesOfJob(cj?.id ?? -1).length === 1, '(c) the retried run saved its image')
await until(async () => (await banner.count()) === 0, 6000, 'banner gone')

// ── 6. (d) node_errors → fix + re-save in ComfyUI → Retry uses the new api ──
await ctl({ failValidation: true })
const dj = await quickGenerate('validation failure')
await waitJob(dj?.id, ['failed'], 20000, 'validation job failed')
check(
  /노드 #3 LoraLoader: lora_name 'fake-missing\.safetensors' 없음/.test(jobRow(dj?.id)?.error_message ?? ''),
  `node_errors → "${jobRow(dj?.id)?.error_message}"`,
)
await open('/queue')
await banner.waitFor({ timeout: 10000 })
check(
  (await banner.innerText()).includes("노드 #3 LoraLoader: lora_name 'fake-missing.safetensors' 없음"),
  'queue banner shows the node error',
)
// the user fixes the workflow in ComfyUI and saves (Ctrl+S)
writeWf('정상.json', resaved(ORIGINAL_OK, setKSampler8Steps(21)))
await ctl({ failValidation: false })
n0 = acceptedPrompts().length
await clearToasts()
await banner.getByRole('button', { name: '재시도', exact: true }).click()
check(
  !!(await until(
    async () => (await toastText()).includes('최신 워크플로로 다시 시도했어요'),
    8000,
    'refreshed toast',
  )),
  '(d) Retry → toast "최신 워크플로로 다시 시도했어요"',
)
check(
  !!(await waitJob(dj?.id, ['completed'], 20000, 'fixed job completed')),
  '(d) job completed after the fix',
)
check(
  acceptedPrompts()[n0]?.body.prompt['8'].inputs.steps === 21,
  `(d) request body uses the re-saved api (KSampler #8 steps ${acceptedPrompts()[n0]?.body.prompt['8'].inputs.steps})`,
)
check(
  snapOf(jobRow(dj?.id))?.api?.['8']?.inputs?.steps === 21,
  '(d) job snapshot replaced with the latest save',
)

// ── 7. (e) Retry while the workflow is not ready → stays failed, readable ──
await ctl({ failValidation: true })
const ej = await quickGenerate('not-ready retry')
await waitJob(ej?.id, ['failed'], 20000, 'job failed')
// saved without the extension (e.g. extension disabled): stale api
const fixedOk = readWf('정상.json')
writeWf('정상.json', savedWithoutExtension(fixedOk, setKSampler8Steps(25)))
await ctl({ failValidation: false })
await open('/queue')
await banner.waitFor({ timeout: 10000 })
await clearToasts()
const eCount = acceptedPrompts().length
await banner.getByRole('button', { name: '재시도', exact: true }).click()
await sleep(2500)
const eErr = jobRow(ej?.id)?.error_message ?? ''
check(jobRow(ej?.id)?.status === 'failed', '(e) Retry with a stale save → job stays failed')
check(acceptedPrompts().length === eCount, '(e) nothing was sent to ComfyUI')
const eBanner = await banner.innerText().catch(() => '')
check(
  eBanner.includes('워크플로를 실행할 수 없어요') &&
    eBanner.includes('ComfyUI에서 열어 저장해 주세요') &&
    !/COMFY_WORKFLOW_NOT_READY|\{|\[/.test(eBanner),
  `(e) banner shows the readable reason: "${eErr}"`,
)
await shot('queue-not-ready-1440')
// save again with the extension → Retry runs
writeWf('정상.json', fixedOk)
await banner.getByRole('button', { name: '재시도', exact: true }).click()
check(
  !!(await waitJob(ej?.id, ['completed'], 20000, 'job completed after re-save')),
  '(e) after saving in ComfyUI again, Retry completes',
)

// ── 7b. Retry/Resume also refreshes the pending jobs of the same Generate ──
// A missing LoRA is only a warning now: Generate is allowed, ComfyUI's
// /prompt validation rejects scene 1; scene 2 waits (pending) with the same
// snapshot. After fixing + saving in ComfyUI, Retry must move BOTH jobs to
// the new save (scene 2 would otherwise fail again with the fixed error).
const LORA_OK = ORIGINAL_OK.extra.studio87.api['3'].inputs.lora_name
const setLora = (name) => (w) => {
  w.nodes.find((n) => n.id === 3).widgets_values[0] = name
  w.extra.studio87.api['3'].inputs.lora_name = name
}
writeWf('정상.json', resaved(fixedOk, setLora('missing_lora.safetensors')))
await open('/settings#settings-comfyui')
check(
  !!(await until(
    async () =>
      (await statusOf(WF_ID).getAttribute('data-status')) === 'ok' &&
      (await statusOf(WF_ID).getAttribute('data-warn')) === '',
    10000,
    'warn badge',
  )),
  '7b: missing LoRA in the selected workflow → "경고" badge, status ok',
)
await open(`/workspace/${projectId}`)
await page.getByRole('tab').nth(3).click()
await page.getByTestId('engine-seg').waitFor({ timeout: 10000 })
check(
  (await page.locator('[data-comfy-selected-status][data-warn]').count()) === 1 &&
    (await page.locator('[data-comfy-warn]').count()) === 1 &&
    (await page.getByTestId('generate-blocked-reason').count()) === 0,
  '7b: Params shows the warning (amber + hint) and Generate stays allowed',
)
await setCounts([1, 1])
const pBefore = q1('select coalesce(max(id),0) m from generation_batches').m
n0 = acceptedPrompts().length
await wsGenerate.click()
const PB = await until(
  () => q1('select * from generation_batches where id > ?', pBefore),
  10000,
  '7b batch created',
)
const pJobs = () => jobsOfBatch(PB?.id ?? -1)
await until(() => pJobs()[0]?.status === 'failed', 20000, '7b scene 1 failed', 300)
check(
  pJobs().length === 2 &&
    pJobs()[0].status === 'failed' &&
    pJobs()[1].status === 'pending' &&
    /노드 #3 LoraLoader: lora_name 'missing_lora\.safetensors' 없음/.test(
      pJobs()[0].error_message ?? '',
    ),
  `7b: ComfyUI validation rejected scene 1 ("${pJobs()[0]?.error_message}"), scene 2 pending`,
)
// fixed in ComfyUI: original LoRA back + steps 23, saved
writeWf('정상.json', resaved(fixedOk, (w) => {
  setLora(LORA_OK)(w)
  setKSampler8Steps(23)(w)
}))
n0 = acceptedPrompts().length
await open('/queue')
await banner.waitFor({ timeout: 10000 })
await waitNoToasts()
await banner.getByRole('button', { name: '재시도', exact: true }).click()
check(
  !!(await until(
    async () => (await toastText()).includes('최신 워크플로로 다시 시도했어요'),
    8000,
    '7b refreshed toast',
  )),
  '7b: Resume → "최신 워크플로로 다시 시도했어요"',
)
await until(
  () => pJobs().every((j) => j.status === 'completed'),
  30000,
  '7b both scenes completed',
  300,
)
const pBodies = acceptedPrompts().slice(n0)
check(
  pJobs().every((j) => j.status === 'completed'),
  `7b: both scenes completed (${pJobs().map((j) => j.status).join(', ')})`,
)
check(
  pBodies.length === 2 &&
    pBodies.every(
      (b) =>
        b.body.prompt['8'].inputs.steps === 23 &&
        b.body.prompt['3'].inputs.lora_name === LORA_OK,
    ),
  `7b: both requests used the new save (steps ${pBodies.map((b) => b.body.prompt['8'].inputs.steps).join(', ')})`,
)
check(
  pJobs().every((j) => snapOf(j)?.api?.['8']?.inputs?.steps === 23),
  '7b: the pending scene-2 job snapshot was replaced too',
)

// ── 7c. stopped / removed from ComfyUI's own UI → readable failure ──
await ctl({ historyDelayMs: 60000 })
n0 = acceptedPrompts().length
const ij = await quickGenerate('interrupted in ComfyUI')
await until(() => acceptedPrompts().length > n0, 10000, 'run in flight')
await sleep(1200)
await ctl({ interruptExternal: true })
await waitJob(ij?.id, ['failed'], 15000, 'interrupted job failed')
check(
  jobRow(ij?.id)?.error_message === 'ComfyUI에서 실행이 중단됐어요',
  `7c: interrupted in ComfyUI → job failed "${jobRow(ij?.id)?.error_message}"`,
)
await open('/queue')
await banner.waitFor({ timeout: 10000 })
check(
  (await banner.innerText()).includes('ComfyUI에서 실행이 중단됐어요'),
  '7c: queue banner "ComfyUI에서 실행이 중단됐어요"',
)
await ctl({ historyDelayMs: 0 })
await banner.getByRole('button', { name: '재시도', exact: true }).click()
check(
  !!(await waitJob(ij?.id, ['completed'], 20000, 'interrupted job retried')),
  '7c: Retry after an interruption completes',
)
await ctl({ historyDelayMs: 60000 })
n0 = acceptedPrompts().length
const vj = await quickGenerate('removed from the ComfyUI queue')
await until(() => acceptedPrompts().length > n0, 10000, 'run in flight')
await ctl({ vanish: true })
await waitJob(vj?.id, ['failed'], 30000, 'vanished job failed')
check(
  jobRow(vj?.id)?.error_message ===
    'ComfyUI 대기열에서 이 작업이 사라졌어요 (ComfyUI에서 지운 것 같아요)',
  `7c: removed from ComfyUI's queue → job failed "${jobRow(vj?.id)?.error_message}"`,
)
await open('/queue')
await banner.waitFor({ timeout: 10000 })
check(
  (await banner.innerText()).includes('ComfyUI 대기열에서 이 작업이 사라졌어요'),
  '7c: queue banner "대기열에서 이 작업이 사라졌어요"',
)
await ctl({ historyDelayMs: 0 })
await banner.getByRole('button', { name: '재시도', exact: true }).click()
check(
  !!(await waitJob(vj?.id, ['completed'], 20000, 'vanished job retried')),
  '7c: Retry after the removal completes',
)
await until(() => idle(), 10000, 'idle after 7c')

// ── 8. (f) pause / cancel while a ComfyUI run is in flight ──
await ctl({ historyDelayMs: 60000 })
let interrupts = (await fakeState()).interrupts
n0 = acceptedPrompts().length
const pj = await quickGenerate('pause in flight', { count: 2 })
await until(() => acceptedPrompts().length > n0, 10000, 'run in flight')
await open('/queue')
await page.locator('[data-queue-pause]').click()
check(
  !!(await until(async () => (await fakeState()).interrupts > interrupts, 8000, 'interrupt on pause')),
  '(f) pause → fake received /interrupt',
)
const lastInterrupt = fakeEntries().filter((e) => e.type === 'interrupt').at(-1)
check(
  lastInterrupt?.body?.prompt_id === acceptedPrompts().at(-1)?.promptId,
  '(f) /interrupt names the running prompt_id',
)
check(
  !!(await waitJob(pj?.id, ['pending'], 8000, 'paused job pending')),
  '(f) paused job back to pending',
)
check(
  imagesOfJob(pj?.id ?? -1).length === 0 && jobRow(pj?.id)?.completed_count === 0,
  '(f) interrupted run wrote no image rows, completedCount unchanged',
)
await sleep(1500)
check((await banner.count()) === 0, '(f) pause: no error banner')
await ctl({ historyDelayMs: 0 })
await page.locator('[data-queue-resume]').click()
check(
  !!(await waitJob(pj?.id, ['completed'], 20000, 'resumed job completed')),
  '(f) resume → the job runs from that image and completes',
)
check(imagesOfJob(pj?.id ?? -1).length === 2, '(f) 2 images after resume')
// cancel the running batch
await ctl({ historyDelayMs: 60000 })
interrupts = (await fakeState()).interrupts
n0 = acceptedPrompts().length
const kj = await quickGenerate('cancel in flight', { count: 2 })
await until(() => acceptedPrompts().length > n0, 10000, 'run in flight')
await open('/queue')
const nowCard = page.locator('[data-now-generating]')
await nowCard.waitFor({ timeout: 10000 })
await nowCard.getByRole('button', { name: '배치 취소' }).click()
await page.getByRole('alertdialog').getByRole('button', { name: '배치 취소' }).click()
check(
  !!(await until(async () => (await fakeState()).interrupts > interrupts, 8000, 'interrupt on cancel')),
  '(f) cancel → fake received /interrupt',
)
check(
  !!(await waitJob(kj?.id, ['cancelled'], 8000, 'job cancelled')),
  '(f) cancelled job ends cancelled',
)
check(imagesOfJob(kj?.id ?? -1).length === 0, '(f) cancelled run wrote no image rows')
await sleep(1500)
check(
  (await banner.count()) === 0 && (await page.locator('[data-queue-resume]').count()) === 0,
  '(f) cancel: no error banner, queue not stopped',
)
await ctl({ historyDelayMs: 0 })
await until(() => idle(), 10000, 'idle after cancel')

// ── 9. sync: rename / move, delete, restore ──
fs.mkdirSync(wfFile('im-gen'), { recursive: true })
fs.renameSync(wfFile('정상.json'), wfFile('im-gen/정상 이름변경.json'))
await open('/settings#settings-comfyui')
await until(
  async () => (await rowOf(WF_ID).innerText()).includes('im-gen / 정상 이름변경'),
  10000,
  'renamed in list',
)
check(
  (await rowOf(WF_ID).innerText()).includes('im-gen / 정상 이름변경') &&
    (await statusOf(WF_ID).getAttribute('data-status')) === 'ok',
  'sync: renamed/moved file → list shows "im-gen / 정상 이름변경", still ✓ 정상',
)
check(
  q1('select path from comfy_workflows where id = ?', WF_ID)?.path === 'im-gen/정상 이름변경.json',
  'sync: registered path updated in the DB',
)
const rj = await quickGenerate('after rename')
check(
  !!(await waitJob(rj?.id, ['completed'], 20000, 'job after rename')),
  'sync: generation continues after the rename',
)
check(
  json(imagesOfJob(rj?.id ?? -1)[0]?.metadata)?.comfy?.workflowName === 'im-gen / 정상 이름변경',
  'sync: image records the name at that time',
)
const parked = path.join(WORK, 'parked.json')
fs.renameSync(wfFile('im-gen/정상 이름변경.json'), parked)
await open('/settings#settings-comfyui')
await until(
  async () => (await statusOf(WF_ID).getAttribute('data-status')) === 'missingFile',
  10000,
  'missing',
)
check(
  (await statusOf(WF_ID).innerText()).includes('파일 없음'),
  'sync: deleted file → ✕ 파일 없음',
)
await quick()
const blocked = page.getByTestId('generate-blocked-reason')
check(
  !!(await until(async () => (await blocked.innerText()).includes('파일 없음'), 10000, 'blocked')) &&
    !(await quickBtn().isEnabled()),
  `sync: Generate blocked ("${(await blocked.innerText().catch(() => '')).trim()}")`,
)
fs.renameSync(parked, wfFile('정상.json'))
await quick()
check(
  !!(await until(async () => (await blocked.count()) === 0 && (await quickBtn().isEnabled()), 10000, 'unblocked')),
  'sync: restored file (same id) → reconnected, Generate allowed',
)

// ── 10. screenshots 390 ──
const mctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
})
await mctx.addInitScript(() => {
  try {
    localStorage.setItem('87studio-locale', 'ko')
  } catch {}
})
const m = await mctx.newPage()
watch(m)
await open('/settings#settings-comfyui', m)
await m.locator('[data-comfy-card]').scrollIntoViewIfNeeded()
await sleep(800)
await shot('settings-390', m)
await open(`/workspace/${projectId}`, m)
await m.getByRole('tab').nth(3).click()
await m.getByTestId('engine-seg').waitFor({ timeout: 10000 })
await sleep(600)
await shot('params-workspace-390', m)
await mctx.close()

// ── results ──
check(idle(), 'queue idle at the end')
check(
  q1('select count(*) c from generated_images where id > ? and metadata not like ?', base.image, '%"engine":"comfyui"%').c === 0,
  'every image of this run is a ComfyUI image',
)
await browser.close()
console.log(`\nfailures: ${failures}, console errors: ${consoleErrors}`)
process.exit(failures > 0 || consoleErrors > 0 ? 1 : 0)
