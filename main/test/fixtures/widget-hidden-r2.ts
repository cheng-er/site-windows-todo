/* r2 隐藏窗回归：真 preload/renderer/WidgetService，原生 hide；恢复仅模拟 DOM，绝不显示。 */
import './no-native-errors.cjs'
import { app, BrowserWindow, ipcMain, screen } from 'electron'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  WidgetService, widgetWindowOptions, WIDGET_WINDOW_BG,
  type WidgetWindowLike, type WidgetWinHandlers, type WidgetBounds,
} from '../../src/widget-service.ts'
import { openDb, type Db } from '../../../core/src/db.ts'
import schema from '../../../core/schema/001-init.sql'
import { todayKey } from '../../../core/src/domain/date.ts'

const ROOT = process.argv[2]!
const REPO = process.argv[3]!
for (const name of ['appData', 'userData', 'sessionData']) {
  const dir = join(ROOT, 'electron-data', name)
  mkdirSync(dir, { recursive: true })
  app.setPath(name as 'userData', dir)
}

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const result: any = {
  electron: process.versions.electron, pid: process.pid,
  checks: [], snapshots: [], calls: [], trayRefreshes: 0,
  showEvents: 0, focusEvents: 0, rev: 0,
}
const check = (name: string, ok: boolean, detail?: unknown): void => {
  result.checks.push({ name, ok, detail })
}
const n = (m: string): number => result.calls.filter((x: string) => x === m).length

/* widget:call 桩：计数应答；items/prefs 可变用来验证「补拉的是最新数据」 */
const TODAY = todayKey(Date.now())
const RESTORED_DAY = todayKey(Date.now() + 2 * 24 * 60 * 60 * 1000)
const it = (p: Record<string, unknown>): Record<string, unknown> => ({
  type: 'WORK_TASK', status: 'OPEN', businessDate: TODAY, createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], domain: 'work', timeline: [], ...p,
})
let items: Record<string, unknown>[] = [it({ id: 'one', text: '原有事项', dueAt: TODAY })]
let prefs: Record<string, unknown> = {
  accelerator: null, status: 'ok', view: 'month', domain: 'work',
  pinned: false, open: true,
}
ipcMain.handle('widget:call', (_e, raw) => {
  const m = (raw as { method?: unknown })?.method
  result.calls.push(String(m))
  if (m === 'widget.settings') return { ok: true, value: prefs }
  if (m === 'items.list') return { ok: true, value: items }
  return { ok: false, code: 'FORBIDDEN', message: 'stub 不答这个' }
})

app.on('window-all-closed', () => {})
const watchdog = setTimeout(() => {
  result.error = '60秒内部看门狗'
  writeFileSync(join(ROOT, 'result.json'), JSON.stringify(result, null, 2))
  app.exit(3)
}, 60_000)

