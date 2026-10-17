import './no-native-errors.cjs'
import { app, BrowserWindow, ipcMain } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ReminderService } from '../../src/reminder-service.ts'
import { openDb } from '../../../core/src/db.ts'
import { saveReminderSettings } from '../../../core/src/reminders.ts'
import { todayKey, addDays } from '../../../core/src/domain/date.ts'
import schema from '../../../core/schema/001-init.sql'

const root = process.argv[2]
const result = { verdict: 'error', checks: [], geometry: [], clicks: [], showEvents: 0, focusEvents: 0, showInactiveRequests: 0 }
const save = () => writeFileSync(join(root, 'result.json'), JSON.stringify(result, null, 2))
// 异常处理先于任何窗口；所有磁盘路径隔离在本次证据目录。
const fatal = error => { result.error = String(error?.stack ?? error); save(); app.exit(2) }
process.on('uncaughtException', fatal)
process.on('unhandledRejection', fatal)
for (const name of ['appData', 'userData', 'sessionData']) {
  const path = join(root, 'profile', name); mkdirSync(path, { recursive: true }); app.setPath(name, path)
}
app.on('window-all-closed', () => {})
const watchdog = setTimeout(() => fatal('75秒内部超时'), 75_000)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const check = (name, ok, detail) => result.checks.push({ name, ok: Boolean(ok), detail })
const windows = []
const makeWindow = (preload, width, height) => {
  const win = new BrowserWindow({ show: false, frame: false, width, height,
    webPreferences: { preload: join(root, 'dist/main', `${preload}.cjs`), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false } })
  win.on('show', () => result.showEvents++)
  win.on('focus', () => result.focusEvents++)
  win.webContents.on('console-message', (_event, ...args) => console.log('renderer', ...args))
  windows.push(win); return win
}
const shot = async (win, name) => writeFileSync(join(root, 'shots', `${name}.png`),
  (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG())
const ev = (win, code) => win.webContents.executeJavaScript(code)

app.whenReady().then(async () => {
  let db, svc
  try {
    const win = makeWindow('preload', 564, 320)
    db = openDb(':memory:'); db.exec(schema)
    saveReminderSettings(db, { morningOn: false, osNotify: false, snooze: [{ kind: 'minutes', minutes: 30 }] })
    const now = Date.now(), remindAt = new Date(now - 3_600_000).toISOString()
    for (let i = 0; i < 8; i++) db.run(`INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
      created_by, created_at_ms, updated_at_ms, status_updated_at_ms, remind_at, domain, photos, tags)
      VALUES (?, 'WORK_TASK', 'OPEN', ?, ?, 'pc', ?, ?, ?, ?, 'work', '[]', '[]')`,
    `r${i}`, `检查提醒 ${i + 1}：现场记录与交底`, todayKey(now), now, now, now, remindAt)
    let handlers, boundsCalls = 0, heightCalls = 0, virtualVisible = false, override = null
    svc = new ReminderService({ db, pollMs: 0, nowMs: () => now,
      items: { toggleDone: () => { throw new Error('未授权完成') }, patch: () => {}, setPlanDate: () => {} },
      notify: () => { throw new Error('不应发系统通知') }, focusItem: () => {}, openMyDay: () => {}, trayDot: () => {}, broadcast: () => {},
      workArea: () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
      createWin: h => { handlers = h; return {
        isDestroyed: () => win.isDestroyed(), isVisible: () => virtualVisible,
        show: () => { throw new Error('禁止显示') }, focus: () => { throw new Error('禁止聚焦') },
        // 实服务调用 showInactive；门面仅记逻辑显示，原生窗口始终隐藏。
        showInactive: () => { result.showInactiveRequests++; virtualVisible = true },
        hide: () => { virtualVisible = false }, setAlwaysOnTop: () => {},
        setBounds: bounds => { boundsCalls++; win.setBounds(bounds) }, webContents: win.webContents,
      } },
    })
    ipcMain.handle('app:rpc', (_event, raw) => {
      if (raw.method === 'reminders.state') return { ok: true, value: override ?? svc.state() }
      if (raw.method === 'reminders.act') { result.clicks.push(raw.params); return { ok: true, value: { ok: true } } }
      throw new Error(`意外 RPC ${raw.method}`)
    })
    ipcMain.on('reminder:height', (_event, height) => { heightCalls++; handlers?.onHeight(height) })
    await win.loadFile(join(root, 'dist/renderer/reminder.html'))
    await wait(100)
    svc.bootTick(); await wait(800)
    check('真实提醒服务走 showInactive 显示请求，原生窗口仍隐藏', result.showInactiveRequests === 1 && !win.isVisible() && !win.isFocused())
    for (const count of [8, 3, 2, 1]) {
      let state = svc.state()
      while (state.kind === 'missed' && state.rows.length > count) {
        svc.act({ cardId: state.cardId, action: 'ack', itemId: state.rows[0].itemId }); state = svc.state()
      }
      await wait(750)
      const before = await ev(win, `({card:document.querySelector('.rc').getBoundingClientRect().toJSON(),rows:document.querySelectorAll('.mrow').length})`)
      check(`${count} 条已渲染`, before.rows === count, before)
      await shot(win, `missed-${count}-closed`)
      for (let row = 0; row < count; row++) {
        const nativeBefore = win.getBounds(), bc = boundsCalls, hc = heightCalls
        await ev(win, `document.querySelectorAll('.row-more')[${row}].click();true`); await wait(100)
        const geometry = await ev(win, `(() => {
          const c=document.querySelector('.rc').getBoundingClientRect(),m=document.querySelector('.row-menu'),r=m.getBoundingClientRect();
          const o=document.querySelectorAll('.row-more')[${row}],b=o.getBoundingClientRect(),cx=b.x+b.width/2,cy=b.y+b.height/2;
          const hit=document.elementFromPoint(cx,cy);
          return {card:c.toJSON(),menu:r.toJSON(),opener:b.toJSON(),direction:m.dataset.direction,
          coversOpenerCenter:cx>=r.left&&cx<=r.right&&cy>=r.top&&cy<=r.bottom,openerHit:o===hit||o.contains(hit),
          timeWidth:document.querySelector('.at').getBoundingClientRect().width,timeText:document.querySelector('.at').textContent,buttons:[...m.querySelectorAll('button')].map(b=>{
            const p=b.getBoundingClientRect(),hit=document.elementFromPoint(p.x+p.width/2,p.y+p.height/2);
            return {text:b.textContent,visible:p.top>=r.top&&p.bottom<=r.bottom,hit:b===hit||b.contains(hit)}
          }),scroll:m.scrollHeight,client:m.clientHeight}; })()`)
        result.geometry.push({ count, row, before: before.card, nativeBefore, nativeAfter: win.getBounds(), boundsCalls: boundsCalls - bc, heightCalls: heightCalls - hc, ...geometry })
        check(`${count} 条第 ${row + 1} 行菜单不长高不移位不重新定位`, JSON.stringify(before.card) === JSON.stringify(geometry.card)
          && JSON.stringify(nativeBefore) === JSON.stringify(win.getBounds()) && boundsCalls === bc && heightCalls === hc)
        check(`${count} 条第 ${row + 1} 行菜单完整可见可点击`, geometry.menu.top >= geometry.card.top + 11
          && geometry.menu.bottom <= geometry.card.bottom - 11 && geometry.menu.left >= geometry.card.left + 11
          && geometry.menu.right <= geometry.card.right - 11 && geometry.buttons.every(b => b.visible && b.hit), geometry)
        check(`${count} 条第 ${row + 1} 行稍后是实际30分钟`, geometry.buttons[0].text === '稍后 30 分钟')
        check(`${count} 条第 ${row + 1} 行菜单不覆盖触发 ⋯ 中心且中心命中原按钮`, !geometry.coversOpenerCenter && geometry.openerHit, geometry)
        if (count === 1 || (count === 2 && row === 0)) check(`${count} 条第 ${row + 1} 行短卡向左展开`, geometry.direction === 'left'
          && geometry.menu.right <= geometry.opener.left, geometry)
        await shot(win, `missed-${count}-row-${row + 1}`)
        await ev(win, `document.querySelector('.rc-h').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true`)
        check(`${count} 条第 ${row + 1} 行外点收起`, await ev(win, `document.querySelector('.row-menu')===null`))
        await wait(30)
        check(`${count} 条第 ${row + 1} 行关菜单也不重新定位`, boundsCalls === bc && heightCalls === hc
          && JSON.stringify(nativeBefore) === JSON.stringify(win.getBounds()))
        // 两次真实 Chromium 指针输入相隔 120ms；第二次必须仍命中 ⋯，仅关闭菜单。
        const p = { x: Math.round(geometry.opener.x + geometry.opener.width / 2), y: Math.round(geometry.opener.y + geometry.opener.height / 2) }
        const initial = result.clicks.length
        const clickMore = () => {
          win.webContents.sendInputEvent({ type: 'mouseMove', ...p })
          win.webContents.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 })
          win.webContents.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 })
        }
        clickMore(); await wait(120)
        const opened = await ev(win, `document.querySelectorAll('.row-more')[${row}].getAttribute('aria-expanded')==='true'`)
        clickMore(); await wait(40)
        const closed = await ev(win, `document.querySelector('.row-menu')===null&&document.querySelectorAll('.row-more')[${row}].getAttribute('aria-expanded')==='false'`)
        check(`${count} 条第 ${row + 1} 行 sendInputEvent 间隔120ms双击只开关菜单无动作`, opened && closed && result.clicks.length === initial,
          { point: p, opened, closed, acts: result.clicks.slice(initial) })
        if (!closed) { await ev(win, `document.querySelector('.mnote').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));true`); await wait(30) }
      }
    }
    const dates = [0, 1, 2].map(days => {
      const at = new Date(); at.setDate(at.getDate() - days); at.setHours(9, 10, 0, 0)
      return { itemId: `date-${days}`, text: ['今天的提醒', '昨天的提醒', '更早的提醒'][days], remindAt: at.toISOString(),
        remindMs: at.getTime(), done: false, type: 'WORK_TASK', domain: 'work', over24h: days > 0 }
    })
    win.webContents.send('reminder:card', { kind: 'missed', cardId: 'local-dates', snooze: ['30 分钟'], rows: dates })
    await wait(100); await shot(win, 'missed-local-dates')
    const times = await ev(win, `[...document.querySelectorAll('.at')].map(e=>({text:e.textContent,width:e.clientWidth,scroll:e.scrollWidth}))`)
    check('日期时间完整且各行共享内容宽度', times.every(t => t.scroll <= t.width) && new Set(times.map(t => t.width)).size === 1, times)
    win.webContents.send('reminder:card', { kind: 'missed', cardId: 'today-width', snooze: ['30 分钟'], rows: dates.slice(0, 1) })
    await wait(40)
    const todayTime = await ev(win, `({text:document.querySelector('.at').textContent,width:document.querySelector('.at').getBoundingClientRect().width})`)
    check('今天时间列按内容收紧', todayTime.text === '09:10' && todayTime.width < 60, todayTime)
    // 首击通过真实 Chromium 输入管线验证；精确 0/599/600ms 边界由 jsdom 假时钟覆盖。
    for (const ms of [100, 700]) for (const label of ['知道了', '稍后']) {
      override = { kind: 'due', cardId: `click-${ms}-${label}`, nth: 1, moreCount: 0, everyMin: 5, maxTimes: 3,
        item: { itemId: 'due', text: '首次点击守卫验证', type: 'WORK_TASK', domain: 'work', status: 'OPEN',
          planDate: null, dueAt: null, remindAt, remindMs: now, closable: true }, snooze: ['30 分钟'] }
      await ev(win, `window.dispatchEvent(new Event('blur'));true`)
      win.webContents.send('reminder:card', override); await wait(ms)
      const initial = result.clicks.length
      const p = await ev(win, `(() => {window.dispatchEvent(new Event('focus'));const b=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')??b.textContent)==='${label}').getBoundingClientRect();return {x:Math.round(b.x+b.width/2),y:Math.round(b.y+b.height/2)};})()`)
      win.webContents.sendInputEvent({ type: 'mouseMove', ...p })
      win.webContents.sendInputEvent({ type: 'mouseDown', ...p, button: 'left', clickCount: 1 })
      win.webContents.sendInputEvent({ type: 'mouseUp', ...p, button: 'left', clickCount: 1 })
      await wait(40)
      const snoozeOpen = await ev(win, `Boolean(document.querySelector('.snooze-menu'))`)
      check(`${ms}ms 首击${label}${ms >= 600 ? '生效' : '被拦'}`, label === '知道了'
        ? result.clicks.length === initial + (ms >= 600 ? 1 : 0) : snoozeOpen === (ms >= 600))
    }
    const widget = makeWindow('widget-preload', 300, 520)
    const day = todayKey(now)
    let prefs = { accelerator: null, status: 'ok', view: 'quad', domain: 'work', pinned: false, open: true }
    const items = [{ id: 'overdue', text: '很长的现场问题标题优先省略保留日期', type: 'SITE_ISSUE', severity: 'high', status: 'OPEN',
      businessDate: day, dueAt: addDays(day, -3), createdBy: 'pc', createdAtMs: now, updatedAtMs: now, statusUpdatedAtMs: now,
      domain: 'work', tags: [], photos: [], timeline: [] }]
    ipcMain.handle('widget:call', (_event, raw) => {
      if (raw.method === 'widget.settings') return { ok: true, value: prefs }
      if (raw.method === 'items.list') return { ok: true, value: items }
      if (raw.method === 'widget.configure') { prefs = { ...prefs, ...raw.params }; return { ok: true, value: prefs } }
      throw new Error(`意外组件 RPC ${raw.method}`)
    })
    await widget.loadFile(join(root, 'dist/renderer/widget.html')); await wait(500)
    const w = await ev(widget, `(() => {
      const chip=document.querySelector('.c'),title=document.querySelector('.r .t'),tabs=document.querySelector('.dom');
      return {narrow:document.querySelector('.wdg').classList.contains('narrow'),chip:chip.textContent,
        dateFull:chip.querySelector('.ct').scrollWidth<=chip.querySelector('.ct').clientWidth,
        titleWidth:title.clientWidth,titleScroll:title.scrollWidth,tabsVisible:getComputedStyle(tabs).display!=='none',
        bodyWidth:document.body.scrollWidth,innerWidth,rect:chip.getBoundingClientRect().toJSON()};})()`)
    result.widget = w
    check('300px 日期完整、标题先省略、域页签保留、无横向溢出', w.narrow && w.chip === '逾期 3 天'
      && w.dateFull && w.titleScroll > w.titleWidth && w.titleWidth > 0 && w.tabsVisible && w.bodyWidth <= w.innerWidth, w)
    await shot(widget, 'widget-300-quad')
    await ev(widget, `document.querySelectorAll('.dom button')[2].click();true`); await wait(100)
    check('300px 域切换实际可用', prefs.domain === 'all')
    await ev(widget, `document.querySelectorAll('.seg button')[1].click();true`); await wait(150)
    await shot(widget, 'widget-300-month')
    check('300px 月历域页签也可见', await ev(widget, `getComputedStyle(document.querySelector('.dom')).display!=='none'`))
    check('原生窗口全程零显示零聚焦', result.showEvents === 0 && result.focusEvents === 0 && windows.every(candidate => !candidate.isVisible() && !candidate.isFocused()))
    result.verdict = result.checks.every(c => c.ok) ? 'pass' : 'fail'
  } catch (error) { result.error = String(error?.stack ?? error); result.verdict = 'error' }
  finally {
    svc?.stop(); db?.close(); for (const win of windows) if (!win.isDestroyed()) win.destroy()
    clearTimeout(watchdog); save(); app.quit()
  }
})
