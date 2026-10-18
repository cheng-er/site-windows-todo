// @vitest-environment node
/* 1.4.5 换日时钟：本机零点、时区变化、resume 时发换日事件；托盘与提醒调度订阅它。
 *
 * 全文件在太平洋时间下跑（forks 池里运行时改 TZ 立即生效），结束时还原成之前的显式值——
 * 不能 delete（不会回到系统时区），不能设成 ''（会变成 UTC）。
 * 太平洋 2026：03-08 当天 23 小时，11-01 当天 25 小时。北京零点 = 太平洋 08:00/09:00。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { openDb, type Db } from '@core/db.ts'
import { DayClock, detectSystemZone, isUsableZone, resolveBusinessZone, type DayChange } from '../src/day-clock.ts'
import { AppTray, WM_TIMECHANGE, hookTimeChange } from '../src/tray.ts'
import { ReminderService } from '../src/reminder-service.ts'

const h = vi.hoisted(() => {
  let menu: { label?: string }[] = []
  class Image {
    addRepresentation() {}
    isEmpty() { return false }
    getScaleFactors() { return [1, 2] }
    setTemplateImage() {}
  }
  class Tray {
    setImage() {}
    setToolTip() {}
    on() {}
    destroy() {}
    setContextMenu(m: typeof menu) { menu = m }
  }
  return { Image, Tray, build: (items: typeof menu) => { menu = items; return items }, labels: () => menu.map(m => m.label) }
})
vi.mock('electron', () => ({
  app: { isPackaged: false }, Tray: h.Tray, Menu: { buildFromTemplate: h.build },
  nativeTheme: { on() {}, off() {} }, nativeImage: { createEmpty: () => new h.Image() },
  Notification: { isSupported: () => false }, screen: {},
}))

const PACIFIC = 'America/Los_Angeles'
const priorTZ = process.env['TZ']
beforeAll(() => { process.env['TZ'] = PACIFIC })
afterAll(() => { process.env['TZ'] = priorTZ ?? 'Asia/Shanghai' })

const HOUR = 3_600_000
/** 太平洋（当前本机）表面时刻 → 毫秒 */
const local = (day: string, hm: string): number => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const [hh, mm] = hm.split(':').map(Number) as [number, number]
  return new Date(y, m - 1, d, hh, mm).getTime()
}

let clocks: DayClock[] = []
function makeClock(opts: ConstructorParameters<typeof DayClock>[0] = {}) {
  const events: DayChange[] = []
  const c = new DayClock({ checkEveryMs: 0, log: () => {}, ...opts })
  c.onChange(e => { events.push(e) })
  clocks.push(c)
  return { c, events }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  for (const c of clocks) c.stop()
  clocks = []
  vi.useRealTimers()
  process.env['TZ'] = PACIFIC
})

