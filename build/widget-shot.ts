/* 桌面组件外观证据 —— 隐藏窗口截图（P4，r1 返工）
 *
 * 入口：`build/run-widget-shot.mjs`（esbuild 打包后用 electron 跑，同 refusal-shot）。
 * 前置：`npm run build` 产出 `dist/renderer/widget.html`。
 *
 * 约束（与产品禁令一致）：
 *   · `show:false` + `webContents.capturePage()` —— 不在桌面显示任何窗口；
 *   · userData 是 mkdtemp 出来的全新隔离目录，不碰正式库/开发库；
 *   · stub preload 只造 `window.widget` 窄桥喂固定假数据——没有真 IPC、真库。
 *
 * 窗口选项用与真组件同一份 `widgetWindowOptions`（r1 返工 · 问题5）：
 * 上一版自建带边框默认窗，截到的内容区是 404×435 而不是 420×500。
 * 现在 frame:false → 内容区即窗体，建完/改尺寸后断言 getContentSize()，
 * 不符就把这张算失败。12 张：四象限/月历 × 浅色/深色 × 420×500 / 300×360 / 640×500，
 * 另加撤销条与图钉两张状态图（1.4.3 起宽档进断言范围：行标题保底 ≥6 汉字）。
 *
 * 收尾（r1 · 问题6）：内置 60s 看门狗强退；外层 run-widget-shot.mjs 还有一道
 * spawnSync 超时——Electron 不退出不许把作业吊着。
 */

