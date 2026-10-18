// @vitest-environment node
/* 1.4.3 修复C / B01：托盘「今天 / 已逾期」随数据变化实时刷新
 *
 * 钉住的行为：
 *   · 写入成功后托盘计数 ≤1s 更新。所有写入来源都汇进同一条「数据已变更」通路
 *     （main.ts 的 notifyChange —— 组件即时刷新用的 app:changed 广播就挂在那里）：
 *     RPC 写（主窗 / 随手记小窗 / 桌面组件 / 远程浏览器共用 rpc.dispatch）、
 *     同步下行摄取、提醒账本；
 *   · 连续 100 次写只合并成少量重查（≤300ms 合并窗），不随每次写同步查库；
 *   · 删除、完成、改截止日同样刷新；
 *   · 菜单打开时现查本轮不实现；menu-will-show 中更改标签的本次显示效果待上屏确认。
 *
 * 装配测试用仓库既有手法：从 main.ts / ipc.ts 源码切片 transpile 执行真函数，
 * 依赖全桩——挂接没了这条就红，改的不是生产文本的副本。
 */
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { performance } from 'node:perf_hooks'
import { SyncScheduler } from '../src/sync-scheduler.ts'
import { saveSettings, DEFAULT_SETTINGS } from '../src/sync-settings.ts'
import { ownCapabilities, saveSession } from '@core/sync/v2-protocol.ts'
import { storeV2Pending } from '@core/sync/v2-storage.ts'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { openDb, type Db } from '@core/db.ts'
import { ItemService } from '@core/service/items.ts'
import { FilterService } from '@core/service/filters.ts'
import { TemplateService } from '@core/service/templates.ts'
import { Rpc } from '@core/rpc.ts'
import { todayKey } from '@core/domain/date.ts'
import { AppTray, type TrayDeps } from '../src/tray.ts'

const h = vi.hoisted(() => {
  let menu: { label?: string }[] = []
  let menuBuilds = 0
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
    setContextMenu(m: typeof menu) { menu = m; menuBuilds++ }
  }
  return {
    Image, Tray,
    build: (items: typeof menu) => { menu = items; menuBuilds++; return items },
    labels: () => menu.map(m => m.label),
    menuBuilds: () => menuBuilds,
  }
})
vi.mock('electron', () => ({
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Uint8Array) => Buffer.from(b).toString() },
  app: { isPackaged: false }, Tray: h.Tray, Menu: { buildFromTemplate: h.build },
  nativeTheme: { on() {}, off() {} }, nativeImage: { createEmpty: () => new h.Image() },
}))

/* ── 真实装配切片 ─────────────────────────────────────────────────
 * ipc.ts 的 broadcastChange（推到每个窗口 app:changed）与
 * main.ts 的 notifyChange（广播 + 托盘计数重查）都从源码现切现执行。 */
const ipcSrc = readFileSync(join(__dirname, '../src/ipc.ts'), 'utf8')
const mainSrc = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')

const transpile = (src: string): string =>
  ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText

const broadcastJs = transpile(
  ipcSrc.slice(ipcSrc.indexOf('export function broadcastChange(')),
).replace('export ', '')

interface FakeWin {
  isDestroyed(): boolean
  webContents: { send(channel: string, payload: unknown): void }
}

/** main.ts 的 notifyChange：函数体不含行首 `}`，切到第一个 `\n}` 为止。 */
const notifyJs = ((): string => {
  const start = mainSrc.indexOf('function notifyChange(')
  if (start < 0) throw new Error('main.ts 里找不到 notifyChange —— 托盘计数的变更挂接不在了')
  const end = mainSrc.indexOf('\n}', start)
  if (end < 0) throw new Error('main.ts 的 notifyChange 没合上')
  return transpile(mainSrc.slice(start, end + 2))
})()

const makeNotify = (wins: FakeWin[], tray: AppTray | null): ((revision: number) => void) =>
  new Function('CHANGE_CHANNEL', 'BrowserWindow', 'tray', 'agentAccess',
    `${broadcastJs}\n${notifyJs}\nreturn notifyChange`)(
    'app:changed', { getAllWindows: () => wins }, tray, null) as (revision: number) => void

/* ── 夹具 ─────────────────────────────────────────────────────── */
const T = '2026-09-30'
const priorTZ = process.env['TZ']

