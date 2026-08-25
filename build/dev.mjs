/* 开发态启动：vite dev server + Electron，main 改动自动重启
 *
 *   npm run dev
 *   SHOT=1 npm run dev      顺便把窗口截一张图到 <userData>\startup-shot.png
 *
 * renderer 的热更新归 vite（改一行立刻见效、不丢当前状态，这是当初选 React 原型的理由）。
 * main / preload 没有热更新可言——改了只能重启进程，所以这里做的是**自动重启**。
 */

import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'vite'
import electronPath from 'electron'
import { buildOnce, watch } from './esbuild.mjs'

const server = await createServer({ configFile: 'vite.config.ts' }).catch(e => {
  if (String(e?.message).includes('already in use')) {
    console.error(`
  ✗ 端口 5173 被占着。

    多半是上一次 dev 没退干净——外壳被杀了，vite / electron 子进程还活着。
    Windows 上清掉：

      Get-NetTCPConnection -LocalPort 5173 -State Listen |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
      Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force
`)
    process.exit(1)
  }
  throw e
})
await server.listen()
const url = server.resolvedUrls?.local?.[0]
if (!url) {
  console.error('vite 没给出本地地址，起不来')
  process.exit(1)
}
console.log(`\n  renderer  ${url}`)

await buildOnce()

/** @type {import('node:child_process').ChildProcess | null} */
let child = null
let restarting = false
let stopWatch = null
let shuttingDown = false

/** Windows 上 child.kill() 只杀直接子进程，Electron 的渲染进程会留下来。
 *  taskkill /T 才是杀整棵树。 */
function killTree(proc) {
  if (!proc?.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try { proc.kill('SIGTERM') } catch { /* 已经没了 */ }
  }
}

function launch() {
  child = spawn(electronPath, ['.'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_DEV_SERVER_URL: url, NODE_ENV: 'development',
           // 让 Electron 盯着本进程：本进程被强杀时它自己退，不留孤儿占端口
           DEV_PARENT_PID: String(process.pid) },
  })
  child.on('close', code => {
    // 重启导致的退出不算「用户关了应用」
    if (restarting || shuttingDown) return
    void shutdown(code ?? 0)
  })
}

function restart() {
  if (!child) return
  restarting = true
  console.log('\n  main 变了，重启 Electron …')
  child.once('close', () => { restarting = false; launch() })
  killTree(child)
}

async function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  killTree(child)
  try { await stopWatch?.() } catch { /* 退出路径上不折腾 */ }
  try { await server.close() } catch { /* 同上 */ }
  process.exit(code)
}

stopWatch = await watch(() => { if (child) restart() })
launch()

/* 各种退出路径都要把 Electron 带走，否则它会占着 5173 不放。
 * SIGKILL 捕不到——那种情况只能手动清，上面的报错里写了命令。 */
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => void shutdown(0))
}
process.on('exit', () => killTree(child))
