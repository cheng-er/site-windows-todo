/* 拒开页 + 首次使用 界面证据 —— 隐藏窗口截图（1.4.3 B 批）
 *
 * 入口：`build/run-startup-refusal-shot.mjs`（esbuild 打包后用 electron 跑，同 remote-shot）。
 * 前置：`npm run build` 产出 `dist/renderer/index.html`。
 * 输出目录：环境变量 `SHOT_OUT`，未设时落 <userData>/shots（每次新建的临时目录）。
 *
 * 约束（与产品禁令一致）：
 *   · `show:false` + `webContents.capturePage()` —— 不在桌面显示任何窗口；
 *   · userData 是 mkdtemp 出来的全新隔离目录，不碰正式库/开发库；
 *   · 不连任何外部服务；stub preload 只给 `window.api.request` 喂固定启动状态。
 *
 * 场景（对照 copy-b/mock 渲染稿）：
 *   · refusal-corrupt-{收起,展开}：R4 损坏类拒开页；
 *   · refusal-upgrade-{收起,展开}：schema 2 旧版数据拒开页；
 *   · firstuse-{light,dark}：空库我的一天 + 「开始使用」卡片。
 * 「展开」态 = 加载后真实点击「详细信息」按钮再截。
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
const CMD_V4 = `npm run db:migrate:v4 -- "${DB}" "${DB}.before-v4.db"`

/* sandboxed preload 只能 require 内置模块；场景用 URL query 传给它。 */
const PRELOAD = `const { contextBridge } = require('electron')
const q = new URLSearchParams(location.search)
const shot = q.get('shot') || 'corrupt'
const theme = q.get('theme') || 'light'
const DB = ${JSON.stringify(DB)}
const MIGRATION = { found: 2, expected: 4, commands: ${JSON.stringify([CMD_V3, CMD_V4])} }
contextBridge.exposeInMainWorld('api', {
  request: async method => {
    if (method === 'app.startupStatus') {
      if (shot === 'firstuse') return { ok: true, value: {
        ok: true, code: 'READY', summary: '', dbPath: DB, reportPath: '' } }
      const base = { ok: false, code: 'DB_OPEN_FAILED',
        summary: '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。',
        dbPath: DB, reportPath: DB + '.startup-check.json' }
      if (shot === 'corrupt') return { ok: true, value: {
        ...base, failureKind: 'corrupt', failureDetail: 'SQLITE_CORRUPT' } }
      /* upgrade：旧版数据，主按钮「备份并升级」 */
      return { ok: true, value: { ...base, migration: MIGRATION } }
    }
    if (method === 'app.getUiState') return { ok: true, value: {
      prefs: { theme, page: 'myday' }, warning: null } }
    if (method === 'app.setUiState') return { ok: true, value: {} }
    if (method === 'app.copyMigrationCommand') return { ok: true, value: { copied: true } }
    if (method === 'items.list') return { ok: true, value: [] }
    if (method === 'items.counts') return { ok: true, value: { SITE_ISSUE: 0, WORK_TASK: 0, WORK_NOTE: 0, all: 0 } }
    if (method === 'items.delays') return { ok: true, value: [] }
    if (method === 'filters.list') return { ok: true, value: [] }
    if (method === 'templates.list') return { ok: true, value: [] }
    if (method === 'sync.settings') return { ok: true, value: { enabled: false } }
    if (method === 'capture.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+Space', status: 'ok' } }
    if (method === 'widget.settings') return { ok: true, value: { accelerator: 'Ctrl+Alt+D', status: 'ok' } }
    return { ok: true, value: null }
  },
  invoke: async () => null,
  onUiWarning: () => () => {},
  onFocusItem: () => () => {},
  onQuickAdd: () => () => {},
  subscribe: () => () => {},
})`

const W = MIN_WINDOW.width, H = MIN_WINDOW.height
interface Shot { shot: string; theme: 'light' | 'dark'; expand: boolean; name: string; check: string }
const EXPANDED = `[...document.querySelectorAll('button')].some(b => b.getAttribute('aria-expanded') === 'true')
  && document.querySelector('.rf-detail dl')?.textContent?.includes('数据文件')
  && (() => { const s = document.querySelector('.rf-more svg')
    if (!s || s.getAnimations().some(a => a.playState === 'running')) return false
    const m = new DOMMatrix(getComputedStyle(s).transform)
    return Math.abs(m.a + 1) < 0.001 && Math.abs(m.d + 1) < 0.001
      && Math.abs(m.b) < 0.001 && Math.abs(m.c) < 0.001 })()`
