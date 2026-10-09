/* 同步引擎 —— 一轮同步的编排
 *
 *   拉上行 → 摄取 → 组下行 → pending → PUT → 手机 ACK → 标 delivered
 *
 * **所有网络 I/O 都在事务之外**（`docs/architecture/01-架构-进程分工与传输壳.md` §3.1 的硬约束）。
 * 摄取那一步自己开事务；组装是只读；推送在事务外；
 * merged settlement 与 pending 在 PUT 前一个事务；真正 rowIds 在手机 ACK 后另一个事务。
 *
 * 这个顺序不是随手排的，见 `runSync` 里逐步的注释。
 */

import type { Db } from '../db.ts'
import { ingestUplink, type IngestStats } from './ingest.ts'
import { buildDownlink, type ExportResult } from './export.ts'
import {
  clearPendingDownlink,
  readClosedDeliveryIds,
  readPendingDownlink,
  rememberClosedDeliveryId,
  writePendingDownlink,
  type PendingDownlink,
} from './pending.ts'
import { parseCapabilities, parseUplink, EnvelopeError, type PeerCapabilities } from './protocol.ts'
import type { WebdavClient } from './webdav.ts'
import { runV2Sync } from './v2-engine.ts'
import type { visibleV2 } from './v2-storage.ts'

export const UPLINK_FILE = '上行.json'
export const DOWNLINK_FILE = '下行.json'

/** 一轮同步的结果。**部分成功是一等状态**，不是「成功但有警告」。 */
export type SyncOutcome = 'SUCCESS' | 'PARTIAL' | 'FAILURE' | 'SKIPPED'

export interface SyncReport {
  forceLegacy11?: boolean
  protocolState?: ReturnType<typeof visibleV2>['protocolState']
  pausedCount?: number
  paused?: ReturnType<typeof visibleV2>['paused']
  rejections?: ReturnType<typeof visibleV2>['rejections']
  conflicts?: ReturnType<typeof visibleV2>['conflicts']
  outcome: SyncOutcome
  dryRun: boolean
  /** 手机端能力位（从上行信封读的）。没读到就是 legacy。 */
  peer: PeerCapabilities
  ingest: IngestStats | null
  /**
   * 这一轮拉到的**上行原文**。只给 dry-run 存档用，**不进界面**。
   *
   * 补这个是有具体教训的：存档里一直只有「本该发什么」和「云上是什么」，
   * 唯独没有「手机传上来的是什么」。2026-08-26 查「照片同步不过来」时，
   * 摘要说成功、跳过原因也拿得到，**唯独回答不了「上行里到底有没有 photos 键」**——
   * 而那正是唯一要紧的一句。只能靠人去云盘上翻文件。
   *
   * `IngestStats` 记的是「怎么被应用的」，这里记的是「收到的是什么」。
   * 两者缺一，出问题时就得靠猜。
   */
  uplink: unknown
  /** 组装出来的下行。dry-run 下这个仍然有值——**那正是 dry-run 要比对的东西**。 */
  downlink: ExportResult | null
  /** 真的推上去了吗。dry-run 下永远 false。 */
  pushed: boolean
  /** 本轮收到并结算的手机 durable ACK；dry-run 永远为 null。 */
  acknowledgedDeliveryId: string | null
  /** 本轮保留或新建的 pending delivery。 */
  pendingDeliveryId: string | null
  /* ── 待确认批次的可见性（R0-b）────────────────────────────────
   * 手机不 ACK 时信封会被**冻结并原样重投**，后续事件全堵在 outbox 里。
   * 原先「卡 1 轮」和「卡 3 周」的输出完全一样，没人看得出来卡住了。
   * 这三个字段就是用来把两者区分开的；没有 pending 时一律 0。 */
  /** 当前 pending 建立至今多久。 */
  pendingAgeMs: number
  /** 同一个信封已经成功 PUT 过多少次。 */
  pendingPuts: number
  /** 被这个 pending 堵在 outbox 里、一条都发不出去的事件数。 */
  backlogCount: number
  /** 当前协议/特性/暂停/旧日期门控保留的行，不计入可发积压。仅双栈入口提供。 */
  gatedCount?: number
  /**
   * `backlogCount` 是否可信。统计查询抛了、或 pending 指向的行已经不在
   * （相减为负）时为 false——那时不许把「我不知道」显示成 0。
   *
   * **画这个数字的地方有三处，改一处就要改三处**：
   * `summarize()`（同文件）· `main/src/tray.ts` 的卡住那一行 ·
   * `app/src/components/SettingsView.tsx` 经 `app/src/lib/sync-ui.ts` 的 `formatBacklog`。
   * 这条注释是因为本批**真的漏掉了托盘那处**才写的：设置页改了口、
   * 托盘照旧画那个 0，比两边都不说更糟——托盘恰恰是看得最多的一面。
   */
  backlogTrusted: boolean
  /** 出错时的人话说明 */
  errors: string[]
  startedMs: number
  endedMs: number
}