let db: Db
let tray: AppTray
let rpc: Rpc
let notify: (revision: number) => void
let sends: { channel: string; revision: unknown }[]
let remoteSent: number[]
let seq = 0

const created = (method: string, params: unknown): { item: { id: string } } =>
  rpc.dispatch(method, params, 'local') as { item: { id: string } }

beforeEach(() => {
  process.env['TZ'] = 'Asia/Shanghai'  // 1.4.5 起业务日跟随本机时区：这里的时刻按 +08:00 业务日设计
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-09-30T00:30:00Z'))   // +08:00 业务日 = 2026-09-30

  db = openDb(':memory:')
  db.exec(readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url), 'utf8'))

  const deps: TrayDeps = {
    db, getWindow: () => undefined, showWindow() {}, syncNow() {}, quit() {},
    taskbarTone: { readSync: () => 'light', read: async () => 'light', debounceMs: 300 },
  }
  tray = new AppTray(deps)
  tray.create()                                       // 启动时第一眼：今天 0

  const win: FakeWin = {
    isDestroyed: () => false,
    webContents: { send: (channel, revision) => { sends.push({ channel, revision }) } },
  }
  sends = []
  remoteSent = []
  notify = makeNotify([win], tray)

  const clock = { nowMs: () => Date.now(), today: () => todayKey(Date.now()) }
  const id = () => `fx-${++seq}`
  const svc = new ItemService({ db, clock, ids: { item: id, timeline: id, batch: id } })
  /* main.ts 的 rpc onChange 原文：notifyChange(revision) + remote?.broadcast(revision)。
   * 远程广播钉不钉都行——这里照抄形状，把 SSE 也留个影子。 */
  rpc = new Rpc({
    items: svc,
    filters: new FilterService(db, () => `f-${++seq}`),
    templates: new TemplateService(db, () => `tpl-${++seq}`),
    sync: null, saveFile: null, remote: null,
  }, (revision) => { notify(revision); remoteSent.push(revision) })
})

afterEach(() => {
  tray.destroy()
  db.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  process.env['TZ'] = priorTZ ?? 'Asia/Shanghai'  // 不能 delete：不会回到系统时区
})

/* r1：只替换 Electron 边界；真 HTTP、调度器、引擎和事务。
 * 四种摄取入口分别覆盖 v2、普通兼容、v2 pending 下兼容、ACTIVE 重复 ACCEPT。 */
const syncPaths = ['v2', 'compatible', 'compatible-pending', 'compatible-accept'] as const
type SyncPath = typeof syncPaths[number]

function syncWire(path: SyncPath): string {
  const day = todayKey(Date.now())
  if (path !== 'compatible') saveSession(db, {
    state: 'ACTIVE', offerId: 'r1-session', offered: ['domain_v1', 'my_day_date_v1'],
    features: ['domain_v1', 'my_day_date_v1'], revoked: [],
  })
  if (path === 'compatible-pending') {
    const rowId = Number(db.run("INSERT INTO sync_outbox(at_ms,event,item_id,payload,event_id) VALUES (1,'status','sj-r1-0','{}','r1-event')").lastInsertRowid)
    storeV2Pending(db, {
      version: 2, deliveryId: 'r1-pending', rowIds: [rowId], createdAtMs: Date.now(), successfulPuts: 0, lastPutAtMs: 0,
      envelope: { schema_version: '2.0', protocol_version: '2.0', capabilities: ownCapabilities(),
        generated_at: new Date().toISOString(), delivery_id: 'r1-pending', sync_session_id: 'r1-session',
        features: ['domain_v1', 'my_day_date_v1'], events: [{ event_id: 'r1-event', event: 'status', item_id: 'sj-r1-0', payload: { canonical_status: 'OPEN' } }] },
    })
  }
  return JSON.stringify({ schema_version: path === 'v2' ? '2.0' : '1.0',
    protocol_version: path === 'v2' ? '2.0' : '1.1', capabilities: ownCapabilities(),
    generated_at: new Date().toISOString(), recent_closed: [], tombstones: [],
    ...(path === 'v2' ? { sync_session_id: 'r1-session', snapshot_id: 'r1-snapshot', features: ['domain_v1', 'my_day_date_v1'] } : {}),
    ...(path === 'compatible-accept' || path === 'compatible-pending'
      ? { v2_accept: { offer_id: 'r1-session', features: ['domain_v1', 'my_day_date_v1'] } } : {}),
    items: Array.from({ length: 1000 }, (_, i) => ({ id: `sj-r1-${i}`, canonical_type: 'WORK_TASK',
      canonical_status: 'OPEN', text: `同步${i}`, business_date: day, created_at_ms: 1700000000000,
      updated_at_ms: 1700000000000, status_updated_at_ms: 1700000000000, created_by: 'sj',
      due_at: todayKey(Date.now() - 86400000), due_updated_at_ms: 1700000000000 })),
  })
}

