/* 提醒卡片的视图契约（批次 6）——main 组数据、卡片窗渲染。
 *
 * **这是渲染层的叶子**：只放类型，不碰 db、不碰 domain。
 * 卡片窗从 `@core/reminder-card.ts` 拿这些类型；从 `@core/reminders.ts`
 * 拿会把 db 层（node:sqlite）拖进 renderer 的 typecheck。
 * core/reminders.ts 自身也在这里取、并原样转发——main 侧 import 不用改。
 */

import type { CanonicalStatus, CanonicalType } from './types.ts'

/** 「错过了」合并卡里的一行。 */
export interface MissedReminder {
  itemId: string
  text: string
  remindAt: string
  remindMs: number
  /** 已闭环 → 合并卡上只给「知道了」 */
  done: boolean
  type: CanonicalType
  domain: 'work' | 'daily'
  /** 距今超过 24 小时 → 琥珀小标 */
  over24h: boolean
}

export interface MorningCarried {
  itemId: string
  text: string
  dueAt: string | null
}

export interface MorningSummary {
  /** 今天要做：安排今天或截止已到的未完成事项（跨归属，记录不算） */
  todayCount: number
  /** 其中今天截止的 */
  dueTodayCount: number
  /** 今天要做中，截止早于今天的未完成待办和问题 */
  overdueCount: number
  /** 今天有提醒的钟点，升序去重（'HH:MM'） */
  remindTimes: string[]
  /** 之前安排、还没做完的 */
  carried: MorningCarried[]
}

/** 到点提醒卡上要渲染的条目字段。 */
export interface CardItemView {
  itemId: string
  text: string
  type: CanonicalType
  domain: 'work' | 'daily'
  status: CanonicalStatus
  planDate: string | null
  dueAt: string | null
  remindAt: string
  remindMs: number | null
  /** 记录类不可闭环 → 卡片上不显示「完成」 */
  closable: boolean
}

/* main → 卡片窗的视图契约。
 * 卡片窗是哑巴壳：拿到什么渲染什么，动作一律回 `reminders.act`。
 * `cardId` 是这一次弹出的序号——act 带上它，陈旧卡片的迟到点击
 * （比如刚弹了下一张，上一张的按钮才收到）被 main 丢掉。
 */
export type ReminderCardView =
  | { kind: 'none' }
  | {
      kind: 'due'
      cardId: string
      /** 第几次响（「提醒 · 第 N 次」） */
      nth: number
      /** 队列里还压着几张 */
      moreCount: number
      /** 页脚提示用的当前设置 */
      everyMin: number
      maxTimes: number
      item: CardItemView
      /** 「稍后」按钮上的标签，顺序即数字键 */
      snooze: string[]
    }
  | { kind: 'missed'; cardId: string; rows: MissedReminder[]; snooze: string[] }
  | { kind: 'morning'; cardId: string; summary: MorningSummary; morningAt: string }
