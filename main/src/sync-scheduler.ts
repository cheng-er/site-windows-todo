/* 同步调度 —— 什么时候跑一轮
 *
 * 逻辑本身（拉/摄取/组/推）在 `core/src/sync/engine.ts` 且有 71 项测试守着。
 * 这里只管三件事：**多久跑一次 · 失败了怎么退避 · 状态怎么告诉界面**。
 */

import type { BrowserWindow } from 'electron'
import type { Db } from '@core/db.ts'
import {
  DOWNLINK_FILE, runSync, stuckFrom, summarize,
  type StuckDelivery, type SyncReport,
} from '@core/sync/engine.ts'
import { decideAbandon, readPendingDownlink, abandonPendingInTx } from '@core/sync/pending.ts'
import { createWebdavClient, davFor, type WebdavClient } from '@core/sync/webdav.ts'
import { isConfigured, loadSettings } from './sync-settings.ts'
import { archiveDryRun } from '@core/sync/dryrun-archive.ts'
import { acknowledgeV2, visibleV2, revokeSession, type SyncAcknowledge } from '@core/sync/v2-storage.ts'

export const SYNC_STATUS_CHANNEL = 'app:sync-status'

export interface SyncStatus {
  protocol?: ReturnType<typeof visibleV2>
  /** 同步已开启且配置齐全。协商状态只在它为真时才对界面有意义——
   *  没开/没配时协议会话根本不协商，托盘和设置页拿它决定显不显协商状态。 */
  syncConfigured: boolean
  /** 最近一轮因协议/能力/暂停而保留的改动，独立于可发积压。 */
  gatedCount?: number
  running: boolean
  /** 上一轮的结果摘要（人话一行） */
  lastSummary: string
  lastOutcome: SyncReport['outcome'] | 'NEVER'
  lastAtMs: number
  /** 连续失败次数，用来算退避 */
  consecutiveFailures: number
  /** 下一次预计什么时候跑；0 = 没有安排 */
  nextAtMs: number
  /** 写闸是不是关着（只试跑）。托盘和设置页都要显示——见 `sync-settings.ts` 的理由。 */
  dryRunOnly: boolean
  /**
   * 待确认批次卡住了（R0-b）。`null` = 没卡。
   *
   * **卡住不是失败**：信封每轮都 PUT 成功，只是手机一直不确认。
   * 所以它不走 `consecutiveFailures`，也不该影响退避——重投同一个信封
   * 本来就该按正常间隔继续跑。它需要的是**被看见**，不是被重试。
   */
  stuck: StuckDelivery
}

export interface SchedulerDeps {
  db: Db
  windows: () => BrowserWindow[]
  /** 变更广播用的，摄取会改库 */
  onChanged: () => void
  /** 摄取已提交的即时通知；完整同步结束时原有 onChanged 仍保留。 */
  onCommitted?: () => void
  /** dry-run 存档目录。阶段 6 逐日比对的原料就落在这儿。 */
  archiveDir: string
  /** 业务日。ingest 的 repeat B 分支要用；由 main 从 clock 传入，与 service 同源。 */
  today: () => string
  /** 由 main 注入的唯一 delivery ID 生成器；core 不自行读随机数。 */
  deliveryId: () => string
}

/**
 * 失败退避。
 *
 * 云盘挂了、密码错了、网断了——不退避的话每 2 分钟撞一次墙，
 * 日志刷满、流量白费，而且**真正恢复的那一刻反而看不出来**
 * （满屏都是失败，多一条少一条没区别）。
 *
 * 上限 30 分钟：再长就会让「网恢复了但要等半小时才同步」变成新的抱怨。
 */
const BACKOFF_MS = [0, 30_000, 2 * 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000]
const backoffFor = (failures: number): number =>
  BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]!

