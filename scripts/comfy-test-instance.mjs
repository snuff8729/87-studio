// Throwaway ComfyUI test instance (port 8189, --cpu, temp dirs).
//   node scripts/comfy-test-instance.mjs start|stop|restart|status
// Never touches the user's ComfyUI folder or its running instance (8188):
// user/output/temp/input dirs live under the temp dir, and custom nodes are
// loaded from <tmp>/custom_nodes (extra-model-paths `custom_nodes:` key).
// By default only our own node folders load (--disable-all-custom-nodes +
// --whitelist-custom-nodes) so the user's custom nodes never run here.
// Env: COMFY_ROOT (install root containing python_embeded + ComfyUI),
//      COMFY_TEST_PORT (default 8189), COMFY_TEST_DIR (default %TEMP%/87studio-comfy-test),
//      COMFY_TEST_USER_NODES=1 (also load the user's custom nodes, read-only use)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const ROOT =
  process.env.COMFY_ROOT ??
  'C:/Users/User/Documents/ComfyUI-Easy-Install/ComfyUI-Easy-Install'
const PORT = Number(process.env.COMFY_TEST_PORT ?? 8189)
if (PORT === 8188) throw new Error('refusing to use port 8188')
export const TMP = path.resolve(
  process.env.COMFY_TEST_DIR ?? path.join(os.tmpdir(), '87studio-comfy-test'),
)
export const URL_BASE = `http://127.0.0.1:${PORT}`
// Node folders allowed to load when user nodes are disabled.
const WHITELIST = ['ComfyUI-87studio', 'studio87-spike']
const pidFile = path.join(TMP, 'pid')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export async function alive() {
  try {
    const r = await fetch(`${URL_BASE}/system_stats`, {
      signal: AbortSignal.timeout(2000),
    })
    return r.ok
  } catch {
    return false
  }
}

export async function start() {
  if (await alive()) return console.log(`already running on ${URL_BASE}`)
  for (const d of ['user', 'custom_nodes', 'output', 'temp', 'input'])
    fs.mkdirSync(path.join(TMP, d), { recursive: true })
  const fwd = (p) => p.replace(/\\/g, '/')
  fs.writeFileSync(
    path.join(TMP, 'extra.yaml'),
    `studio87_test:\n  custom_nodes: ${fwd(path.join(TMP, 'custom_nodes'))}\n`,
  )
  const nodeArgs =
    process.env.COMFY_TEST_USER_NODES === '1'
      ? []
      : ['--disable-all-custom-nodes', '--whitelist-custom-nodes', ...WHITELIST]
  const log = fs.openSync(path.join(TMP, 'comfy.log'), 'w')
  const child = spawn(
    path.join(ROOT, 'python_embeded', 'python.exe'),
    [
      '-I',
      path.join(ROOT, 'ComfyUI', 'main.py'),
      '--port', String(PORT),
      '--listen', '127.0.0.1',
      '--cpu',
      '--disable-auto-launch',
      '--user-directory', path.join(TMP, 'user'),
      '--output-directory', path.join(TMP, 'output'),
      '--temp-directory', path.join(TMP, 'temp'),
      '--input-directory', path.join(TMP, 'input'),
      '--extra-model-paths-config', path.join(TMP, 'extra.yaml'),
      ...nodeArgs,
    ],
    {
      cwd: path.join(ROOT, 'ComfyUI'),
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
    },
  )
  child.unref()
  fs.writeFileSync(pidFile, String(child.pid))
  const end = Date.now() + 240000
  while (Date.now() < end) {
    if (await alive()) {
      const s = await (await fetch(`${URL_BASE}/system_stats`)).json()
      console.log(`started pid=${child.pid} version=${s.system?.comfyui_version}`)
      return
    }
    if (child.exitCode !== null) break
    await sleep(1000)
  }
  console.error('start failed; log tail:')
  console.error(fs.readFileSync(path.join(TMP, 'comfy.log'), 'utf8').slice(-3000))
  process.exit(1)
}

export async function stop() {
  if (!fs.existsSync(pidFile)) return console.log('no pid file')
  const pid = fs.readFileSync(pidFile, 'utf8').trim()
  if (/^\d+$/.test(pid))
    spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'inherit' })
  fs.rmSync(pidFile, { force: true })
  for (let i = 0; i < 20 && (await alive()); i++) await sleep(500)
  console.log(`stopped pid=${pid}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2]
  if (cmd === 'start') await start()
  else if (cmd === 'stop') await stop()
  else if (cmd === 'restart') {
    await stop()
    await start()
  } else if (cmd === 'status') console.log((await alive()) ? 'up' : 'down')
  else console.log('usage: start|stop|restart|status')
}