app.whenReady().then(async () => {
  let win: BrowserWindow | undefined
  try {
    result.displays = screen.getAllDisplays().map(d => ({ bounds: d.bounds, workArea: d.workArea }))
    win = new BrowserWindow(widgetWindowOptions({
      preload: join(REPO, 'dist/main/widget-preload.cjs'),
      bounds: { x: 0, y: 0, width: 420, height: 500 },
      pinned: false,
      background: WIDGET_WINDOW_BG,
    }))
    win.on('show', () => { result.showEvents++ })
    win.on('focus', () => { result.focusEvents++ })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    await win.loadFile(join(REPO, 'dist/renderer/widget.html'))
    await wait(1200)
    await win.webContents.executeJavaScript(
      `window.__vis=[];document.addEventListener('visibilitychange',()=>window.__vis.push(document.visibilityState));true`)
    const snap = async (label: string): Promise<any> => {
      const s = {
        label, winVisible: win!.isVisible(), winFocused: win!.isFocused(),
        ...await win!.webContents.executeJavaScript(
          `({vs:document.visibilityState,ev:window.__vis.slice(),today:document.querySelector('.mg .d.t')?.getAttribute('aria-label')??null,body:document.body.textContent})`),
        list: n('items.list'), settings: n('widget.settings'),
      }
      result.snapshots.push(s)
      check(`${label} 原生窗不可见且不聚焦`, s.winVisible === false && s.winFocused === false)
      return s
    }

    /* ── 真服务装配：start() 时 open=true → #restore → #ensureWin。
     * 门面 isVisible 初始报 true，#restore 提前返回——showInactive 一次
     * 都没被叫（显示接口在门面里是 throw，调到就炸）。#win 就此就位。 */
    const db: Db = openDb(':memory:')
    db.exec(schema)
    db.run("INSERT INTO meta (k, v) VALUES ('widget_prefs', ?)", JSON.stringify({ open: true }))
    let facadeVisible = true
    const winLike: WidgetWindowLike = {
      isDestroyed: () => win!.isDestroyed(),
      isVisible: () => facadeVisible,
      show: () => { throw new Error('禁止显示接口 show') },
      showInactive: () => { throw new Error('禁止显示接口 showInactive') },
      /* 原生 hide()：「收起来」不是显示动作，与上轮验收同一合规口径 */
      hide: () => { facadeVisible = false; win!.hide() },
      focus: () => { throw new Error('禁止聚焦接口 focus') },
      getBounds: () => win!.getBounds() as Required<WidgetBounds>,
      setBounds: () => {},
      setAlwaysOnTop: () => {},
      setOpacity: value => win!.setOpacity(value),
      webContents: win!.webContents,
    }
    const svc = new WidgetService({
      db,
      createWin: (_h: WidgetWinHandlers, _b, _p) => winLike,
      workAreas: () => screen.getAllDisplays().map(d => d.workArea),
      primaryArea: () => screen.getPrimaryDisplay().workArea,
      register: () => true,
      unregister: () => {},
      /* 照 main/src/main.ts:308–312：开合变化 → 托盘刷新 + app:changed 全窗广播 */
      onVisibility: () => { result.trayRefreshes++; win!.webContents.send('app:changed', ++result.rev) },
    })
    svc.start()
    await wait(1600)
    await snap('neverShown')
    const base0 = n('items.list')
    const baseS0 = n('widget.settings')

    svc.hide()
    await wait(1600)
    const hid = await snap('svc.hide')
    check('原生 hide 得 hidden', hid.vs === 'hidden', hid.vs)
    check('隐藏后开合广播 0 查询', n('items.list') === base0 && n('widget.settings') === baseS0,
      `list=${n('items.list')} settings=${n('widget.settings')}`)

    /* ② 隐藏中 5 次真实广播：仍 0 查询 */
    items = [...items, it({ id: 'latest', text: '隐藏最新事项', dueAt: TODAY, remindAt: '2026-10-09T09:30:00+08:00' })]
    prefs = { ...prefs, domain: 'all', pinned: true }
    for (let i = 0; i < 5; i++) win.webContents.send('app:changed', ++result.rev)
    await wait(1600)
    const burst = await snap('hidden burst')
    check('隐藏中 5 次广播 0 查询', n('items.list') === base0 && n('widget.settings') === baseS0)
    check('藏时未渲染新事项', !burst.body.includes('隐藏最新事项'))

    win.webContents.send('app:changed', ++result.rev)
    await win.webContents.executeJavaScript(
      `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));true`)
    await wait(1600)
    const rst = await snap('restore（广播先到）')
    check('恢复恰好补拉数据与设置各 1 次', n('items.list') === base0 + 1 && n('widget.settings') === baseS0 + 1,
      `list=${n('items.list')} settings=${n('widget.settings')}`)
    check('恢复显示最新数据', rst.body.includes('隐藏最新事项'))
    /* 1.4.4 删了主题：原「恢复最新主题」改核同一次补拉带回的最新置顶偏好 */
    check('恢复最新偏好（置顶）', await win.webContents.executeJavaScript(`document.querySelector('button[aria-label="取消置顶"]')?.getAttribute('aria-pressed') === 'true'`) === true)

    /* ④ 再藏（真实 #hide）→ 模拟恢复（事件先到）：无变化 0 查询 */
    svc.hide()
    await win.webContents.executeJavaScript(
      `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});document.dispatchEvent(new Event('visibilitychange'));true`)
    await wait(1600)
    const base1 = n('items.list'), baseS1 = n('widget.settings')
    await win.webContents.executeJavaScript(
      `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));true`)
    win.webContents.send('app:changed', ++result.rev)
    await wait(1600)
    await snap('restore（事件先到）')
    check('无业务变化开合最多 1 查询', n('items.list') === base1 + 1 && n('widget.settings') === baseS1 + 1,
      `list=${n('items.list')} settings=${n('widget.settings')}`)

    /* ⑤ 恢复时校准业务日（I2）：页面内前拨 Date.now 两天（模拟休眠后
     *    午夜回调没跑），模拟恢复后「今天」应换到新日 */
    await win.webContents.executeJavaScript(
      `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});document.dispatchEvent(new Event('visibilitychange'));true`)
    svc.hide()
    await wait(300)
    await win.webContents.executeJavaScript(
      `window.__origNow=Date.now;Date.now=()=>Date.parse('${RESTORED_DAY}T10:00:00+08:00');true`)
    win.webContents.send('app:changed', ++result.rev)
    await win.webContents.executeJavaScript(
      `Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));true`)
    await wait(1600)
    const day = await snap('跨日恢复')
    check('恢复后「今天」校准到前拨日', (day.today ?? '').includes(RESTORED_DAY), day.today)
    await win.webContents.executeJavaScript(`Date.now=window.__origNow;true`)

    const baseL = n('items.list')
    win.webContents.send('app:changed', ++result.rev)
    await wait(1600)
    check('可见时每次变化即时刷新', n('items.list') === baseL + 1, `list=${n('items.list')}`)

    const orphanBase=n('items.list');
    // DOM 可见性恢复，没有 onVisibility 回声；之后的第一条真实广播不得被吞。
    await win.webContents.executeJavaScript(`Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});document.dispatchEvent(new Event('visibilitychange'));true`)
    await win.webContents.executeJavaScript(`Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'visible'});document.dispatchEvent(new Event('visibilitychange'));true`)
    await wait(300);
    items=[...items,it({id:'orphan',text:'失联后的唯一真实变化',dueAt:TODAY})];
    win.webContents.send('app:changed',++result.rev);
    await wait(1600);
    check('失联后第一条真实变化必须刷新',n('items.list')===orphanBase+1,{before:orphanBase,after:n('items.list')});
    const orphanSnap=await snap('失联后真实变化');
    check('失联后第一条真实变化必须渲染',orphanSnap.body.includes('失联后的唯一真实变化'));
    check('全程零 show/零窗口焦点事件', result.showEvents === 0 && result.focusEvents === 0,
      `show=${result.showEvents} focus=${result.focusEvents}`)
    result.verdict = result.checks.every((c: any) => c.ok) ? 'pass' : 'fail'
  } catch (e) {
    result.error = String(e)
    result.verdict = 'error'
  } finally {
    win?.destroy()
    clearTimeout(watchdog)
    writeFileSync(join(ROOT, 'result.json'), JSON.stringify(result, null, 2))
    app.quit()
  }
})
