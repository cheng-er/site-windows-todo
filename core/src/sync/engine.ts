/* 同步引擎 —— 一轮同步的编排
 *
 *   拉上行 → 摄取 → 组下行 → 推上去 → 标 delivered
 *
 * **所有网络 I/O 都在事务之外**（`设计\01-架构` §3.1 的硬约束）。
 * 摄取那一步自己开事务；组装是只读；推送在事务外；
 * 标 delivered 是推送成功之后另开一个事务。
 *
 * 这个顺序不是随手排的，见 `runSync` 里逐步的注释。
 */

import type { Db } from '../db.ts'
import { ingestUplink, type IngestStats } from './ingest.ts'
import { buildDownlink, markDelivered, type ExportResult } from './export.ts'
import { parseCapabilities, parseUplink, EnvelopeError, type PeerCapabilities } from './protocol.ts'
import type { WebdavClient } from './webdav.ts'

export const UPLINK_FILE = '上行.json'
export const DOWNLINK_FILE = '下行.json'

/** 一轮同步的结果。**部分成功是一等状态**，不是「成功但有警告」。 */
export type SyncOutcome = 'SUCCESS' | 'PARTIAL' | 'FAILURE' | 'SKIPPED'

export interface SyncReport {
  outcome: SyncOutcome
  dryRun: boolean
  /** 手机端能力位（从上行信封读的）。没读到就是 legacy。 */
  peer: PeerCapabilities
  ingest: IngestStats | null
  /** 组装出来的下行。dry-run 下这个仍然有值——**那正是 dry-run 要比对的东西**。 */
  downlink: ExportResult | null
  /** 真的推上去了吗。dry-run 下永远 false。 */
  pushed: boolean
  /** 出错时的人话说明 */
  errors: string[]
  startedMs: number
  endedMs: number
}

export interface SyncDeps {
  db: Db
  dav: WebdavClient
  nowMs: () => number
  /** 业务日。ingest 的 repeat B 分支要用。 */
  today: () => string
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
  const startedMs = deps.nowMs()
  const dryRun = !deps.dav.writable
  const report: SyncReport = {
    outcome: 'SUCCESS', dryRun, peer: parseCapabilities(null),
    ingest: null, downlink: null, pushed: false,
    errors: [], startedMs, endedMs: startedMs,
  }
  const fail = (m: string): SyncReport => {
    report.errors.push(m)
    report.outcome = 'FAILURE'
    report.endedMs = deps.nowMs()
    return report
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

  /* 先单独读一次能力位：下面组下行要用它做门控。
   * 即使摄取整个失败，能力位也是可信的（信封坏了会在 parseUplink 抛）。 */
  try {
    report.peer = parseUplink(parsed).caps
  } catch (e) {
    return fail(e instanceof EnvelopeError ? `上行信封非法：${e.message}` : `上行信封非法：${msg(e)}`)
  }

  /* ── 2. 摄取（自己开事务）─────────────────────────────────── */
  try {
    report.ingest = ingestUplink({ db: deps.db, nowMs: deps.nowMs, today: deps.today }, parsed)
  } catch (e) {
    return fail(`摄取失败：${msg(e)}`)
  }

  /* 契约原话：「`malformedCount>0` 或应用跳过 >0 → 本轮状态为 **FAILURE**（部分成功），
   * 不得报 SUCCESS」。我们把这个状态叫 PARTIAL，语义相同——
   * 关键是**不能报 SUCCESS**，否则用户以为都同步好了。 */
  if (report.ingest.malformed.length > 0) report.outcome = 'PARTIAL'

  /* ── 3. 组下行（只读，不改库）───────────────────────────────── */
  try {
    report.downlink = buildDownlink({
      db: deps.db, nowMs: deps.nowMs, caps: report.peer,
    })
  } catch (e) {
    return fail(`组装下行失败：${msg(e)}`)
  }

  if (report.downlink.gated.length > 0) {
    /* 被能力门控挡下的事件不是错误，但要说出来——
     * 它意味着「你在电脑上做的某些改动，这个版本的手机端收不到」。 */
    report.outcome = report.outcome === 'SUCCESS' ? 'PARTIAL' : report.outcome
    report.errors.push(
      `${report.downlink.gated.length} 个事件因对端能力不足未发送：`
      + report.downlink.gated.map(g => `${g.event}(${g.why})`).join('、'))
  }

  /* ── 4. 推下行 ─────────────────────────────────────────────── */
  if (dryRun) {
    /* dry-run 到此为止。**组装结果仍然完整保留**——
     * 阶段 6 并行期要比对的正是它：新版「本该写什么」与老版实际写的。 */
    report.endedMs = deps.nowMs()
    return report
  }

  try {
    /* **即使 events 为空也写。**
     * 不写的话，云盘上会留着上一轮的 `下行.json`，手机再读一次就会重放那批事件。
     * 事件本身是幂等的（LWW 让重放安全），但会让手机侧的日志充满
     * 「应用了 N 条」而实际什么都没变，排查时极具误导性。 */
    await deps.dav.put(DOWNLINK_FILE, JSON.stringify(report.downlink.envelope, null, 1))
    report.pushed = true
  } catch (e) {
    report.errors.push(`推送${DOWNLINK_FILE}失败：${msg(e)}`)
    report.outcome = 'FAILURE'
    report.endedMs = deps.nowMs()
    return report
  }

  /* ── 5. 标 delivered（推送成功之后，另开事务）───────────────── */
  try {
    markDelivered(deps.db, report.downlink.rowIds, report.downlink.mergedRowIds)
  } catch (e) {
    /* 推上去了但没标成 —— 下一轮会重发同一批。
     * 事件幂等，重发不会弄坏数据，所以这里只降级不算彻底失败。 */
    report.errors.push(`标记已投递失败（下一轮会重发，事件幂等不会弄坏数据）：${msg(e)}`)
    report.outcome = 'PARTIAL'
  }

  report.endedMs = deps.nowMs()
  return report
}

/** 给人看的一行摘要。日志与设置页都用它。 */
export function summarize(r: SyncReport): string {
  const dur = r.endedMs - r.startedMs
  const head = r.dryRun ? '[dry-run] ' : ''
  if (r.outcome === 'SKIPPED') return `${head}跳过：${r.errors[0] ?? '无事可做'}`
  if (r.outcome === 'FAILURE') return `${head}失败：${r.errors[0] ?? '未知'}`

  const i = r.ingest
  const d = r.downlink
  const parts = [
    i ? `摄取 新增${i.inserted}/更新${i.updated}/跳过${i.skipped}` : '',
    i && i.tombstoned ? `删除${i.tombstoned}` : '',
    i && i.malformed.length ? `畸形${i.malformed.length}` : '',
    d ? `下行${d.envelope.events.length}条${r.pushed ? '已发' : '未发'}` : '',
    d && d.mergedRowIds.length ? `合并${d.mergedRowIds.length}` : '',
  ].filter(Boolean)
  return `${head}${r.outcome === 'PARTIAL' ? '部分成功' : '成功'}（${dur}ms）：${parts.join(' · ')}`
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
