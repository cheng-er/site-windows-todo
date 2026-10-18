/* 编译主进程与 preload
 *
 * 为什么是 esbuild 而不是 tsc：
 *   tsc 不打包，产出是一棵目录树，运行时还要解析模块路径——
 *   打进 asar 之后那层解析是额外的变数。esbuild 一个文件出来，没有运行时解析。
 *   类型检查交给 `tsc --noEmit`（npm run typecheck），各干各的。
 *
 * 为什么两个都是 CJS：
 *   preload 在 `sandbox: true` 下**必须**是 CommonJS，ESM 加载不了。
 *   main 用 CJS 是因为它是 Electron 最久经考验的路径，这里换 ESM 没有任何收益。
 *   根 package.json 是 `"type": "module"`，所以扩展名写死 `.cjs`，不留歧义。
 */

import { context } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { mkdir, copyFile } from 'node:fs/promises'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const direct = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (direct) process.env['NODE_ENV'] = 'production'
const DEV = process.env['NODE_ENV'] !== 'production'

/** @type {import('esbuild').BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  target: 'node24',           // Electron 43 带的是 Node 24.18
  format: 'cjs',
  outExtension: { '.js': '.cjs' },
  sourcemap: DEV ? 'inline' : false,
  minify: !DEV,
  logLevel: 'info',
  /* electron 由运行时提供；node: 内置模块 esbuild 在 platform:node 下自动外置 */
  external: ['electron'],
  /* schema 直接内联成字符串。打包后它在 asar 里，内联就完全不用管路径。 */
  loader: { '.sql': 'text' },
  alias: { '@core': resolve(ROOT, 'core/src') },
  // CJS 下 import.meta 本来就是空对象，这里只是显式化并消除打包警告。
  // 迁移工具的 CLI 分支只属于原生 ESM；CJS 包使用注入 SQL，不能执行 CLI。
  define: {
    'process.env.NODE_ENV': JSON.stringify(DEV ? 'development' : 'production'),
    'import.meta.url': 'undefined',
    'import.meta.main': 'false',
  },
}

export const targets = [
  { ...common, entryPoints: { main: resolve(ROOT, 'main/src/bootstrap.cts') }, external: [...common.external, './main-runtime.cjs'], outdir: resolve(ROOT, 'dist/main') },
  // Pass the bootstrap's require through so the existing isolated bundle verifier can
  // still supply its Electron boundary. The runtime is compiled/cached before invocation.
  { ...common, entryPoints: { 'main-runtime': resolve(ROOT, 'main/src/main.ts') }, outdir: resolve(ROOT, 'dist/main'),
    banner: { js: 'module.exports = function(require) { const module = { exports: {} }; const exports = module.exports;' },
    footer: { js: 'return module.exports; };' } },
  { ...common, entryPoints: [resolve(ROOT, 'main/src/preload.ts')], outdir: resolve(ROOT, 'dist/main') },
  /* 桌面组件的窄 preload（P4）——同一份 CJS 规矩 */
  { ...common, entryPoints: [resolve(ROOT, 'main/src/widget-preload.ts')], outdir: resolve(ROOT, 'dist/main') },
]

/** 编一次就走。 */
export async function buildOnce() {
  await mkdir(resolve(ROOT, 'dist/mcp'), { recursive: true })
  await copyFile(resolve(ROOT, 'mcp/shanji-mcp.mjs'), resolve(ROOT, 'dist/mcp/shanji-mcp.mjs'))
  const ctxs = await Promise.all(targets.map(t => context(t)))
  await Promise.all(ctxs.map(c => c.rebuild()))
  await Promise.all(ctxs.map(c => c.dispose()))
}

/** 起 watch，返回停止函数。改 main/core 会重编，但**不会**自动重启 Electron——
 *  重启由 build/dev.mjs 决定，因为只有它握着子进程。 */
export async function watch(onRebuild) {
  const ctxs = await Promise.all(targets.map(t => {
    // 每个 context 的**第一次** onEnd 是初次构建，不是「改动」。
    // 不跳过的话，dev 一启动就会被自己触发两次重启（两个 context 各一次）。
    let first = true
    return context({
      ...t,
      plugins: [{
        name: 'notify',
        setup(b) {
          b.onEnd(r => {
            if (r.errors.length) return
            if (first) { first = false; return }
            onRebuild?.()
          })
        },
      }],
    })
  }))
  await Promise.all(ctxs.map(c => c.watch()))
  return async () => { await Promise.all(ctxs.map(c => c.dispose())) }
}

// 直接执行时（npm run build 里那一步）编一次
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await buildOnce()
}