const SHOTS: Shot[] = [
  { shot: 'corrupt', theme: 'light', expand: false, name: '拒开页-损坏_light',
    check: `document.querySelector('h1')?.textContent === '数据文件已损坏'` },
  { shot: 'corrupt', theme: 'dark', expand: false, name: '拒开页-损坏_dark',
    check: `document.querySelector('h1')?.textContent === '数据文件已损坏'` },
  { shot: 'corrupt', theme: 'light', expand: true, name: '拒开页-损坏-详细信息_light', check: EXPANDED },
  { shot: 'corrupt', theme: 'dark', expand: true, name: '拒开页-损坏-详细信息_dark', check: EXPANDED },
  { shot: 'upgrade', theme: 'light', expand: false, name: '拒开页-升级_light',
    check: `document.querySelector('h1')?.textContent === '需要升级数据'` },
  { shot: 'upgrade', theme: 'dark', expand: false, name: '拒开页-升级_dark',
    check: `document.querySelector('h1')?.textContent === '需要升级数据'` },
  { shot: 'upgrade', theme: 'light', expand: true, name: '拒开页-升级-详细信息_light', check: EXPANDED },
  { shot: 'upgrade', theme: 'dark', expand: true, name: '拒开页-升级-详细信息_dark', check: EXPANDED },
  { shot: 'firstuse', theme: 'light', expand: false, name: '首次使用_light',
    check: `[...document.querySelectorAll('aside,[class*=onboard]')].some(e => e.textContent.includes('开始使用'))` },
  { shot: 'firstuse', theme: 'dark', expand: false, name: '首次使用_dark',
    check: `[...document.querySelectorAll('aside,[class*=onboard]')].some(e => e.textContent.includes('开始使用'))` },
]

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

/* 隐藏窗口截图走软件渲染——GPU 进程在无人值守会话里常起不来，
 * 硬加速开着 capturePage 会直接崩。 */
app.disableHardwareAcceleration()
const dir = process.env['SHOT_APPDATA'] ?? mkdtempSync(join(tmpdir(), 'p143b-shot-'))
mkdirSync(dir, { recursive: true })
app.setPath('appData', dir)
app.setPath('userData', join(dir, 'userData'))
app.setPath('sessionData', join(dir, 'sessionData'))
mkdirSync(app.getPath('userData'), { recursive: true })
mkdirSync(app.getPath('sessionData'), { recursive: true })
setTimeout(() => app.exit(3), 60_000).unref()

void app.whenReady().then(async () => {
  const out = process.env['SHOT_OUT'] ?? join(dir, 'shots')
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
  /* 复用同一个隐藏窗口逐场景重载——连续新建/销毁窗口在无人值守会话里会崩 */
  const win = new BrowserWindow({
    width: W, height: H, show: false, skipTaskbar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload, backgroundThrottling: false, offscreen: true },
  })
  win.webContents.on('did-fail-load', (_e, code, desc) => console.error(`did-fail-load ${code} ${desc}`))
  for (const s of SHOTS) {
    try {
      await win.loadURL(`${pathToFileURL(index).href}?shot=${s.shot}&theme=${s.theme}`)
      await wait(900)
      if (s.expand) {
        await win.webContents.executeJavaScript(
          `[...document.querySelectorAll('button')].find(b => b.textContent.includes('详细信息'))?.click()`)
        // 隐藏窗口也要推进渲染帧；等动画结束并核对最终向上，才 capturePage。
        await win.webContents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`)
        for (let attempt = 0; attempt < 100; attempt++) {
          if (await win.webContents.executeJavaScript(EXPANDED)) break
          await wait(20)
        }
      }
      // DOM 的最终角度并不等于隐藏窗口的合成帧。离屏重绘后再取图。
      win.webContents.invalidate()
      await wait(200)
      const ok = await win.webContents.executeJavaScript(
        `document.documentElement.getAttribute('data-theme') === ${JSON.stringify(s.theme)} && (${s.check})`)
      const img = await win.webContents.capturePage(undefined, { stayHidden: true })
      const p = join(out, `${s.name}.png`)
      writeFileSync(p, img.toPNG())
      results.push(`${s.name}：${ok ? '✓' : '✗ 结构缺失'} → ${p}`)
    } catch (e) {
      results.push(`${s.name}：✗ ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  win.destroy()
  console.log('\n══ 1.4.3 B 批界面截图 ══')
  for (const r of results) console.log('  ' + r)
  console.log(`══ 完（userData：${dir}）══\n`)
  app.exit(results.every(r => !r.includes('✗')) ? 0 : 1)
})