async function withSyncPut(path: SyncPath, throws: boolean,
  check: (scheduler: SyncScheduler, committed: ReturnType<typeof vi.fn>, finished: ReturnType<typeof vi.fn>, committedAt: number) => Promise<void>): Promise<void> {
  vi.useRealTimers()
  const wire = syncWire(path)
  let release!: () => void, arrived!: () => void
  const putSeen = new Promise<void>(resolve => { arrived = resolve })
  const blocker = new Promise<void>(resolve => { release = resolve })
  const server = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.method === 'GET') { res.writeHead(200); res.end(wire) }
      else { arrived(); void blocker.then(() => { res.writeHead(201); res.end() }) }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  db.run("INSERT INTO meta(k,v) VALUES ('cutover_import_at_ms','1')")
  saveSettings(db, { ...DEFAULT_SETTINGS, enabled: true, baseUrl: `http://127.0.0.1:${port}`,
    user: 'synthetic', password: 'synthetic', dir: 'sync', intervalMinutes: 0, dryRunOnly: false })
  let committedAt = 0
  const committed = vi.fn(() => {
    committedAt = performance.now()
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n).toBe(1000)
    if (throws) throw new Error('r1 injected committed callback failure')
    notify(1000001)
  })
  const finished = vi.fn(() => notify(1000002))
  const archiveDir = mkdtempSync(join(tmpdir(), 'p144-tray-archive-'))
  const scheduler = new SyncScheduler({ db, windows: () => [], onCommitted: committed, onChanged: finished,
    archiveDir, today: () => todayKey(Date.now()), deliveryId: () => `r1-d-${++seq}` })
  scheduler.onStatus = st => tray.updateSync(st)
  const running = scheduler.runNow({ dryRun: false })
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([putSeen, new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('20 秒内 PUT 未到达')), 20000)
    })])
    clearTimeout(deadline)
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n).toBe(1000)
    await check(scheduler, committed, finished, committedAt)
    release()
    const report = await running
    expect(report?.outcome).not.toBe('FAILURE')
    expect(report?.ingest?.inserted).toBe(1000)
    expect(report?.pushed).toBe(true)
    if (path === 'compatible-pending') expect(report?.downlink?.envelope.delivery_id).toBe('r1-pending')
    expect(committed).toHaveBeenCalledTimes(1)
    expect(finished).toHaveBeenCalledTimes(1)
  } finally {
    clearTimeout(deadline)
    release()
    try { await running } finally {
      scheduler.stop()
      server.closeAllConnections()
      try {
        await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()))
      } finally { rmSync(archiveDir, { recursive: true, force: true }) }
    }
  }
}

describe('r1 · 摄取已提交不等待后续发送', () => {
  test.each(syncPaths)('%s：PUT 挂起时 ≤1s 托盘已更新', async path => {
    await withSyncPut(path, false, async (scheduler, committed, finished, committedAt) => {
      await vi.waitFor(() => expect(h.labels()).toContain('今天 1000 · 已逾期 1000'), { timeout: 900, interval: 20 })
      const elapsed = performance.now() - committedAt
      expect(elapsed).toBeLessThanOrEqual(1000)
      console.info(`r1 ${path} 提交通知至托盘更新：${Math.round(elapsed)}ms（PUT 仍挂起）`)
      expect(scheduler.status.running).toBe(true)
      expect(committed).toHaveBeenCalledTimes(1)
      expect(finished).not.toHaveBeenCalled()
    })
  }, 30000)

  test.each(syncPaths)('%s：已提交回调抛异常仍完成同步并记日志', async path => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await withSyncPut(path, true, async () => {
      expect(warning).toHaveBeenCalledWith('同步摄取提交通知失败：', expect.objectContaining({ message: 'r1 injected committed callback failure' }))
    })
  }, 30000)
})

