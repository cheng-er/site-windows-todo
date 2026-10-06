/* `npm run refusal:shot` 的入口：把截图脚本打成 CJS 再用 electron 跑，
 * 与 run-remote-shot.mjs 同构（electron 主进程不认 TS / @core 别名）。 */
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(ROOT, 'dist/startup-refusal-shot.cjs')

await build({
  bundle: true, platform: 'node', target: 'node24', format: 'cjs',
  entryPoints: [resolve(ROOT, 'build/startup-refusal-shot.ts')], outfile: out,
  external: ['electron'], loader: { '.sql': 'text' },
  alias: { '@core': resolve(ROOT, 'core/src') }, logLevel: 'warning',
})

const electron = resolve(ROOT, 'node_modules/electron/dist/electron.exe')
const r = spawnSync(electron, [out], { stdio: 'inherit', cwd: ROOT })
process.exit(r.status ?? 1)
