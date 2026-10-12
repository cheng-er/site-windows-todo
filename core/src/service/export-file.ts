/* 导出 —— CSV（Excel 做台账）· Markdown（人可读留档）· JSON（原始数据）
 *
 * 出口判据（`00-总体规划` 阶段 5）：**导出文件可被 Excel／编辑器正常打开**。
 * 「能打开」在中文 Windows 上不是自动成立的，下面两条都是踩点：
 *
 *   · **CSV 必须带 UTF-8 BOM**，否则 Excel 按本地代码页解，中文全是乱码；
 *   · **CSV 必须防公式注入**，否则一条以 `=` 开头的文本会被 Excel 当公式执行。
 *     这不是洁癖：事项文本有一部分是从**手机端同步下来的**，
 *     等于把别处来的内容喂给 Excel。
 *
 * 纯函数，不碰文件系统——**存盘是 main 的事**（要弹保存对话框）。
 * 这么切也让远程能用同一份：远程拿到字符串自己下载，不需要「写到指定路径」那种方法
 * （`01-架构` §10.5.6 定的）。
 */

import type { Item } from '../types.ts'
import { TYPE_LABEL, STATUS_LABEL, SEVERITY_LABEL } from '../types.ts'
import { localOffsetText, parseReminderInstant, toKey } from '../domain/date.ts'

export type ExportFormat = 'csv' | 'markdown' | 'json'

export interface ExportResult {
  /** 建议的文件名（不含目录） */
  filename: string
  content: string
  /** 存盘时用它做扩展名过滤 */
  ext: string
  /** CSV 单元格超过 Excel 上限；内容照常完整导出。列序号从 1 开始。 */
  csvWarnings?: CsvWarning[]
}
export interface CsvWarning { itemId: string; title: string; column: string; columnIndex: number; length: number }

export function buildExport(items: readonly Item[], format: ExportFormat, today: string): ExportResult {
  switch (format) {
    case 'csv': {
      const csvWarnings: CsvWarning[] = []
      const content = csvContent(items, csvWarnings)
      return { filename: `闪记-${today}.csv`, ext: 'csv', content, csvWarnings }
    }
    case 'markdown': return { filename: `闪记-${today}.md`, ext: 'md', content: toMarkdown(items, today) }
    case 'json': return { filename: `闪记-${today}.json`, ext: 'json', content: toJson(items) }
  }
}

/* ── CSV ──────────────────────────────────────────────────────── */

const COLUMNS = [
  '编号', '类型', '状态', '内容', '业务日', '截止', '提醒（本机时间）',
  '分类', '严重度', '优先级', '标签', '照片数', '闭环结果', '闭环时间（本机时间）', '备注', '归属', '哪天做',
  '闭环时间原始毫秒', '提醒原始值',
] as const

/** UTF-8 BOM。**没它 Excel 就把中文解成乱码**——这是这个功能唯一的硬要求。 */
const BOM = '\uFEFF'

export function toCsv(items: readonly Item[]): string {
  return csvContent(items)
}
function csvContent(items: readonly Item[], warnings?: CsvWarning[]): string {
  const rows = [COLUMNS.join(',')]
  for (const it of items) {
    const reminderMs = it.remindAt ? parseReminderInstant(it.remindAt) : null
    const values = [
      it.id, TYPE_LABEL[it.type], STATUS_LABEL[it.status], it.text,
      it.businessDate, it.dueAt ?? '', reminderMs === null ? (it.remindAt ?? '') : businessTime(reminderMs),
      it.category ?? '',
      /* **严重度与优先级导中文。** 这是给人在 Excel 里看的台账，
       * 一列 `mid` / `normal` 等于让他每次自己翻译一遍。
       * 协议里的英文枚举留在 JSON 格式里，那个格式本来就是给机器的。 */
      it.severity ? SEVERITY_LABEL[it.severity] : '',
      it.priority === 'high' ? '高' : it.priority === 'normal' ? '普通' : '',
      it.tags.join(' '), String(it.photos.length),
      it.result ?? '', it.closedAtMs == null ? '' : businessTime(it.closedAtMs),
      it.note ?? '', it.domain === 'daily' ? '日常' : '工程', it.myDayDate ?? '',
      it.closedAtMs == null ? '' : String(it.closedAtMs), it.remindAt ?? '',
    ]
    values.forEach((value, index) => {
      const length = value.length + (/^[=+\-@\t\r]/.test(value) ? 1 : 0)
      if (length > 32_767) warnings?.push({ itemId: it.id, title: it.text, column: COLUMNS[index]!, columnIndex: index + 1, length })
    })
    rows.push(values.map(cell).join(','))
  }
  /* **CRLF**：Excel 与记事本都认，纯 LF 在老记事本里会连成一行。 */
  return BOM + rows.join('\r\n') + '\r\n'
}