export interface SyncDeps {
  /** 摄取事务成功返回后通知本机；不等待后续网络发送。通知异常与同步隔离。 */
  onCommitted?: () => void
  /** 主进程在已完成 schema 3 后显式启用；1.1 回归入口保持其原行为。 */
  protocolV2?: boolean
  localCapabilities?: Record<string, boolean>
  db: Db
  dav: WebdavClient
  nowMs: () => number
  /** 业务日。ingest 的 repeat B 分支要用。 */
  today: () => string
  /** 真实写模式由 main 注入的唯一 delivery ID 生成器。必填；dry-run 不调用，仍走稳定 hash。 */
  makeDeliveryId: () => string
}

/**
 * 跑一轮同步。
 *
 * `dav` 传只读包装（`readOnlyClient`）就是 dry-run——
 * **不是靠一个布尔开关**，是靠那个客户端根本没有写的能力
 * （`webdav.ts` 的 `readOnlyClient` 注释里写了为什么）。
 *
 * 本函数**不抛异常**：同步是后台活动，炸了不该让应用崩。
 * 所有失败收进 `report.errors`，由调用方决定怎么呈现。
 */
export async function runSync(deps: SyncDeps): Promise<SyncReport> {
  return deps.protocolV2 ? runV2Sync(deps) : runLegacySync(deps)
}

/** 仅通知：不得让界面刷新失败改变已提交摄取或后续发送的结果。 */
export function notifyIngestCommitted(deps: SyncDeps): void {
  try { deps.onCommitted?.() }
  catch (e) { console.warn('同步摄取提交通知失败：', e) }
}