describe('B01 · 托盘计数随数据变化刷新', () => {
  test('装配钉住：main.ts 的全部写入来源都汇进 notifyChange', () => {
    /* 三个来源各自的样子钉死——谁把挂接摘了这里当场红 */
    expect(mainSrc).toContain('onChanged: () => notifyChange(++svcRevisionBump)')   // 同步下行摄取
    expect(mainSrc).toContain('onCommitted: () => notifyChange(++svcRevisionBump)') // r1 提交后即时通知
    expect(mainSrc).toContain('broadcast: () => notifyChange(boot!.bump())')         // 提醒账本
    expect(mainSrc).toContain('notifyChange(revision)')                              // RPC 写（组件/远程同路）
  })

  test('RPC 写入成功后 ≤1s 托盘菜单更新，窗口广播照常', () => {
    expect(h.labels()).toContain('今天 0')
    created('items.create', { type: 'WORK_TASK', text: '乙验托盘刷新', myDayDate: T })
    /* 合并窗内不急着查——还没刷新 */
    vi.advanceTimersByTime(299)
    expect(h.labels()).toContain('今天 0')
    vi.advanceTimersByTime(1)
    expect(h.labels()).toContain('今天 1')
    /* 同一条通路：窗口的 app:changed 与远程 SSE 照旧都发了 */
    expect(sends.map(s => s.channel)).toEqual(['app:changed'])
    expect(remoteSent).toEqual([1])
  })

  test('同步下行来源：摄取绕开 ItemService 直接改库，onChanged 汇进同一出口', () => {
    /* 同步引擎改库不走 ItemService —— 直接落行，再按 main.ts 的样子
     * sync.onChanged → notifyChange(++svcRevisionBump) 放一炮 */
    db.run(
      `INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,due_at,my_day_date)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      'sync-1', 'WORK_TASK', 'OPEN', '手机端同步下来的一条', T, 1, 1, 1, 'work', null, T)
    notify(1_000_001)
    vi.advanceTimersByTime(300)
    expect(h.labels()).toContain('今天 1')
    expect(sends.map(s => s.channel)).toEqual(['app:changed'])
  })

  test('100 次连续写合并成少量重查，不随每次写查库', () => {
    const buildsBefore = h.menuBuilds()
    for (let i = 0; i < 100; i++) {
      created('items.create', { type: 'WORK_TASK', text: `批量${i}`, myDayDate: T })
    }
    /* 爆发期间一次都没刷——查询是合并的，不是每笔写同步查一次 */
    expect(h.menuBuilds()).toBe(buildsBefore)
    vi.advanceTimersByTime(300)
    expect(h.menuBuilds()).toBeLessThanOrEqual(buildsBefore + 2)   // 实际恰 1 次
    expect(h.labels()).toContain('今天 100')
  })

  test('完成 / 改截止日 / 删除都跟着刷', () => {
    const a = created('items.create', { type: 'WORK_TASK', text: 'a', myDayDate: T }).item.id
    const b = created('items.create', { type: 'WORK_TASK', text: 'b', dueAt: '2026-09-29' }).item.id
    const c = created('items.create', { type: 'WORK_TASK', text: 'c', dueAt: T }).item.id
    vi.advanceTimersByTime(300)
    expect(h.labels()).toContain('今天 3 · 已逾期 1')

    rpc.dispatch('items.setStatus', { id: a, status: 'DONE' }, 'local')
    vi.advanceTimersByTime(300)
    expect(h.labels()).toContain('今天 2 · 已逾期 1')

    /* b 的截止日改到明天：出今天池、也不算逾期 */
    rpc.dispatch('items.patch', { id: b, dueAt: '2026-10-01' }, 'local')
    vi.advanceTimersByTime(300)
    expect(h.labels()).toContain('今天 1')

    rpc.dispatch('items.delete', { id: c }, 'local')
    vi.advanceTimersByTime(300)
    expect(h.labels()).toContain('今天 0')
  })

  test('托盘还没建起来时通知无害；已销毁后挂着的定时器不再刷', () => {
    const orphan = makeNotify([], null)
    expect(() => orphan(7)).not.toThrow()

    created('items.create', { type: 'WORK_TASK', text: '临走一笔', myDayDate: T })
    tray.destroy()
    const builds = h.menuBuilds()
    vi.advanceTimersByTime(1000)
    expect(h.menuBuilds()).toBe(builds)
  })
})
