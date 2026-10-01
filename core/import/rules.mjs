/* 导入器（import.mjs）与对拍（verify.mjs）共用的规则 —— 每条只写这一处
 *
 * 为什么单独成文件：verify 不能 import 导入器（导入器一加载就开始导入），
 * 而两边对「哪些该归档、归档时刻是多少、soak 该搬哪几行」必须是同一个答案。
 * 各写一份的话，迟早一边改了一边没改，对拍就变成自说自话（返工 r1 · F1/F2/F4）。
 *
 * 只放纯函数和常量，不碰任何库、不读时间。
 */

/** 契约的兼容读取：只读不写，老数据可能带这些 */
export const TYPE_ALIAS = { DAILY_REMINDER: 'WORK_TASK', SITE_FACT: 'WORK_NOTE' }
export const STATUS_ALIAS = { IN_PROGRESS: 'FOLLOW_UP', WAITING: 'FOLLOW_UP', CANCELLED: 'DONE' }

/* ── 归档闭环（--archive） ─────────────────────────────────── */

/** 能闭环的类型。和 core/src/types.ts 的 `closable()` 同一口径（记录不参与闭环）。 */
export const ARCHIVE_CLOSABLE = new Set(['SITE_ISSUE', 'WORK_TASK'])
export const ARCHIVE_CLOSED_BY = 'pc'
export const ARCHIVE_TRACE = '切换归档：自动闭环'
export const STATUS_LABEL = { OPEN: '未处理', FOLLOW_UP: '跟进中', DONE: '已闭环' }

/** 别名换算之后的类型 / 状态是否该被归档闭环 */
export const isArchiveTarget = (type, status) => ARCHIVE_CLOSABLE.has(type) && status !== 'DONE'

/**
 * 归档闭环的时刻：这条事项在旧库里最后一次修改的时刻，
 * 即 max(created_at_ms, updated_at_ms, status_updated_at_ms) 中的正有限数。
 * 一个可用的都没有 → null（导入器据此拒绝导入）。
 * 闭环时刻（closed_at_ms）和时间线留痕的 at_ms 都**等于**这个值。
 */
export function archiveClosedAtMs(o) {
  const stamps = [o.created_at_ms, o.updated_at_ms, o.status_updated_at_ms]
    .filter(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
  return stamps.length ? Math.max(...stamps) : null
}

/** 时间线留痕的正文。fromStatus 是别名换算之后的原状态。 */
export const archiveTraceText = fromStatus =>
  `${ARCHIVE_TRACE}（原状态：${STATUS_LABEL[fromStatus] ?? fromStatus} ${fromStatus}）`

/* ── 浸泡对拍（--soak）搬哪几行 ─────────────────────────────── */

/**
 * 旧库未投递的 outbox 行（按 id 升序传入）→ 新库应写入的行。
 *
 * 旧库 `at` 是 ISO 带时区的字符串，新库 `at_ms` 是毫秒整数。
 * **转不出来的行丢弃**（不塞 NaN 进库），由调用方记进报告。
 * 搬入的行 event / item_id / payload 原样，delivered 恒为 0。
 */
export function planSoakOutbox(rows) {
  const move = [], dropped = []
  for (const r of rows) {
    const ms = Date.parse(r.at)
    if (!Number.isFinite(ms)) { dropped.push(r); continue }
    move.push({ at_ms: ms, event: r.event, item_id: r.item_id, payload: r.payload, delivered: 0 })
  }
  return { move, dropped }
}