export class SyncScheduler {
  /** 状态变了通知谁（托盘用）。**不上事件总线**——只有一个订阅者，一个字段就够。 */
  onStatus: ((s: SyncStatus) => void) | null = null
  readonly #deps: SchedulerDeps
  #timer: NodeJS.Timeout | null = null
  #closing = false
  #pending: Promise<SyncReport | null> | null = null
  #abort: AbortController | null = null
  #status: SyncStatus = {
    running: false, lastSummary: '', lastOutcome: 'NEVER',
    lastAtMs: 0, consecutiveFailures: 0, nextAtMs: 0, dryRunOnly: true,
    stuck: null, syncConfigured: false,
  }

  constructor(deps: SchedulerDeps) { this.#deps = deps }

  get status(): SyncStatus {
    if (this.#closing) return { ...this.#status }
    return {
      ...this.#status,
      protocol: visibleV2(this.#deps.db),
      syncConfigured: isConfigured(loadSettings(this.#deps.db)),
    }
  }

  /** 启动。配置没齐就只是待命，不报错也不重试。 */
  start(): void {
    this.#schedule(5_000)     // 开机后先等一会，别和启动自检抢
  }

  stop(): void {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    this.#status.nextAtMs = 0
  }

  /** 永久停止生产并等待当前同步（含已提交后的记录/广播）结束，供退出时关闭数据库。 */
  async shutdown(): Promise<void> {
    this.#closing = true
    this.stop()
    this.#abort?.abort()
    await this.#pending
  }

  /** 手动触发。**忽略退避**——用户按了按钮就是要现在试。 */
  async runNow(opts: { dryRun?: boolean } = {}): Promise<SyncReport | null> {
    return await this.#run({ dryRun: opts.dryRun ?? false, manual: true })
  }

  #schedule(ms: number): void {
    if (this.#closing) return
    if (this.#timer) clearTimeout(this.#timer)
    this.#status.nextAtMs = Date.now() + ms
    this.#timer = setTimeout(() => { void this.#tick() }, ms)
    this.#timer.unref?.()
  }

  async #tick(): Promise<void> {
    await this.#run({ dryRun: false, manual: false })
    if (this.#closing) return

    const s = loadSettings(this.#deps.db)
    if (!isConfigured(s) || s.intervalMinutes <= 0) {
      /* 没配好或设成只手动：**不排下一次，但也不算失败**。
       * 配置改了之后由 `reschedule()` 重新启动。 */
      this.#status.nextAtMs = 0
      this.#timer = null
      return
    }
    const base = s.intervalMinutes * 60_000
    this.#schedule(Math.max(base, backoffFor(this.#status.consecutiveFailures)))
  }

  /** 用户在设置里点了「知道了」。标完立刻把新的未处理条数推给窗口和托盘。 */
  acknowledge(input: SyncAcknowledge): { acknowledged: number } {
    const result = acknowledgeV2(this.#deps.db, input)
    this.#emit()
    return result
  }

  /** 配置变了之后调，立刻按新配置重排。 */
  reschedule(): void {
    if (this.#closing) return
    const s = loadSettings(this.#deps.db)
    if (!isConfigured(s) || s.intervalMinutes <= 0) this.stop()
    else this.#schedule(1_000)
    // 配置切换也刷新托盘/窗口；关闭同步或只手动时不能等一次不存在的定时同步。
    this.#emit()
  }

  #run(opts: { dryRun: boolean; manual: boolean }): Promise<SyncReport | null> {
    if (this.#closing || this.#pending) return Promise.resolve(null)
    const abort = new AbortController()
    this.#abort = abort
    const task = this.#performRun(opts, abort.signal).finally(() => { this.#pending = null; this.#abort = null })
    this.#pending = task
    return task
  }

  async #performRun(opts: { dryRun: boolean; manual: boolean }, signal: AbortSignal): Promise<SyncReport | null> {
    if (this.#status.running) return null      // 上一轮还没完，别叠
    const s = loadSettings(this.#deps.db)

    if (!isConfigured(s)) {
      this.#status.lastSummary = s.enabled ? '云盘账号未填写完整' : '同步未开启'
      this.#status.lastOutcome = 'SKIPPED'
      this.#emit()
      return null
    }

    this.#status.running = true
    this.#status.dryRunOnly = s.dryRunOnly
    this.#emit()

    try {
      const base: WebdavClient = createWebdavClient({
        baseUrl: s.baseUrl, user: s.user, password: s.password, dir: s.dir,
        signal,
      })
      /* **唯一的写闸。** 不在这里写 `opts.dryRun ? … : base`——
       * 那样定时 tick（它传 dryRun:false）就绕过了配置里的长期闸，
       * 而那正是「配好凭据两分钟后往真云盘 PUT」的来路。 */
      const dav = davFor(base, {
        dryRunOnly: s.dryRunOnly,
        requestedDryRun: opts.dryRun,
      })
      const report = await runSync({
        db: this.#deps.db,
        dav,
        nowMs: () => Date.now(),
        today: this.#deps.today,
        makeDeliveryId: this.#deps.deliveryId,
        protocolV2: true,
        onCommitted: this.#deps.onCommitted,
      })

      /* 试跑存档：把「本该写什么」连同「云上现在是什么」一起落盘。
       * 阶段 6 的逐日比对全靠它——引擎那边特意保留了组装结果
       * （`engine.ts` 的 dry-run 分支），但**调度器原先把它扔了**，
       * 只留一行摘要。摘要比对不出差异。
       *
       * 云上那份要单独取一次：引擎只读 `上行.json`，不读 `下行.json`。
       * 取它是纯读操作，闸不闸都安全。 */
      if (!signal.aborted && report.dryRun && report.downlink) {
        await archiveDryRun({
          dir: this.#deps.archiveDir,
          nowMs: Date.now(),
          proposed: report.downlink.envelope,
          actual: await peekActual(base),
          ingest: report.ingest,
          uplink: report.uplink,
        })
      }

      this.#status.lastSummary = summarize(report)
      this.#status.lastOutcome = report.outcome
      this.#status.lastAtMs = Date.now()
      this.#status.consecutiveFailures =
        report.outcome === 'FAILURE' ? this.#status.consecutiveFailures + 1 : 0
      /* **只更新显示，不碰退避**——见 `SyncStatus.stuck` 的注释。 */
      this.#status.stuck = stuckFrom(report)
      this.#status.gatedCount = report.gatedCount
      this.#status.protocol = visibleV2(this.#deps.db)

      /* 摄取会改库，界面要重拉。**即使这一轮什么都没变也发**——
       * 判断「变没变」要比对，比对的成本比多拉一次高。 */
      if (report.ingest && (report.ingest.inserted || report.ingest.updated || report.ingest.tombstoned)) {
        this.#deps.onChanged()
      }
      console.log(`  同步：${this.#status.lastSummary}`)
      return report
    } catch (e) {
      /* 引擎自己不抛（它把失败收进 report），走到这里说明是更外层的问题，
       * 比如配置里 baseUrl 根本不是个 URL。**同样不能让应用崩。** */
      this.#status.lastSummary = '同步没有完成，请重试。'
      this.#status.lastOutcome = 'FAILURE'
      this.#status.lastAtMs = Date.now()
      this.#status.consecutiveFailures++
      console.error('同步失败原始诊断：', e)
      return null
    } finally {
      this.#status.running = false
      this.#emit()
    }
  }

  /**
   * **人工逃生通道 —— 全仓唯一清 pending 的调用点。**
   *
   * 只由设置页那个按钮触发。**不要**在启动流程、定时轮、重试里调它：
   * 自动放弃会把「手机确实没收到」和「ACK 丢了」混为一谈，
   * 而 R0 的整个意义就是不让这两者混。
   *
   * 事件一条都不丢：只删 pending 标记，`rowIds` 保持 `delivered = 0`，
   * 下一轮 `buildDownlink` 会把它们连同后面的积压一起重新组装成新 delivery。
   * 代价是手机可能重复收到这一批——手机端 `applyEvent` 是事件级幂等的
   * （`RecordChangeCoordinator.kt` 有显式 IDEMPOTENT_NOOP 分支），所以安全。
   */
  abandonPendingDelivery(): {
    abandoned: boolean
    deliveryId: string | null
    events: number
    reason?: 'running' | 'none'
  } {
    /* **同步正在跑的时候不许放弃。**
     *
     * 界面上那个按钮有 `disabled`，但它是拉回来的状态快照，
     * 而且 `window.confirm` 弹出来之后**不会重判** —— 弹窗一开可能停几十秒，
     * 这期间定时轮完全可能起一轮。
     *
     * 撞上了会怎样：这里把 pending 删掉，在途的那一轮 PUT 完之后
     * 照样执行 `writePendingDownlink(nextPending)`，**把刚删掉的 pending 又写回去**。
     * 表现是「按了放弃，什么也没发生」，而且没有任何提示。
     *
     * 守卫放在这里而不是界面上：界面的判断永远是快照，**主进程手上才有真值**。 */
    const decision = decideAbandon(readPendingDownlink(this.#deps.db), this.#status.running)
    if (!decision.ok) {
      return { abandoned: false, deliveryId: null, events: 0, reason: decision.reason }
    }
    const pending = decision.pending

    /* 清 pending 与记进已了结环必须同一事务。单语句在 SQLite 里是原子的，
     * 但 F2 加了第二次写之后就真的需要事务；也和 engine 结算路径写法一致，
     * 免得读代码时误判成有竞态。 */
    if (pending.version === 2) revokeSession(this.#deps.db, 'USER_ABANDONED_DELIVERY')
    else abandonPendingInTx(this.#deps.db, pending.deliveryId)

    /* 审计日志。放弃一个批次是**人做的、有后果的**动作，
     * 出了问题要能回答「谁在什么时候放弃了哪一批、当时卡了多久」。 */
    console.log(
      `  同步：人工放弃待确认批次 ${pending.deliveryId}`
      + `（${pending.rowIds.length} 条事件 · 已重投 ${pending.successfulPuts} 次`
      + ` · 已卡 ${Math.floor((Date.now() - pending.createdAtMs) / 3_600_000)} 小时）`
      + ' —— 事件保留，下一轮以新 delivery_id 重发',
    )

    this.#status.stuck = null
    /* 界面只给人话（A61）；批次号留在上面的日志里 */
    this.#status.lastSummary = `已重新发送 ${pending.rowIds.length} 条改动。`
    this.#emit()
    return { abandoned: true, deliveryId: pending.deliveryId, events: pending.rowIds.length }
  }

  #emit(): void {
    if (this.#closing) return
    const st = this.status
    for (const w of this.#deps.windows()) {
      if (!w.isDestroyed()) w.webContents.send(SYNC_STATUS_CHANNEL, st)
    }
    this.onStatus?.(st)
  }
}

/**
 * 读一次云上现有的 `下行.json`（老 C# 版写的那份）。
 *
 * **读失败不算错**：文件可能还不存在（老版本轮没写）、网络可能刚断。
 * 存档里 `actual` 为 null 时，比对脚本会**明说「这一轮没有对照」**，
 * 而不是把它当成「零差异」——那种谎报比没有存档更糟。
 */
async function peekActual(dav: WebdavClient): Promise<unknown> {
  try {
    const raw = await dav.get(DOWNLINK_FILE)
    return raw === null ? null : JSON.parse(raw)
  } catch {
    return null
  }
}