describe('零点：按本机零点换日', () => {
  test('北京零点（太平洋 09:00）不换，本机 00:00 换', () => {
    vi.setSystemTime(local('2026-10-11', '08:00'))
    const { c, events } = makeClock()
    c.start()
    expect(c.today).toBe('2026-10-11')
    vi.advanceTimersByTime(2 * HOUR)                 // 过了太平洋 09:00 = 北京 10-12 00:00
    expect(events).toEqual([])
    vi.advanceTimersByTime(local('2026-10-12', '00:00') - Date.now() - 1)
    expect(events).toEqual([])
    vi.advanceTimersByTime(1)
    expect(events.map(e => [e.reason, e.previousDay, e.today])).toEqual([['midnight', '2026-10-11', '2026-10-12']])
    expect(events[0]!.zone).toBe(PACIFIC)
    // 下一天的零点照样来
    vi.advanceTimersByTime(24 * HOUR)
    expect(events.map(e => e.today)).toEqual(['2026-10-12', '2026-10-13'])
  })

  test('03-08 当天 23 小时：定时器正好落在 03-09 本机 00:00', () => {
    vi.setSystemTime(local('2026-03-08', '00:00'))
    const { c, events } = makeClock()
    c.start()
    vi.advanceTimersByTime(23 * HOUR - 1)
    expect(events).toEqual([])
    vi.advanceTimersByTime(1)
    expect(events.map(e => e.today)).toEqual(['2026-03-09'])
    expect(Date.now()).toBe(Date.parse('2026-03-09T07:00:00Z'))
  })

  test('11-01 当天 25 小时：定时器正好落在 11-02 本机 00:00', () => {
    vi.setSystemTime(local('2026-11-01', '00:00'))
    const { c, events } = makeClock()
    c.start()
    vi.advanceTimersByTime(25 * HOUR - 1)
    expect(events).toEqual([])
    vi.advanceTimersByTime(1)
    expect(events.map(e => e.today)).toEqual(['2026-11-02'])
    expect(Date.now()).toBe(Date.parse('2026-11-02T08:00:00Z'))
  })

  test('兜底比对：系统时钟跳过零点而定时器没到 → 下一次比对发 clock', () => {
    vi.setSystemTime(local('2026-10-11', '10:00'))
    const { c, events } = makeClock({ checkEveryMs: 60_000 })
    c.start()
    vi.setSystemTime(local('2026-10-12', '10:00'))   // 时钟被拨了一天，定时器还挂在原处
    vi.advanceTimersByTime(60_000)
    expect(events.map(e => [e.reason, e.today])).toEqual([['clock', '2026-10-12']])
    expect(c.check()).toBe(false)                     // 已经对齐，不重复发
  })

  test('stop 以后不再发；监听者抛错不影响其他监听者', () => {
    vi.setSystemTime(local('2026-10-11', '23:00'))
    const { c, events } = makeClock()
    const after: string[] = []
    c.onChange(() => { throw new Error('坏监听者') })
    const off = c.onChange(e => { after.push(e.today) })
    c.start()
    vi.advanceTimersByTime(HOUR)
    expect(events.length).toBe(1)
    expect(after).toEqual(['2026-10-12'])
    off()
    c.stop()
    vi.advanceTimersByTime(48 * HOUR)
    expect(events.length).toBe(1)
  })
})

