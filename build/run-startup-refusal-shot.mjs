import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
/* `npm run refusal:shot` 的入口：把截图脚本打成 CJS 再用 electron 跑，
 * 与 run-remote-shot.mjs 同构（electron 主进程不认 TS / @core 别名）。 */
import { build } from 'esbuild'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, join } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(ROOT, 'dist/startup-refusal-shot.cjs')

await build({
  bundle: true, platform: 'node', target: 'node24', format: 'cjs',
  entryPoints: [resolve(ROOT, 'build/startup-refusal-shot.ts')], outfile: out,
  external: ['electron'], loader: { '.sql': 'text' },
  alias: { '@core': resolve(ROOT, 'core/src') }, logLevel: 'warning',
})

const electron = resolve(ROOT, 'node_modules/electron/dist/electron.exe')
/* 只启动隐藏 Electron，75秒强杀自己的PID树，临时APPDATA完全隔离。 */
const dir = mkdtempSync(join(tmpdir(), 'p143b-shot-run-'))
const env = { ...process.env, APPDATA: dir, SHOT_APPDATA: dir }
delete env.ELECTRON_RUN_AS_NODE
const status = await new Promise((done, fail) => {
  const child = spawn(electron, [out], { stdio: 'inherit', cwd: ROOT, env, windowsHide: true })
  const timer = setTimeout(() => {
    if (child.pid) {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
      else child.kill('SIGKILL')
    }
  }, 75_000)
  child.once('error', error => { clearTimeout(timer); fail(error) })
  child.once('close', code => { clearTimeout(timer); done(code ?? 1) })
})
process.exit(status)