/**
 * 一个单元格。
 *
 * 两件事，顺序不能反：
 *
 * 1. **先防公式注入**：Excel / WPS 会把以 `= + - @` 以及 tab/CR 开头的单元格
 *    当成公式执行。加一个前置单引号是通行做法——**它在 Excel 里不显示**，
 *    但会让整格被当成文本。
 * 2. **再按 RFC4180 转义**：含逗号、引号、换行的要用双引号包住，内部引号翻倍。
 */
function cell(v: string): string {
  let s = v ?? ''
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}

/* ── Markdown ─────────────────────────────────────────────────── */

export function toMarkdown(items: readonly Item[], today: string): string {
  const out = [`# 闪记导出 ${today}`, '', `共 ${items.length} 条。`, '']
  /* 按类型分组：留档是给人看的，一坨平铺没法读。
   * 组内按业务日倒序——最近的在上面，跟界面一致。 */
  for (const t of ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'] as const) {
    const group = items.filter(i => i.type === t)
      .slice().sort((a, b) => b.businessDate.localeCompare(a.businessDate))
    if (group.length === 0) continue
    out.push(`## ${TYPE_LABEL[t]}（${group.length}）`, '')
    for (const it of group) {
      const box = it.status === 'DONE' ? 'x' : ' '
      const bits = [it.businessDate, `归属 ${it.domain === 'daily' ? '日常' : '工程'}`, `哪天做 ${it.myDayDate ?? '未安排'}`]
      if (it.dueAt) bits.push(`截止 ${it.dueAt}`)
      if (it.category) bits.push(it.category)
      if (it.status !== 'DONE') bits.push(STATUS_LABEL[it.status])
      out.push(`- [${box}] ${escapeMd(it.text)}  \`${bits.join(' · ')}\``)
      if (it.note) out.push(`      ${escapeMd(it.note)}`)
      if (it.result) out.push(`      闭环：${escapeMd(it.result)}`)
      if (it.photos.length) out.push(`      照片 ${it.photos.length} 张`)
    }
    out.push('')
  }
  return out.join('\n')
}

/** 只挡会破坏列表结构的那几个，不做全量转义——留档要的是可读，不是严格。 */
const escapeMd = (s: string): string => s.replace(/\r?\n/g, ' ').replace(/^([-*#>])/, '\\$1')

/* ── JSON ─────────────────────────────────────────────────────── */

/** 事项快照——只有列表映射出来的字段，不含时间线、edit_log、同步账本与 meta；
 * 要完整数据用「备份」。JSON 目前也不能导回程序。（S01 文案修正；全量数据包是 C 批的事） */
export function toJson(items: readonly Item[]): string {
  return JSON.stringify(items.map(({ doneToken: _token, ...item }) => ({ ...item, domain: item.domain ?? 'work', myDayDate: item.myDayDate ?? null })), null, 2)
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/**
 * 可读时间用本机时区（1.4.5 起，与界面显示一致），保留秒和毫秒，**每格带偏移**：
 * `2026-10-06 18:00:12.345-07:00`。夏令时前后各行的偏移各自写对，不会有歧义；
 * 机器可读的原始毫秒列和原始值列照旧保留。
 */
function businessTime(ms: number): string {
  const d = new Date(ms)
  return `${toKey(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
    + localOffsetText(ms)
}