import { app, BrowserWindow } from 'electron'
import { appendFileSync, mkdtempSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import {
  WIDGET_DEFAULT_SIZE, WIDGET_MIN, widgetWindowOptions,
} from '../main/src/widget-service.ts'

const OUT = process.env.WIDGET_SHOT_OUT || 'D:\\CCSwitch\\claude\\agent-tmp\\widget\\shots'
const WATCHDOG_MS = 60_000

// 在 ready 前隔离两个目录，避免 Chromium 初始化时使用默认 sessionData。
const dir = mkdtempSync(join(tmpdir(), 'widget-shot-'))
app.setPath('userData', dir)
app.setPath('sessionData', dir)

/* 假数据：业务日按本机时区（1.4.5，与 core 的 todayKey 同一口径），「今天」由页面自己算，
 * 这里给相对日——截图哪天跑都成立。日期在本机日历上加减，不写 +86400000（夏令时日不是 24 小时）。 */
const ITEMS = `
function day(n) { const d = new Date(); d.setDate(d.getDate() + n); const p = v => String(v).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) }
function at(key, h, m) { const [y, mo, d] = key.split('-').map(Number); return new Date(y, mo - 1, d, h, m).toISOString() }
function it(p) { return Object.assign({
  type: 'WORK_TASK', status: 'OPEN', businessDate: day(0), createdBy: 'pc',
  createdAtMs: Date.now(), updatedAtMs: Date.now(), statusUpdatedAtMs: Date.now(),
  photos: [], tags: [], domain: 'work', timeline: [],
}, p) }
const items = [
  it({ id: 'q1a', text: '三层脚手架连墙件缺失', type: 'SITE_ISSUE', severity: 'high', priority: 'high', dueAt: day(-2) }),
  it({ id: 'q1b', text: '补测B区3层混凝土回弹强度', priority: 'high', dueAt: day(0) }),
  it({ id: 'q2a', text: '整理四季度安全检查台账', priority: 'high', dueAt: day(9) }),
  it({ id: 'q2b', text: '复核深基坑支护图纸会审纪要', priority: 'high' }),
  it({ id: 'q3a', text: 'B区柱混凝土蜂窝修补', dueAt: day(1), myDayDate: day(1) }),
  it({ id: 'q3b', text: '提交8月进度款报审表', dueAt: day(0), remindAt: at(day(0), 15, 30) }),
  it({ id: 'q3c', text: '塔吊维保联系单回传', dueAt: day(-1) }),
  it({ id: 'q4a', text: '催甲方确认外墙涂料样板', dueAt: day(10) }),
  it({ id: 'q4b', text: '归档隐蔽验收影像' }),
  it({ id: 'q4c', text: '更新分包商联系表' }),
  it({ id: 'n1', text: '例会纪要：下周三层封顶节点确认', type: 'WORK_NOTE', businessDate: day(0) }),
  it({ id: 'd1', text: '给家里打电话', domain: 'daily', dueAt: day(0) }),
]`

/* sandboxed preload 只认 CJS；场景（视图/主题）走 URL query。 */
const PRELOAD = `const { contextBridge } = require('electron')
const q = new URLSearchParams(location.search)
${ITEMS}
contextBridge.exposeInMainWorld('widget', {
  call: async (method, params) => {
    if (method === 'widget.settings') return { ok: true, value: {
      accelerator: 'Ctrl+Alt+D', status: 'ok',
      view: q.get('view') || 'quad', domain: 'work',
      pinned: q.get('pinned') === '1', open: true,
      theme: q.get('theme') || 'light',
    } }
    if (method === 'items.list') return { ok: true, value: items }
    if (method === 'items.toggleDone') {
      const id = params && params.id
      const cur = items.find(x => x.id === id)
      if (!cur) return { ok: false, code: 'NOT_FOUND', message: '没有这条' }
      /* 与真后端同形：WriteResult.item 是权威状态（撤销校验靠它） */
      const now = Date.now()
      const next = Object.assign({}, cur, {
        status: cur.status === 'DONE' ? 'OPEN' : 'DONE',
        updatedAtMs: now, statusUpdatedAtMs: now,
      })
      items.splice(items.indexOf(cur), 1, next)
      return { ok: true, value: { item: next, undoToken: { updatedAtMs: next.updatedAtMs, statusUpdatedAtMs: next.statusUpdatedAtMs } } }
    }
    if (method === 'widget.configure') {
      return { ok: true, value: Object.assign({}, {
        accelerator: 'Ctrl+Alt+D', status: 'ok',
        view: q.get('view') || 'quad', domain: 'work',
        pinned: q.get('pinned') === '1', open: true,
        theme: q.get('theme') || 'light',
      }, params) }
    }
    return { ok: false, code: 'FORBIDDEN', message: '不在白名单' }
  },
  openItem: () => {},
  openMain: () => {},
  onChanged: () => () => {},
  onTheme: () => () => {},
})`

const SIZES = [
  { tag: 'default', width: WIDGET_DEFAULT_SIZE.width, height: WIDGET_DEFAULT_SIZE.height },
  { tag: 'min', width: WIDGET_MIN.width, height: WIDGET_MIN.height },
  /* I3：标题保底断言覆盖「宽屏」档——三种宽度（300/420/宽）同一口径 */
  { tag: 'wide', width: 640, height: 500 },
] as const

interface Shot {
  view: 'quad' | 'month'
  theme: 'light' | 'dark'
  width: number
  height: number
  name: string
  /** 截前在四象限第一行点一下勾 → 出撤销条（r2 新增的撤销态证据） */
  undo?: boolean
  /** preload 的 widget.settings 回 pinned:true → 图钉点亮态 */
  pinned?: boolean
}

const SHOTS: Shot[] = [
  ...SIZES.flatMap(s =>
    (['light', 'dark'] as const).flatMap(theme =>
      (['quad', 'month'] as const).map(view =>
        ({ view, theme, ...s, name: `widget-${view}-${theme}-${s.tag}` })))),
  /* r2 补两张状态图：撤销条（勾完成一条，浮条+划线在行上）与置顶（图钉亮） */
  { view: 'quad', theme: 'dark', ...SIZES[0], name: 'widget-quad-dark-undo', undo: true },
  { view: 'quad', theme: 'light', ...SIZES[0], name: 'widget-quad-light-pinned', pinned: true },
]

const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const LOG = join(OUT, 'shot.log')
const log = (line: string): void => { appendFileSync(LOG, line + '\n'); try { process.stdout.write(line + '\n') } catch { /* 主进程 stdout 不一定可见 */ } }

/* ── 布局断言（在页面里跑，返回问题清单；空数组 = 通过）────────────
 * 守的是 r1 返工的第 2/3/4 条：
 *   · 任何滚动容器不许横向溢出（scrollWidth <= clientWidth）；
 *   · 四格 2×2 均分 .qg 的全部可用高度；
 *   · 整页永不滚动（documentElement 不超出 innerWidth/innerHeight）；
 *   · 窄宽度：格名单行（qh 不折行）、行标题至少留约 4 个汉字宽、
 *     月历收掉的归属条不留空、某日列表至少 1 条完整可见。 */
const LAYOUT_ASSERT_JS = `(() => {
  const bad = []
  const doc = document.documentElement
  const wdg = document.querySelector('.wdg')
  if (!wdg) return ['.wdg 不存在']
  const wdgB = wdg.getBoundingClientRect().bottom

  /* 整页不许滚动 */
  if (doc.scrollWidth > window.innerWidth) bad.push('页面横向滚动 scrollWidth=' + doc.scrollWidth)
  if (doc.scrollHeight > window.innerHeight) bad.push('页面纵向滚动 scrollHeight=' + doc.scrollHeight + ' innerHeight=' + window.innerHeight)

  /* 列表容器只许纵向滚 */
  for (const el of document.querySelectorAll('.ql, .dll')) {
    if (el.scrollWidth > el.clientWidth + 1) bad.push('横向溢出 ' + el.className + ' ' + el.scrollWidth + '>' + el.clientWidth)
  }

  const qg = document.querySelector('.qg')
  if (qg) {
    /* 四格等高且填满 .qg（.qg 自己 flex:1 撑满剩余空间，底边距 = padding 8） */
    const cells = [...document.querySelectorAll('.qc')]
    if (cells.length !== 4) bad.push('格数 ' + cells.length)
    const hs = cells.map(c => c.getBoundingClientRect().height)
    if (Math.max(...hs) - Math.min(...hs) > 1) bad.push('四格不等高 ' + hs.join('/'))
    const qgR = qg.getBoundingClientRect()
    /* .qg 是 .wdg 最后一个 flex 子级：边框底 = 页内容底（页只有 1px 边） */
    if (Math.abs(qgR.bottom - (wdgB - 1)) > 2) bad.push('.qg 没撑到页底 ' + qgR.bottom.toFixed(1) + ' vs ' + (wdgB - 1).toFixed(1))
    /* 第二行格底贴着 .qg 的 8px 底内边距上边 */
    if (Math.abs(cells[2].getBoundingClientRect().bottom - (qgR.bottom - 8)) > 2) {
      bad.push('第二行格底没到格区底 q3.bottom=' + cells[2].getBoundingClientRect().bottom.toFixed(1) + ' qg.bottom=' + qgR.bottom.toFixed(1))
    }
    /* 四格高度之和 ≈ 格区可用高：两行格 + 6px 行距铺满 .qg 内容框（底内边距 8） */
    const gridH = cells[0].getBoundingClientRect().top - qgR.top + hs[0] + hs[2] + 6
    if (Math.abs(gridH - (qgR.height - 8)) > 3) bad.push('格高和≠可用高 ' + gridH.toFixed(1) + ' vs ' + (qgR.height - 8).toFixed(1))
  }

  const mg = document.querySelector('.mg')
  if (mg) {
    /* 某日列表吃到页面底部（flex:1） */
    const dll = document.querySelector('.dll')
    if (!dll) bad.push('.dll 不存在')
    else if (wdgB - dll.getBoundingClientRect().bottom > 2) bad.push('.dll 没伸到页底 ' + (wdgB - dll.getBoundingClientRect().bottom).toFixed(1) + 'px')
  }

  if (window.innerWidth < 360) {
    /* 格名单行：scrollHeight 不超 clientHeight（折行会变两行高） */
    for (const qh of document.querySelectorAll('.qh')) {
      if (qh.scrollHeight > qh.clientHeight + 1) bad.push('格头折行 ' + qh.textContent)
    }
    /* 窄月历：归属条应收掉 */
    const bar = document.querySelector('.bar')
    if (document.querySelector('.mg') && bar && getComputedStyle(bar).display !== 'none') {
      bad.push('窄月历 .bar 未收起')
    }
    /* 某日列表至少 1 行完整可见 */
    const full = [...document.querySelectorAll('.dll .r')]
      .filter(r => r.getBoundingClientRect().bottom <= wdgB - 1)
    if (document.querySelector('.dll') && full.length < 1) bad.push('窄月历没有完整可见的列表行')
  }

  /* I3：行标题保底 ≥6 个汉字（12px ≈ 72px，取 70 容亚像素）——
   * 三种宽度同一条，不再只在 <360 检查；四格行与某日列表行都算。 */
  const ts = [...document.querySelectorAll('.qg .r .t, .dll .r .t')]
    .map(el => el.getBoundingClientRect().width)
  const minT = ts.length ? Math.min(...ts) : 999
  if (ts.length && minT < 70) bad.push('行标题最窄 ' + minT.toFixed(0) + 'px < 70（保底 6 个汉字）')
  return bad
})()`

void app.whenReady().then(async () => {
  /* 看门狗：Electron 卡住不许吊着作业（r1 · 问题6） */
  const watchdog = setTimeout(() => {
    log(`✗ 看门狗 ${WATCHDOG_MS / 1000}s 超时，强退`)
    app.exit(3)
  }, WATCHDOG_MS)

  mkdirSync(OUT, { recursive: true })
  writeFileSync(LOG, `══ 桌面组件截图 ${new Date().toISOString()} ══\n`)

  const preload = join(dir, 'stub-preload.cjs')
  writeFileSync(preload, PRELOAD)

  const page = resolve(process.cwd(), 'dist', 'renderer', 'widget.html')
  if (!existsSync(page)) {
    log(`没有打包产物：${page}（先跑 npm run build）`)
    clearTimeout(watchdog)
    app.exit(2)
    return
  }

  const results: string[] = []
  /* 复用同一扇隐藏窗：反复建/毁窗在离屏环境偶发把第二张窗的 loadURL 打成
   * ERR_FAILED——建一次，逐档 setSize + loadURL，稳得多。
   * 选项与真组件同一份 widgetWindowOptions（frame:false 等），preload 换假桥。 */
  const win = new BrowserWindow(widgetWindowOptions({
    preload,
    bounds: { x: 0, y: 0, ...WIDGET_DEFAULT_SIZE },
    pinned: false,
    background: '#faf9f6',
  }))
  /* 后台节流会拖浮条计时与渲染帧——截图环境不需要省电 */
  win.webContents.setBackgroundThrottling(false)
  try {
    for (const s of SHOTS) {
      try {
        win.setSize(s.width, s.height)
        win.setBackgroundColor(s.theme === 'dark' ? '#1c1a17' : '#faf9f6')
        /* 内容区必须精确等于目标尺寸——frame:false 下 window size = content size，
         * 不相等说明窗口选项与真组件不一致，这张算失败。 */
        const [cw, ch] = win.getContentSize()
        if (cw !== s.width || ch !== s.height) {
          throw new Error(`内容区 ${cw}×${ch} ≠ 目标 ${s.width}×${s.height}`)
        }
        await win.loadURL(`${pathToFileURL(page).href}?view=${s.view}&theme=${s.theme}${s.pinned ? '&pinned=1' : ''}`)
        /* 关掉 CSS 过渡/动画再截——不然浮条淡入半途会被拍成半透明 */
        await win.webContents.insertCSS('* { transition: none !important; animation: none !important; }')
        await wait(900)
        /* 隐藏窗第一帧合成器还没就位时 capturePage 会抛 UnknownVizError——
         * 先等页面产出两帧，再截；仍失败就小重试（r2：quad-light-default 实测踩到）。 */
        await win.webContents.executeJavaScript('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))')
        if (s.undo) {
          /* 点四象限第一行的勾 → 撤销条出来、行划线留位 */
          await win.webContents.executeJavaScript(`document.querySelector('.qg .wcb').click()`)
          await wait(400)
        }
        const problems: string[] = await win.webContents.executeJavaScript(`(() => {
          const wantTheme = ${JSON.stringify(s.theme)}
          const wantView = ${JSON.stringify(s.view)}
          const wantUndo = ${JSON.stringify(!!s.undo)}
          const wantPinned = ${JSON.stringify(!!s.pinned)}
          const bad = []
          if (document.documentElement.getAttribute('data-theme') !== wantTheme) bad.push('主题不对')
          if (wantView === 'quad' ? !document.querySelector('.qg') : !document.querySelector('.mg')) bad.push('视图不对')
          if (document.querySelectorAll('.tb .seg button').length !== 2) bad.push('切换器缺钮')
          if (document.querySelector('.boot')) bad.push('还在加载页')
          if (wantUndo && !document.querySelector('.toast')) bad.push('撤销条没出来')
          if (wantUndo && ![...document.querySelectorAll('.toast')].some(t => t.textContent.includes('已完成'))) bad.push('撤销条文案不对')
          if (wantPinned && !document.querySelector('.tb .ib.on')) bad.push('图钉没点亮')
          return bad
        })()`)
        const layoutBad: string[] = await win.webContents.executeJavaScript(LAYOUT_ASSERT_JS)
        problems.push(...layoutBad)
        let img: Electron.NativeImage | null = null
        for (let attempt = 0; attempt < 4 && !img; attempt++) {
          try {
            img = await win.webContents.capturePage()
          } catch (e) {
            if (attempt === 3) throw e
            await wait(300)
          }
        }
        const p = join(OUT, `${s.name}.png`)
        writeFileSync(p, img!.toPNG())
        results.push(problems.length === 0
          ? `${s.name}：✓ → ${p}`
          : `${s.name}：✗ ${problems.join('；')} → ${p}`)
      } catch (e) {
        results.push(`${s.name}：✗ ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        log('  ' + results[results.length - 1]!)
      }
    }
  } finally {
    win.destroy()
    clearTimeout(watchdog)
  }
  log(`══ 完（userData：${dir}，退出码 ${results.every(r => !r.includes('✗')) ? 0 : 1}）══`)
  app.exit(results.every(r => !r.includes('✗')) ? 0 : 1)
})
