/* `npm run widget:shot` 的入口：把截图脚本打成 CJS 再用 electron 跑，
 * 与 run-startup-refusal-shot.mjs 同构（electron 主进程不认 TS / @core 别名）。
 *
 * 外层看门狗（r1 返工 · 问题6）：脚本内已有 60s 自退，这里再压一道 spawnSync
 * 超时——Electron 万一连 app.exit 都挂住，90s 后由 node 直接杀掉子进程，
 * 绝不留 electron.exe 吊着作业。 */
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(ROOT, 'dist/widget-shot.cjs')
const SHOT_TIMEOUT_MS = 90_000

await build({
  bundle: true, platform: 'node', target: 'node24', format: 'cjs',
  entryPoints: [resolve(ROOT, 'build/widget-shot.ts')], outfile: out,
  external: ['electron'], loader: { '.sql': 'text' },
  alias: { '@core': resolve(ROOT, 'core/src') }, logLevel: 'warning',
})

const electron = resolve(ROOT, 'node_modules/electron/dist/electron.exe')
const r = spawnSync(electron, [out], {
  stdio: 'inherit', cwd: ROOT,
  timeout: SHOT_TIMEOUT_MS, killSignal: 'SIGKILL',
})
if (r.error || r.signal) {
  console.error(`widget:shot 子进程异常退出（超时被杀或崩溃）：${r.error?.message ?? r.signal}`)
  process.exit(1)
}
process.exit(r.status ?? 1)