describe('时区变化（WM_TIMECHANGE）', () => {
  test('新进程 TZ 未赋：启动固定 Date 不发事件，Intl 先变后仍切 TZ 一次', () => {
    const bundle = buildSync({ entryPoints: [join(__dirname, '../src/day-clock.ts')], bundle: true,
      write: false, platform: 'node', format: 'cjs', alias: { '@core': join(__dirname, '../../core/src') } })
    const env = { ...process.env }
    // 仅移除子进程的继承值，不删除本测试进程的 TZ，也不改系统时区。
    delete env['TZ']
    const probe = `
      (async () => {
        const unset = process.env.TZ === undefined
        let zone = Intl.DateTimeFormat().resolvedOptions().timeZone
        const initial = zone, events = [], logs = []
        const c = new module.exports.DayClock({ currentZone: () => zone, detectZone: async () => zone,
          now: () => Date.parse('2026-10-12T11:00:00Z'), checkEveryMs: 0, log: msg => logs.push(msg) })
        c.onChange(e => events.push(e))
        c.start()
        const startup = { tz: process.env.TZ, events: events.length, logs: logs.length }
        zone = initial === 'Pacific/Kiritimati' ? 'America/Los_Angeles' : 'Pacific/Kiritimati'
        await c.refreshZone('timechange')
        await c.refreshZone('timechange')
        c.stop()
        process.stdout.write(JSON.stringify({ unset, initial, startup, target: zone, tz: process.env.TZ, events, logs }))
      })().catch(e => { console.error(e); process.exitCode = 1 })`
    const r = JSON.parse(execFileSync(process.execPath, ['-e', bundle.outputFiles[0]!.text + probe],
      { env, windowsHide: true, encoding: 'utf8', timeout: 10_000 }))
    expect(r.unset).toBe(true)
    expect(r.startup).toEqual({ tz: r.initial, events: 0, logs: 0 })
    expect(r.tz).toBe(r.target)
    expect(r.events).toHaveLength(1)
    expect(r.events[0]).toMatchObject({ reason: 'timezone', previousZone: r.initial, zone: r.target })
    expect(r.logs).toEqual([`换日时钟：系统时区 ${r.initial} → ${r.target}（timechange）`])
  })

  test.each(['timechange', 'resume'])('Intl 名已变、TZ 未赋新值：%s 仍切 Date 时区且只发一次 timezone', async source => {
    vi.setSystemTime(Date.parse('2026-10-12T11:00:00Z'))
    let intlZone = PACIFIC
    const target = 'Pacific/Kiritimati'
    const applyZone = vi.fn((zone: string) => { process.env['TZ'] = zone })
    const log = vi.fn()
    const { c, events } = makeClock({ currentZone: () => intlZone, detectZone: async () => target, applyZone, log })
    c.start()
    // 模拟 Electron：Intl 先跟上系统，Date 仍用旧偏移；尚未调用 applyZone。
    intlZone = target
    if (source === 'resume') await c.resume()
    else { c.timeChanged(); c.timeChanged(); await vi.advanceTimersByTimeAsync(500) }
    expect(applyZone).toHaveBeenCalledExactlyOnceWith(target)
    expect(c.today).toBe('2026-10-13')
    expect(events.map(e => [e.reason, e.previousZone, e.zone])).toEqual([['timezone', PACIFIC, target]])
    expect(log).toHaveBeenCalledExactlyOnceWith(`换日时钟：系统时区 ${PACIFIC} → ${target}（${source}）`)
    await c.refreshZone(source)
    expect(applyZone).toHaveBeenCalledTimes(1)
    expect(events).toHaveLength(1)
  })

  test('系统换到东八区：切 TZ、发 timezone、零点定时器改挂北京零点；连发合并成一次读取', async () => {
    vi.setSystemTime(Date.parse('2026-10-11T17:00:00Z'))   // 太平洋 10-11 10:00 = 北京 10-12 01:00
    const detectZone = vi.fn(async () => 'Asia/Shanghai')
    const { c, events } = makeClock({ detectZone })
    c.start()
    expect(c.today).toBe('2026-10-11')
    c.timeChanged(); c.timeChanged(); c.timeChanged()
    await vi.advanceTimersByTimeAsync(500)
    expect(detectZone).toHaveBeenCalledTimes(1)
    expect(process.env['TZ']).toBe('Asia/Shanghai')
    expect(events.map(e => [e.reason, e.previousDay, e.today, e.previousZone, e.zone]))
      .toEqual([['timezone', '2026-10-11', '2026-10-12', PACIFIC, 'Asia/Shanghai']])
    // 下一个零点是北京 10-13 00:00 = 2026-10-12T16:00Z
    await vi.advanceTimersByTimeAsync(Date.parse('2026-10-12T16:00:00Z') - Date.now() - 1)
    expect(events.length).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(events.map(e => e.reason)).toEqual(['timezone', 'midnight'])
    expect(c.today).toBe('2026-10-13')
  })

  test('同一时区、同一天（自动对时）：不发事件，只重挂定时器', async () => {
    vi.setSystemTime(local('2026-10-11', '10:00'))
    const { c, events } = makeClock({ detectZone: async () => PACIFIC })
    c.start()
    c.timeChanged()
    await vi.advanceTimersByTimeAsync(500)
    expect(events).toEqual([])
    expect(process.env['TZ']).toBe(PACIFIC)
  })

  test('读不到或不认得的时区名：不切 TZ、不发事件', async () => {
    vi.setSystemTime(local('2026-10-11', '10:00'))
    for (const detectZone of [async () => null, async () => 'Not/AZone', async () => { throw new Error('x') }]) {
      const { c, events } = makeClock({ detectZone })
      c.start()
      await c.refreshZone('test')
      expect(events).toEqual([])
      expect(process.env['TZ']).toBe(PACIFIC)
    }
  })

  test('没 start 时 WM_TIMECHANGE 忽略', async () => {
    const detectZone = vi.fn(async () => 'Asia/Shanghai')
    const { c } = makeClock({ detectZone })
    c.timeChanged()
    await vi.advanceTimersByTimeAsync(1000)
    expect(detectZone).not.toHaveBeenCalled()
  })

  test('hookTimeChange 钩的是 WM_TIMECHANGE（0x001E），只在 Windows 上钩', () => {
    expect(WM_TIMECHANGE).toBe(0x001e)
    const hooked: number[] = []
    let fire: (() => void) | undefined
    const win = { hookWindowMessage: (msg: number, cb: () => void) => { hooked.push(msg); fire = cb } }
    const calls: string[] = []
    hookTimeChange(win as never, () => { calls.push('changed') })
    if (process.platform === 'win32') {
      expect(hooked).toEqual([0x001e])
      fire!()
      expect(calls).toEqual(['changed'])
    } else {
      expect(hooked).toEqual([])
    }
  })
})

