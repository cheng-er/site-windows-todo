/* 拒开页界面证据 —— 隐藏窗口截图（本轮只写不跑，见交付说明「待集中上屏验证」）
 *
 * 入口：`build/run-startup-refusal-shot.mjs`（esbuild 打包后用 electron 跑，同 remote-shot）。
 * 前置：`npm run build` 产出 `dist/renderer/index.html`。
 *
 * 约束（与产品禁令一致）：
 *   · `show:false` + `webContents.capturePage()` —— 不在桌面显示任何窗口；
 *   · userData 是 mkdtemp 出来的全新隔离目录，不碰正式库/开发库；
 *   · 不连任何外部服务；stub preload 只给 `window.api.request` 喂固定启动状态。
 *
 * 场景：schema 2 拒开页 × 两档尺寸 × 两主题；schema 1 升级按钮一张。
 * 尺寸锚到 main 的 MIN_WINDOW（1024×640）+ 一档故意更窄的（验 r1-S2 的滚动/不裁顶）。
 * 截图出到 <用户目录>/shots/。
 */

import { app, BrowserWindow } from 'electron'
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { MIN_WINDOW } from '../main/src/ui-state.ts'

/* 跟生产命令一字不差的路径——长得足够真实才压得出换行问题 */
const DB = 'C:\\Users\\环宇\\AppData\\Roaming\\工程记录\\data.db'
const CMD_V3 = `npm run db:migrate:v3 -- "${DB}" "${DB}.before-v3.db"`
const CMDS_V1 = [
  `npm run db:migrate -- "${DB}" --dry-run`,
  `npm run db:migrate -- "${DB}"`,
  CMD_V3,
]

const STATUS: Record<string, { found: number; expected: number; commands: string[] }> = {
  schema2: { found: 2, expected: 3, commands: [CMD_V3] },
  schema1: { found: 1, expected: 3, commands: CMDS_V1 },
}

/* sandboxed preload 只能 require 内置模块；场景用 URL query 传给它。 */
const PRELOAD = `const { contextBridge } = require('electron')
const q = new URLSearchParams(location.search)
const shot = q.get('shot') || 'schema2'
const theme = q.get('theme') || 'light'
const MIGRATION = ${JSON.stringify(STATUS)}
const DB = ${JSON.stringify(DB)}
contextBridge.exposeInMainWorld('api', {
  request: async method => {
    if (method === 'app.startupStatus') return { ok: true, value: {
      ok: false, code: 'DB_OPEN_FAILED',
      summary: '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。',
      dbPath: DB, reportPath: DB + '.startup-check.json',
      migration: MIGRATION[shot],
    } }
    if (method === 'app.getUiState') return { ok: true, value: { prefs: { theme }, warning: null } }
    if (method === 'app.copyMigrationCommand') return { ok: true, value: { copied: true } }
    if (method === 'app.upgradeDatabase') return { ok: true, value: {
      ok: false, schemaVersion: 2, completedVersion: 2, failedStep: '2→3',
      message: '测试失败：请查看迁移报告。', backupPaths: [DB + '.before-v3.db'], reportPath: DB + '.upgrade.log',
    } }
    return { ok: true, value: null }
  },
  invoke: async () => null,
})`

/* 一档 = 生产最小窗（MIN_WINDOW 同源导入，不能拍脑袋写死）；
 * 另一档故意比它更窄更矮——S2 要的就是「卡片比窗口高」时不裁顶、能滚。 */
const SIZES = [
  { tag: 'min', width: MIN_WINDOW.width, height: MIN_WINDOW.height },
  { tag: 'narrow', width: 560, height: 480 },
] as const
const SHOTS = [
  ...SIZES.flatMap(s => (['light', 'dark'] as const).map(theme =>
    ({ shot: 'schema2', theme, ...s, name: `refusal-schema2-${s.tag}-${theme}` }))),
  { shot: 'schema1', theme: 'light' as const, ...SIZES[0], name: 'refusal-schema1-min-light' },
]

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

void app.whenReady().then(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'refusal-shot-'))
  app.setPath('userData', dir)
  const out = join(dir, 'shots')
  mkdirSync(out, { recursive: true })

  const preload = join(dir, 'stub-preload.cjs')
  writeFileSync(preload, PRELOAD)

  const index = resolve(process.cwd(), 'dist', 'renderer', 'index.html')
  if (!existsSync(index)) {
    console.error(`没有打包产物：${index}\n先跑 npm run build`)
    app.exit(2)
    return
  }

  const results: string[] = []
  for (const s of SHOTS) {
    const win = new BrowserWindow({
      width: s.width, height: s.height, show: false, skipTaskbar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload },
    })
    try {
      await win.loadURL(`${pathToFileURL(index).href}?shot=${s.shot}&theme=${s.theme}`)
      await wait(800)
      const ok = await win.webContents.executeJavaScript(
        `document.documentElement.getAttribute('data-theme') === ${JSON.stringify(s.theme)}`
          + ` && [...document.querySelectorAll('button')].some(b => b.textContent === '备份并升级')`
          + ` && !document.querySelector('.startup-cmd')`,
      )
      const img = await win.webContents.capturePage()
      const p = join(out, `${s.name}.png`)
      writeFileSync(p, img.toPNG())
      results.push(`${s.name}：${ok ? '✓' : '✗ 结构缺失'} → ${p}`)
    } catch (e) {
      results.push(`${s.name}：✗ ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      win.destroy()
    }
  }
  console.log('\n══ 拒开页截图 ══')
  for (const r of results) console.log('  ' + r)
  console.log(`══ 完（userData：${dir}）══\n`)
  app.exit(results.every(r => !r.includes('✗')) ? 0 : 1)
})