export async function runLegacySync(deps: SyncDeps): Promise<SyncReport> {
  const startedMs = deps.nowMs()
  const dryRun = !deps.dav.writable
  const report: SyncReport = {
    outcome: 'SUCCESS', dryRun, peer: parseCapabilities(null),
    ingest: null, uplink: null, downlink: null, pushed: false,
    acknowledgedDeliveryId: null, pendingDeliveryId: null,
    pendingAgeMs: 0, pendingPuts: 0, backlogCount: 0, backlogTrusted: true,
    errors: [], startedMs, endedMs: startedMs,
  }
  const fail = (m: string): SyncReport => {
    report.errors.push(m)
    report.outcome = 'FAILURE'
    report.endedMs = deps.nowMs()
    return report
  }

  /**
   * 用当前 pending 刷新三个可见性字段。**pending 每次变化都要调一次。**
   *
   * `backlogCount` 的口径：outbox 里所有未送达的行，减去这个 pending 自己占住的行。
   * 故意**不用 `NOT IN (...)`**——`rowIds` 长度没有上限，拼进 SQL 会在大批次时炸。
   */
  const refreshPendingStats = (p: PendingDownlink | null): void => {
    report.pendingAgeMs = p ? Math.max(0, deps.nowMs() - p.createdAtMs) : 0
    report.pendingPuts = p ? p.successfulPuts : 0
    let unsent = 0
    try {
      unsent = deps.db.get<{ n: number }>(
        'SELECT COUNT(*) AS n FROM sync_outbox WHERE delivered = 0')?.n ?? 0
    } catch (e) {
      /* 统计口径失败不该让同步失败，也**不许**把「我不知道」显示成 0。
       * 不往 `report.errors` 里推——`errors[0]` 是 `summarize()` 的头条，
       * 统计口径没有权改写失败原因。 */
      console.warn(`积压条数暂时算不准：统计查询失败：${msg(e)}`)
      report.backlogCount = 0
      report.backlogTrusted = false
      return
    }
    const held = p ? p.rowIds.length : 0
    /* 相减为负说明 pending 与 outbox 已经不一致（pending 指向的行没了）。
     *
     * **这里只钳到 0，不往 `report.errors` 里推诊断。** 两个理由：
     * 一是那个不一致已经有更好的报法——ACK 结算事务会以
     * 「pending rowId N 不存在」硬失败，比一行统计诊断准确得多；
     * 二是 `errors[0]` 是 `summarize()` 的头条，**统计口径不该有权改写失败原因**。
     * 让统计保持纯统计，是这个函数能被到处调用而不出事的前提。
     * `backlogTrusted = false` 让设置页别把这个 0 当成「真的没有积压」。 */
    if (unsent - held < 0) {
      report.backlogCount = 0
      report.backlogTrusted = false
      return
    }
    report.backlogCount = unsent - held
    report.backlogTrusted = true
  }

  /* 先按当前库里的 pending 填一次，**这样后面任何一条提前 return 都带着这三个数**。
   * 这里的读取失败不作数——损坏的标记由第 3 步硬失败处理，本处只是先给保守值。 */
  try {
    refreshPendingStats(readPendingDownlink(deps.db))
  } catch {
    refreshPendingStats(null)
  }

  /* ── 1. 拉上行 ─────────────────────────────────────────────── */
  let raw: string | null
  try {
    raw = await deps.dav.get(UPLINK_FILE)
  } catch (e) {
    return fail(`拉取${UPLINK_FILE}失败：${msg(e)}`)
  }

  if (raw === null) {
    /* 文件不存在。**这不是错误**——第一次用、或手机端刚装好都会这样。
     * 报成失败会让人以为配置错了。
     *
     * **但要把找过的位置说出来。** 原先只说「手机端尚未上传」，
     * 而目录填错时的表现一模一样——真连云盘那天就栽在这儿：
     * 默认目录是凭印象填的 `/工地记录/同步`，真实路径是 `/工地记录/待办`，
     * 提示却让人以为该去查手机。 */
    report.outcome = 'SKIPPED'
    report.errors.push(
      `在 ${deps.dav.where} 下没找到${UPLINK_FILE}`
      + '（手机端尚未上传，**或者这个目录填错了**）')
    report.endedMs = deps.nowMs()
    return report
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (e) {
    /* JSON 都解不开：可能是上一次 PUT 写到一半断了。
     * **硬失败，不猜不补**——半截文件里的内容不可信。 */
    return fail(`${UPLINK_FILE}不是合法 JSON（可能是写入中断的半截文件）：${msg(e)}`)
  }

  /* 先单独读一次能力位与 ACK：下面组下行要用它做门控，ACK 只能在
   * pending delivery 精确匹配时结算。 */
  let parsedUplink: ReturnType<typeof parseUplink>
  try {
    parsedUplink = parseUplink(parsed)
    report.peer = parsedUplink.caps
  } catch (e) {
    return fail(e instanceof EnvelopeError ? `上行信封非法：${e.message}` : `上行信封非法：${msg(e)}`)
  }

  /* ── 2. 摄取（自己开事务）─────────────────────────────────── */
  try {
    report.uplink = parsed        // 存档用；摄取之前先记下来，摄取抛了也留得住
    report.ingest = ingestUplink({ db: deps.db, nowMs: deps.nowMs, today: deps.today }, parsed)
    notifyIngestCommitted(deps)
  } catch (e) {
    return fail(`摄取失败：${msg(e)}`)
  }

  /* 契约原话：「`malformedCount>0` 或应用跳过 >0 → 本轮状态为 **FAILURE**（部分成功），
   * 不得报 SUCCESS」。我们把这个状态叫 PARTIAL，语义相同——
   * 关键是**不能报 SUCCESS**，否则用户以为都同步好了。 */
  if (report.ingest.malformed.length > 0) report.outcome = 'PARTIAL'

  /* ── 3. 读取 durable pending，并只接受精确匹配的 ACK ─────────── */
  let pending: PendingDownlink | null
  try {
    pending = readPendingDownlink(deps.db)
  } catch (e) {
    return fail(`读取待确认下行失败：${msg(e)}`)
  }
  refreshPendingStats(pending)

  const ackedDeliveryId = parsedUplink.ackedDeliveryId
  /* **重复的 ACK 是协议规定的常态，不是异常。**
   *
   * 手机在收到新 delivery 之前，每一份上行都会重复携带最近一次 ACK
   * （`03-同步协议` §3.2）。所以结算之后的每一轮、以及桌面刚建了新批次
   * 而手机还没拉到的那几轮，上行里带的都是那个已经结算过的 id。
   *
   * 不认得它的话，稳态下**每一轮都会被判成 PARTIAL**，
   * 而摘要里还看不到原因——用户几天就学会无视「部分成功」了。
   * 所以先跟「最近一次已结算」比一次，对得上就静默放过。 */
  const closedIds = readClosedDeliveryIds(deps.db)

  if (ackedDeliveryId !== null && closedIds.includes(ackedDeliveryId)
      && ackedDeliveryId !== pending?.deliveryId) {
    /* 已经了结过的那一个（结算成功或 T3 放弃），手机只是还在重复携带。什么都不用做。 */
  } else if (ackedDeliveryId !== null) {
    if (pending === null) {
      report.errors.push(`收到未匹配的手机 ACK（${ackedDeliveryId}），未修改 outbox`)
      report.outcome = report.outcome === 'SUCCESS' ? 'PARTIAL' : report.outcome
    } else if (ackedDeliveryId !== pending.deliveryId) {
      report.errors.push(
        `收到旧或错误的手机 ACK（${ackedDeliveryId}），当前待确认下行是 ${pending.deliveryId}，未修改 outbox`,
      )
      report.outcome = report.outcome === 'SUCCESS' ? 'PARTIAL' : report.outcome
    } else if (dryRun) {
      report.errors.push(`dry-run 仅报告匹配 ACK（${ackedDeliveryId}），不修改 pending 或 outbox`)
    } else {
      try {
        deps.db.tx(() => {
          for (const id of pending!.rowIds) {
            /* 必须「存在且未送达」。已经被标 delivered 的行再标一次
             * 过不了这条检查，会抛、整段回滚。整段在一个 `db.tx` 里，
             * 事务失败全部回滚，下一轮重试时所有行仍是 delivered = 0，
             * **不会出现「改了一半再也过不去」**。 */
            if (!deps.db.get<{ id: number }>(
              'SELECT id FROM sync_outbox WHERE id = ? AND delivered = 0', id,
            )) {
              throw new Error(`pending rowId ${id} 不存在或已送达`)
            }
            deps.db.run('UPDATE sync_outbox SET delivered = 1 WHERE id = ?', id)
          }
          clearPendingDownlink(deps.db)
          /* **和清 pending 在同一个事务里。** 分开写的话，中间崩一次就会
           * 留下「pending 没了、也不记得结算过谁」的状态，
           * 而那正好是重复 ACK 会被误判成异常的那种状态。 */
          rememberClosedDeliveryId(deps.db, ackedDeliveryId)
        })
        report.acknowledgedDeliveryId = ackedDeliveryId
        pending = null
        refreshPendingStats(null)
      } catch (e) {
        return fail(`结算手机 ACK 失败（pending 保留，下一轮重试）：${msg(e)}`)
      }
    }
  }

  /* ── 4. 组下行或复用完全相同的 pending 信封 ─────────────────── */
  if (pending !== null) {
    report.downlink = pendingExport(pending)
    report.pendingDeliveryId = pending.deliveryId
  } else {
    try {
      report.downlink = buildDownlink({
        db: deps.db,
        nowMs: deps.nowMs,
        caps: report.peer,
        deliveryId: dryRun ? undefined : deps.makeDeliveryId(),
      })
    } catch (e) {
      return fail(`组装下行失败：${msg(e)}`)
    }
    /* delete 时间戳畸形这类**数据**问题要进 errors（有权当失败原因报）。
     * 与 backlogTrusted 相反：那是统计口径，没有权改写失败原因。 */
    for (const e of report.downlink.errors) report.errors.push(e)
    if (report.downlink.errors.length > 0 && report.outcome === 'SUCCESS') {
      report.outcome = 'PARTIAL'
    }
  }

  if (report.downlink.gated.length > 0) {
    /* 被能力门控挡下的事件不是错误，但要说出来——
     * 它意味着「你在电脑上做的某些改动，这个版本的手机端收不到」。 */
    report.outcome = report.outcome === 'SUCCESS' ? 'PARTIAL' : report.outcome
    report.errors.push(
      `${report.downlink.gated.length} 个事件因对端能力不足未发送：`
      + report.downlink.gated.map(g => `${g.event}(${g.why})`).join('、'))
  }

  /* 没有事件时绝不 PUT；旧下行文件由手机侧按 delivery_id 处理，不能靠空信封清理。 */
  if (report.downlink.envelope.events.length === 0) {
    if (report.downlink.mergedRowIds.length > 0) {
      report.errors.push('下行没有可发送事件，合并行未获手机 ACK，继续保留')
      report.outcome = report.outcome === 'SUCCESS' ? 'PARTIAL' : report.outcome
    }
    report.endedMs = deps.nowMs()
    return report
  }

  if (!report.peer.downlinkAckV1) {
    report.errors.push('对端未声明 downlink_ack_v1，本轮不 PUT 下行；outbox 等待可 durable ACK 的手机端')
    if (!dryRun) report.outcome = 'FAILURE'
    report.endedMs = deps.nowMs()
    return report
  }

  /* dry-run 只组装并报告 proposed delivery，绝不写 pending、outbox 或云盘。 */
  if (dryRun) {
    report.errors.push(`dry-run proposed downlink delivery ${report.downlink.envelope.delivery_id ?? 'none'}`)
    report.endedMs = deps.nowMs()
    return report
  }

  /* 新批次在 PUT 前把 merged settlement 与 pending 写进同一个 SQLite 事务。
   * 真正进入 events 的 rowIds 仍保持 0，只有下面收到手机 ACK 才能结算。 */
  if (pending === null) {
    const deliveryId = report.downlink.envelope.delivery_id
    if (deliveryId === undefined) return fail('有下行事件但缺少 delivery_id')
    pending = {
      version: 1,
      deliveryId,
      rowIds: report.downlink.rowIds,
      envelope: report.downlink.envelope as PendingDownlink['envelope'],
      createdAtMs: deps.nowMs(),
      successfulPuts: 0,
      lastPutAtMs: 0,
    }
    try {
      deps.db.tx(() => {
        for (const id of report.downlink!.mergedRowIds) {
          deps.db.run('UPDATE sync_outbox SET delivered = 1 WHERE id = ?', id)
        }
        writePendingDownlink(deps.db, pending!)
      })
      report.pendingDeliveryId = pending.deliveryId
      refreshPendingStats(pending)
    } catch (e) {
      return fail(`保存待确认下行失败：${msg(e)}`)
    }
  }

  /* ── 5. PUT；成功只更新 pending 计数，不直接标 delivered ─────── */
  try {
    await deps.dav.put(DOWNLINK_FILE, JSON.stringify(pending.envelope, null, 1))
    report.pushed = true
  } catch (e) {
    report.errors.push(`推送${DOWNLINK_FILE}失败（pending 保留，下一轮复用原信封）：${msg(e)}`)
    report.outcome = 'FAILURE'
    report.endedMs = deps.nowMs()
    return report
  }

  try {
    const putAtMs = deps.nowMs()
    const nextPending: PendingDownlink = {
      ...pending,
      successfulPuts: pending.successfulPuts + 1,
      lastPutAtMs: putAtMs,
    }
    deps.db.tx(() => writePendingDownlink(deps.db, nextPending))
    pending = nextPending
    report.pendingDeliveryId = nextPending.deliveryId
    refreshPendingStats(nextPending)
  } catch (e) {
    report.errors.push(`记录下行 PUT 次数失败（pending 原信封保留，下一轮复用）：${msg(e)}`)
    report.outcome = 'PARTIAL'
    report.endedMs = deps.nowMs()
    return report
  }
  report.errors.push(`下行已 PUT，等待手机 durable ACK（${pending.deliveryId}）`)
  report.outcome = report.outcome === 'SUCCESS' ? 'PARTIAL' : report.outcome

  report.endedMs = deps.nowMs()
  return report
}

function pendingExport(pending: PendingDownlink): ExportResult {
  return {
    envelope: pending.envelope,
    rowIds: pending.rowIds,
    mergedRowIds: [],
    gated: [],
    errors: [],
  }
}

/**
 * 待确认批次卡住了（R0-b）。`null` = 没卡。
 *
 * **卡住不是失败**：信封每轮都 PUT 成功，只是手机一直不确认。
 * 所以它不进 `consecutiveFailures`，也不该影响退避——重投同一个信封
 * 本来就该按正常间隔继续跑。它需要的是**被看见**，不是被重试。
 */
export type StuckDelivery = {
  sinceMs: number
  puts: number
  backlog: number
  backlogTrusted: boolean
} | null

/* 判定卡住的两条阈值。**写死，不做成配置项**——
 * 可配置会让「多久算卡住」变成一个需要长期维护的问题，而它只需要一个够用的答案。
 * 24 小时：手机一天没同步就该知道了。
 * 24 次：兜住「同步间隔被调得很短」的情形，那时按时长判会太慢。 */
export const STUCK_AGE_MS = 24 * 60 * 60 * 1000
export const STUCK_PUTS = 24

/**
 * 判定放在 core 而不是调度器里，是因为它是**对 report 的纯判断**，
 * 不碰 Electron、不碰计时器——放在 core 才测得到，也才只有一份。
 */
export function stuckFrom(r: SyncReport): StuckDelivery {
  if (r.pendingDeliveryId === null) return null
  if (r.pendingAgeMs <= STUCK_AGE_MS && r.pendingPuts <= STUCK_PUTS) return null
  return {
    sinceMs: r.pendingAgeMs, puts: r.pendingPuts,
    backlog: r.backlogCount, backlogTrusted: r.backlogTrusted,
  }
}

/** 给人看的一行摘要。日志与设置页都用它。 */
export function summarize(r: SyncReport): string {
  if (r.errors.length) console.warn('同步原始诊断：', r.errors)
  const tail = (r.pendingDeliveryId === null ? '' :
    ` ｜ 等待手机确认（已重发 ${r.pendingPuts} 次 · 已等待 ${Math.floor(r.pendingAgeMs / 3_600_000)} 小时`
    + (r.backlogTrusted ? ` · 后面还有 ${r.backlogCount} 条改动等待发送）` : ' · 积压条数暂时算不准）'))
    + (r.gatedCount ? ` ｜ ${r.gatedCount} 条改动暂缓发送` : '')
  if (r.outcome === 'SKIPPED') return `本次没有同步，请检查同步设置。${tail}`
  if (r.outcome === 'FAILURE') return `同步没有完成，请重试。${tail}`
  const i = r.ingest, d = r.downlink
  const parts = [
    i ? `收到新增 ${i.inserted} 条、更新 ${i.updated} 条、跳过 ${i.skipped} 条` : '',
    i?.tombstoned ? `删除 ${i.tombstoned} 条` : '',
    i?.malformed.length ? `${i.malformed.length} 条未能处理` : '',
    d ? `${d.envelope.events.length} 条改动${r.pushed ? '已发送' : '尚未发送'}` : '',
  ].filter(Boolean)
  const head = r.outcome === 'PARTIAL' ? '部分同步完成' : r.dryRun ? '检查完成' : '同步完成'
  return `${head}${parts.length ? `：${parts.join('；')}` : ''}${tail}`
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