describe('resume', () => {
  test('无论变没变都发一次；睡眠中换了时区则发 timezone', async () => {
    vi.setSystemTime(local('2026-10-11', '10:00'))
    let zone = PACIFIC
    const { c, events } = makeClock({ detectZone: async () => zone })
    c.start()
    await c.resume()
    expect(events.map(e => e.reason)).toEqual(['resume'])
    zone = 'Asia/Tokyo'
    await c.resume()
    expect(events.map(e => [e.reason, e.zone])).toEqual([['resume', PACIFIC], ['timezone', 'Asia/Tokyo']])
    expect(process.env['TZ']).toBe('Asia/Tokyo')
  })
})

describe('detectSystemZone：子进程读系统时区', () => {
  test('子进程环境去掉 TZ、以 ELECTRON_RUN_AS_NODE 运行，输出去空白', async () => {
    let seen: { file: string; args: string[]; env: NodeJS.ProcessEnv } | undefined
    const zone = await detectSystemZone('C:\\app\\闪记.exe', (file, args, opts, cb) => {
      seen = { file, args, env: opts.env }
      cb(null, ' Asia/Kolkata\r\n')
    })
    expect(zone).toBe('Asia/Kolkata')
    expect(seen!.file).toBe('C:\\app\\闪记.exe')
    expect(seen!.env['TZ']).toBeUndefined()
    expect(seen!.env['ELECTRON_RUN_AS_NODE']).toBe('1')
    expect(seen!.args[0]).toBe('-e')
  })

  test('出错、输出不是时区名、抛异常：一律 null', async () => {
    expect(await detectSystemZone('x', (_f, _a, _o, cb) => { cb(new Error('timeout'), '') })).toBeNull()
    expect(await detectSystemZone('x', (_f, _a, _o, cb) => { cb(null, 'garbage zone') })).toBeNull()
    expect(await detectSystemZone('x', () => { throw new Error('spawn EPERM') })).toBeNull()
  })

  test('isUsableZone', () => {
    expect(isUsableZone('America/Los_Angeles')).toBe(true)
    expect(isUsableZone('')).toBe(false)
    expect(isUsableZone('Mars/Base')).toBe(false)
    expect(isUsableZone(undefined)).toBe(false)
  })
})

const SCHEMA = readFileSync(join(__dirname, '../../core/schema/001-init.sql'), 'utf8')

