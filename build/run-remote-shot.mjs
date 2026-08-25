/* `npm run remote:shot` 的入口：先把目验脚本打成 CJS，再用 electron 跑它。
 *
 * 为什么要这一步：目验脚本要 import core 里的 TS（`@core/…` 别名），
 * 而 electron 的主进程入口不认 TS、也不认这个别名——
 * 和 `main/src/main.ts` 一样的处境，所以走一样的办法（esbuild 打包）。
 */
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(ROOT, 'dist/remote-shot.cjs')

await build({
  bundle: true, platform: 'node', target: 'node24', format: 'cjs',
  entryPoints: [resolve(ROOT, 'build/remote-shot.ts')], outfile: out,
  external: ['electron'], loader: { '.sql': 'text' },
  alias: { '@core': resolve(ROOT, 'core/src') }, logLevel: 'warning',
})

const electron = resolve(ROOT, 'node_modules/electron/dist/electron.exe')
const r = spawnSync(electron, [out], { stdio: 'inherit', cwd: ROOT })
process.exit(r.status ?? 1)