describe('托盘订阅换日', () => {
  let db: Db
  let tray: AppTray | undefined
  beforeEach(() => {
    db = openDb(':memory:')
    db.exec(SCHEMA)
  })
  afterEach(() => { tray?.destroy(); tray = undefined; db.close() })

  test('本机零点「今天」件数立刻更新，不等数据变化；北京零点不动', () => {
    vi.setSystemTime(local('2026-10-11', '07:00'))
    db.run(`INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,
      status_updated_at_ms,domain,due_at,my_day_date) VALUES('t','WORK_TASK','OPEN','明天的事','2026-10-11',1,1,1,'work',null,'2026-10-12')`)
    const { c } = makeClock()
    c.start()
    tray = new AppTray({ db, getWindow: () => undefined, showWindow() {}, syncNow() {}, quit() {},
      taskbarTone: { readSync: () => 'light', read: async () => 'light', debounceMs: 300 },
      subscribeDay: fn => c.onChange(() => { fn() }) })
    tray.create()
    expect(h.labels()).toContain('今天 0')
    vi.advanceTimersByTime(3 * HOUR)                   // 太平洋 10:00，北京已是 10-12
    expect(h.labels()).toContain('今天 0')
    vi.advanceTimersByTime(local('2026-10-12', '00:00') - Date.now())
    expect(h.labels()).toContain('今天 1')
  })

  test('destroy 以后退订', () => {
    vi.setSystemTime(local('2026-10-11', '23:00'))
    const { c } = makeClock()
    c.start()
    let subs = 0
    tray = new AppTray({ db, getWindow: () => undefined, showWindow() {}, syncNow() {}, quit() {},
      taskbarTone: { readSync: () => 'light', read: async () => 'light', debounceMs: 300 },
      subscribeDay: fn => { subs++; const off = c.onChange(() => { fn() }); return () => { subs--; off() } } })
    tray.create()
    expect(subs).toBe(1)
    tray.destroy()
    expect(subs).toBe(0)
    tray = undefined
  })
})

describe('提醒调度订阅换日', () => {
  test('开机收集之前不抢先；之后换日立刻跑一轮；stop 以后不跑', () => {
    vi.setSystemTime(local('2026-10-11', '07:00'))
    const db = openDb(':memory:')
    db.exec(SCHEMA)
    const svc = new ReminderService({
      db, items: {} as never, createWin: () => { throw new Error('不该建卡') },
      notify() {}, focusItem() {}, openMyDay() {}, trayDot() {}, broadcast() {},
      workArea: () => ({ x: 0, y: 0, width: 1920, height: 1080 }), nowMs: () => Date.now(), pollMs: 0,
    })
    const tick = vi.spyOn(svc, 'tick')
    svc.dayChanged()
    expect(tick).not.toHaveBeenCalled()
    svc.bootTick()
    tick.mockClear()
    svc.dayChanged()
    expect(tick).toHaveBeenCalledTimes(1)
    svc.stop()
    svc.dayChanged()
    expect(tick).toHaveBeenCalledTimes(1)
    db.close()
  })
})

test('1.6 设置默认北京，洛杉矶环境切换设置立即广播，同行时区也广播', async () => {
  vi.setSystemTime('2026-10-17T15:59:59Z')
  let zone = 'Asia/Shanghai'
  const { c, events } = makeClock({ detectZone: async () => zone })
  c.start()
  await c.refreshZone('setting')
  expect(c.zone).toBe('Asia/Shanghai')
  vi.advanceTimersByTime(1000)
  expect(c.today).toBe('2026-10-18')
  expect(events.at(-1)?.reason).toBe('midnight')
  zone = PACIFIC
  await c.refreshZone('setting')
  expect(c.today).toBe('2026-10-17')
  const count = events.length
  await c.refreshZone('setting')
  expect(events.length).toBe(count + 1)
})

test('日期时区默认及升级缺省均为北京；本机探测失败拒绝切换', async () => {
  const detect = vi.fn(async () => PACIFIC)
  expect(await resolveBusinessZone(undefined, detect)).toBe('Asia/Shanghai')
  expect(await resolveBusinessZone('beijing', detect)).toBe('Asia/Shanghai')
  expect(detect).not.toHaveBeenCalled()
  expect(await resolveBusinessZone('local', detect)).toBe(PACIFIC)
  await expect(resolveBusinessZone('local', async () => null)).rejects.toThrow('没能读取本机时区')
})
