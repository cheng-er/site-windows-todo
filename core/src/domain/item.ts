/* 事项领域计算 —— 纯函数
 *
 * 「纯」在这里是硬要求，不是风格偏好：
 *   · 不读 `Date.now()`、不读全局今天、不生成 id
 *   · 同样的输入永远得到同样的输出，可以确定重放
 *
 * 原因见 `docs/architecture/01-架构-进程分工与传输壳.md` §3.1：`statusUpdatedAtMs` 这类值是**协议的字段级 LWW 版本戳**，
 * 谁铸造它就等于谁决定同步的胜负。**只能由 main 铸造。**
 * 这里全部通过 `Env` 收进来，函数自己一个都不产生。
 *
 * 返回的不是「新 Item」，而是一份 `ItemChange`——「变什么」的描述。
 * 这样 service 才能把 items / timeline / edit_log / sync_outbox 四张表
 * 在一个事务里按同一份描述写完，不用各自再推导一遍。
 */

import type {
  Item, CanonicalStatus, ItemDomain, RepeatRule, SyncEvent, TimelineAction,
} from '../types.ts'
import { closable } from '../types.ts'
import {
  addDays, addMonths, businessDateTimeParts, businessReminderInstant,
  isDateKey, normalizeReminderInstant, parseReminderInstant,
} from './date.ts'

/** 由 service 注入。domain 自己不产生任何一个。 */
export interface Env {
  writer?: 'pc' | 'sj'
  /** 当前毫秒时间戳 */
  nowMs: number
  /** 当前业务日 YYYY-MM-DD */
  today: string
}

/** 一次变更的完整描述。service 照着它写四张表。 */
export interface ItemChange {
  /** 写回 items 的字段（camelCase，由 mapper 转成列） */
  patch: Partial<Item>
  /** 时间线一条。
   *  `linkBatch`：把这次 edit_log 的批次号写进 timeline.event_id——
   *  延期记录用它和「截止日改了哪笔」对上（任务单 §3.5）。 */
  timeline: { action: TimelineAction; content: string; linkBatch?: boolean }
  /**
   * 下行事件（电脑 → 手机）。**空数组 = 纯本地变更，不进发件箱。**
   *
   * 是数组不是单个：一次 patch 可能同时改正文和截止，
   * 那按协议是 `create` ＋ `due` 两个事件，不能合并成一个。
   *
   * payload 是**内部形状**，不是线格式。线格式见 `docs/architecture/01-架构-进程分工与传输壳.md` §七，
   * 从内部形状映射到线格式属于阶段 3 同步引擎的事——
   * 这里只保证**载够信息**：凡是事后从 items 行里恢复不出来的（比如删除后的墓碑字段），
   * 必须在 payload 里带上。
   */
  outbox: { event: SyncEvent; payload: Record<string, unknown> }[]
}

/** 领域规则被违反。service 会把它转成稳定的 RPC 错误码。 */
export class DomainError extends Error {
  // 不用构造函数参数属性：tsconfig 开了 erasableSyntaxOnly
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'DomainError'
  }
}

/**
 * 铸一个**单调不回退**的版本戳。
 *
 * 为什么不能直接用 `env.nowMs`：
 *   版本戳是字段级 LWW 的胜负依据。系统时钟被调慢——虚拟机快照恢复、
 *   手动改时间、时钟漂移校正——都会让新戳小于旧戳，于是这次修改被判成「更旧」
 *   而丢掉。现象是「我改的东西没生效」，而且下次改还是这样，极难查。
 *
 * 取 `max(now, prev + 1)`：正常情况下就是 now，时钟倒退时至少保证自己往前走。
 *
 * **能保证的**：本端对同一条的修改永远不会被自己的旧值盖掉。
 * **不能保证的**：时钟真的错得很多时，仍会输给时钟正确的手机端——
 * 那是 LWW 的固有性质，只有换成向量钟才能解决，不在本次范围。
 */
export function stamp(nowMs: number, prev: number | undefined): number {
  const next = Math.max(nowMs, (prev ?? 0) + 1)
  if (!Number.isSafeInteger(next) || next <= 0) throw new DomainError('INVALID_FIELD_VERSION', '版本戳超出安全整数范围')
  return next
}

export const repeatLabel = (r: RepeatRule): string =>
  r.kind === 'daily' ? '每天'
  : r.kind === 'weekly' ? '每周'
  : r.kind === 'monthly' ? '每月'
  : r.kind === 'yearly' ? '每年'
  : `每 ${r.everyDays} 天`

/** 按重复规则推进一次。基准是「已到期的那天和今天里较晚的一个」——
 *  离线几天回来只算下一次，不补历史实例（Todoist / MS To Do 的做法）。 */
export function advanceDue(due: string | undefined, rule: RepeatRule, today: string): string {
  const base = due && due > today ? due : today
  switch (rule.kind) {
    case 'daily':   return addDays(base, 1)
    case 'weekly':  return addDays(base, 7)
    case 'monthly': return addMonths(base, 1)
    case 'yearly':  return addMonths(base, 12)
    case 'custom':  return addDays(base, Math.max(1, Math.trunc(rule.everyDays)))
  }
}

/** 点圆圈。
 *  - 普通事项：OPEN/FOLLOW_UP ⇄ DONE，可撤销，不填结果、不二次确认
 *  - 带重复的待办：完成时不落 DONE，而是把 due 推到下一次并回到未闭环，id 不变
 *  - 记录（WORK_NOTE）没有圆圈，走到这里是调用方的错 */
export function toggleDone(item: Item, env: Env): ItemChange {
  if (!closable(item.type)) {
    throw new DomainError('NOT_CLOSABLE', '记录不参与闭环')
  }

  /* ── 重复推进分支 ─────────────────────────────────────────
   * 这**不是生命周期变化**，所以 statusUpdatedAtMs 不动。
   * 但 dueAt 变了，**dueUpdatedAtMs 必须抬**——否则手机端一个旧 due
   * 就能在 LWW 里赢过这次推进。两个戳各管各的。 */
  if (item.status !== 'DONE' && item.repeat && item.type === 'WORK_TASK') {
    const next = advanceDue(item.dueAt, item.repeat, env.today)
    const dueStamp = stamp(env.nowMs, item.dueUpdatedAtMs)
    return {
      patch: {
        dueAt: next,
        dueUpdatedAtMs: dueStamp,
        updatedAtMs: stamp(env.nowMs, item.updatedAtMs),
        steps: item.steps?.map(s => ({ ...s, done: false })),
      },
      timeline: { action: 'due', content: `完成一次，下次 ${next}` },
      outbox: [{ event: 'due', payload: { due_at: next, due_updated_at_ms: dueStamp } }],
    }
  }

  const to: CanonicalStatus = item.status === 'DONE' ? 'OPEN' : 'DONE'
  return statusChange(item, to, env)
}

/** 显式设状态。三态都能到——手机端会发 FOLLOW_UP 过来，界面必须够得着。 */
export function setStatus(item: Item, to: CanonicalStatus, env: Env): ItemChange {
  if (!closable(item.type)) {
    throw new DomainError('NOT_CLOSABLE', '记录不参与闭环')
  }
  if (item.status === to) {
    throw new DomainError('NO_CHANGE', `已经是${to}了`)
  }
  return statusChange(item, to, env)
}

function statusChange(item: Item, to: CanonicalStatus, env: Env): ItemChange {
  const done = to === 'DONE'

  /* 任何生命周期变化都抬 statusUpdatedAtMs，**撤销也要抬**——
   * 不抬的话同步侧会拿旧戳把撤销盖回去。
   * 走 stamp() 而不是直接用 nowMs：时钟倒退时也要保证往前走，理由见 stamp 的注释。 */
  const statusStamp = stamp(env.nowMs, item.statusUpdatedAtMs)
  const patch: Partial<Item> = {
    status: to,
    statusUpdatedAtMs: statusStamp,
    updatedAtMs: stamp(env.nowMs, item.updatedAtMs),
    result: done ? item.result : undefined,
    closedAtMs: done ? env.nowMs : undefined,
    closedBy: done ? 'pc' : undefined,
  }

  /* 落终态走 close 事件，非终态走 status 事件。
   * 契约 03 明令禁止「用普通 status 绕过 close 去落终态」，这条不能图省事合并。 */
  const outbox = done
    ? {
        event: 'close' as SyncEvent,
        payload: {
          closed_at_ms: env.nowMs,
          closed_by: 'pc',
          status_updated_at_ms: statusStamp,
        },
      }
    : {
        event: 'status' as SyncEvent,
        payload: {
          canonical_status: to,
          status_updated_at_ms: statusStamp,
        },
      }

  const content = done ? '闭环'
    : item.status === 'DONE' ? '撤销闭环'
    : `状态改为${to}`

  return { patch, timeline: { action: 'status', content }, outbox: [outbox] }
}

/** 我的一天：判定用业务日，所以应用连开几天不重启也会自己切。 */
export function isInMyDay(item: Item, today: string): boolean {
  return item.myDayDate === today
}

/** 加入 / 移出「我的一天」＝安排日设为今天 / 清空（P1 批次 4）。
 *  委托 setPlanDate：提醒跟着走（同一天的挪、别的日子的不动）同一份规则，
 *  只把时间线措辞换回「加入/移出」。 */
export function toggleMyDay(item: Item, env: Env): ItemChange {
  const r = setPlanDate(item, isInMyDay(item, env.today) ? null : env.today, env)
  return { ...r, timeline: { action: 'note', content: isInMyDay(item, env.today) ? '移出我的一天' : '加入我的一天' } }
}

/**
 * 安排日 = 安排在哪天做这件事，由 `my_day_date` 承载；`undefined` 就是「不安排」。
 * 普通日期语义（P1 批次 4）：可以是未来任何一天，不再次日自动失效。
 *
 * 提醒跟着安排日走（任务单 §3.2）：
 *   · 提醒落在**原安排日**那天的 → 挪到新的一天、钟点不变（remind 是同步字段，
 *     挪了要进发件箱，和 my_day_date 在同一笔写里走）；
 *   · 提醒在别的日子的 → 不动（界面负责弹「没跟着挪」的提示）；
 *   · 改成「不安排」时 → 提醒也不动。
 */
export function setPlanDate(item: Item, date: string | null, env: Env): ItemChange {
  const next = date ?? undefined
  if (item.myDayDate === next) throw new DomainError('NO_CHANGE', '安排日没变')
  if (next !== undefined && !isDateKey(next)) throw new DomainError('BAD_FIELD', '安排日必须是真实日期')
  const version = stamp(env.nowMs, item.myDayUpdatedAtMs)
  const patch: Partial<Item> = { myDayDate: next, myDayUpdatedAtMs: version,
    myDayUpdatedBy: env.writer ?? 'pc', myDayAsserted: 1, myDayOutboundPaused: 0 }
  const outbox: ItemChange['outbox'] = [{ event: 'my_day', payload: {
    my_day_date: next ?? null, my_day_updated_at_ms: version, my_day_updated_by: env.writer ?? 'pc' } }]
  if (next !== undefined) followReminder(item, next, patch, outbox, env)
  return {
    patch,
    timeline: { action: 'note', content: next === undefined ? '改为不安排' : `安排日改为 ${next}` },
    outbox,
  }
}

/** 提醒跟着安排日走（setPlanDate 与 delay 的 plan 支路共用同一份规则）：
 *  落在**原安排日**那天的提醒挪到新的一天、钟点不变、进发件箱；
 *  在别的日子的不动。调用方保证 next 是真实日期。 */
function followReminder(
  item: Item, next: string, patch: Partial<Item>, outbox: ItemChange['outbox'], env: Env,
): void {
  if (!item.remindAt || !item.myDayDate) return
  const inst = parseReminderInstant(item.remindAt)
  if (inst === null) return
  const at = businessDateTimeParts(inst)
  if (at.date !== item.myDayDate) return
  const remindAt = businessReminderInstant(next, at.hour, at.minute)
  if (remindAt === item.remindAt) return   // 新安排日就是提醒本来的日子，白抬版本戳的事不做
  const remindStamp = stamp(env.nowMs, item.remindUpdatedAtMs)
  patch.remindAt = remindAt
  patch.remindUpdatedAtMs = remindStamp
  outbox.push({ event: 'remind', payload: { remind_at: remindAt, remind_updated_at_ms: remindStamp } })
}

/** 延期的参数。`trigger` 记来源：
 *  - `'plan'`：改安排日、新安排日晚于截止日 → 安排日、截止日一起改（新截止日 ≥ 新安排日）
 *  - `'due'`：截止日往后改或清空 → 只动截止日，安排日留在原处
 *  `reason` 是快捷选项（「其他」视作没选），`note` 是自由说明。 */
export interface DelayArgs {
  trigger: 'plan' | 'due'
  toDue: string | null
  planDate?: string | null
  reason: string | null
  note: string
}

/** 延期（P1 批次 4 阶段 B，§3.5）。
 *
 *  和普通改截止日的区别在三处，全是**审计口径**：
 *   1. 必须留一句「为什么」——选了快捷项可以不写正文，选「其他」或没选必须写；
 *   2. timeline 落一条 `delay`，content 是结构化 JSON（fromDue/toDue/reason/note/trigger），
 *      手机看不到它——同步只走 due 字段本身；
 *   3. `linkBatch` 让这条记录和 due_at 的 edit_log 共用批次号，事后能对上。
 *
 *  记录（WORK_NOTE）没有截止日，谈不上延期；已闭环的也不再延。 */
export function delay(item: Item, args: DelayArgs, env: Env): ItemChange {
  if (item.type === 'WORK_NOTE') throw new DomainError('BAD_FIELD', '记录没有截止日，谈不上延期')
  if (item.status === 'DONE') throw new DomainError('BAD_FIELD', '已闭环的事项不再延期')
  if (!item.dueAt) throw new DomainError('BAD_FIELD', '没有截止日，谈不上延期')
  const note = args.note.trim()
  if ((!args.reason || args.reason === '其他') && !note)
    throw new DomainError('BAD_FIELD', '不写原因就得写说明')

  const patch: Partial<Item> = { updatedAtMs: stamp(env.nowMs, item.updatedAtMs) }
  const outbox: ItemChange['outbox'] = []
  const dueStamp = stamp(env.nowMs, item.dueUpdatedAtMs)
  patch.dueUpdatedAtMs = dueStamp

  if (args.trigger === 'plan') {
    const plan = args.planDate ?? undefined
    if (plan === undefined) throw new DomainError('BAD_FIELD', '改安排日引起的延期要给出新安排日')
    if (!isDateKey(plan)) throw new DomainError('BAD_FIELD', '安排日必须是真实日期')
    if (plan <= item.dueAt) throw new DomainError('BAD_FIELD', '安排日没超过截止日，不算延期')
    if (args.toDue === null) throw new DomainError('BAD_FIELD', '改安排日引起的延期要定新截止日')
    if (!isDateKey(args.toDue)) throw new DomainError('BAD_FIELD', '截止日必须是真实日期')
    if (args.toDue < plan) throw new DomainError('BAD_FIELD', '新截止日不能早于新安排日')
    patch.dueAt = args.toDue
    if (item.myDayDate !== plan) {
      const version = stamp(env.nowMs, item.myDayUpdatedAtMs)
      Object.assign(patch, { myDayDate: plan, myDayUpdatedAtMs: version,
        myDayUpdatedBy: 'pc', myDayAsserted: 1, myDayOutboundPaused: 0 })
      outbox.push({ event: 'my_day', payload: { my_day_date: plan,
        my_day_updated_at_ms: version, my_day_updated_by: 'pc' } })
    }
    followReminder(item, plan, patch, outbox, env)
  } else if (args.trigger === 'due') {
    if (args.toDue !== null && (!isDateKey(args.toDue) || args.toDue <= item.dueAt))
      throw new DomainError('BAD_FIELD', '只有往后改或清空截止日才算延期')
    patch.dueAt = args.toDue ?? undefined
  } else {
    throw new DomainError('BAD_FIELD', '未知延期触发方式')
  }

  outbox.unshift({
    event: 'due',
    payload: { due_at: patch.dueAt ?? '', due_updated_at_ms: dueStamp },
  })
  const content = JSON.stringify({
    fromDue: item.dueAt, toDue: args.toDue, reason: args.reason, note, trigger: args.trigger,
  })
  return { patch, timeline: { action: 'delay', content, linkBatch: true }, outbox }
}

/**
 * 归属：工程 / 日常。独立版本入箱；仅共同启用 domain_v1 的 v2 会话下发。
 * 问题一律归工程（库里的列级 CHECK 兜同一条，这里先给出业务错误）。
 */
export function setDomain(item: Item, domain: ItemDomain, env: Env): ItemChange {
  if (item.domain === domain) throw new DomainError('NO_CHANGE', '归属没变')
  if (domain === 'daily' && item.type === 'SITE_ISSUE')
    throw new DomainError('BAD_FIELD', '问题一律归工程')
  const version = stamp(env.nowMs, item.domainUpdatedAtMs)
  return {
    patch: { domain, domainUpdatedAtMs: version, domainUpdatedBy: 'pc', domainAsserted: 1 },
    timeline: { action: 'note', content: `归属改为${domain === 'work' ? '工程' : '日常'}` },
    outbox: [{ event: 'domain', payload: { domain, domain_updated_at_ms: version, domain_updated_by: 'pc' } }],
  }
}

/* ══════════════════════════════════════════════════════════════
 * 阶段 2：新建 / 改字段 / 删除
 * ══════════════════════════════════════════════════════════════ */

/**
 * 哪些字段改了要下行。
 *
 * 出处是契约 03 §「同步矩阵」那张表：
 *
 *   | 事项正文/类型/状态 | 上行 items      | 下行 create/status/close/promote |
 *   | 截止/提醒          | 上行 items presence | 下行 due / remind            |
 *
 * **注意 `create` 不是「新建」，是「这条的完整状态」**——一个 upsert。
 * 所以电脑端改正文，下行发的也是 `create`。协议里根本没有「编辑」事件，
 * 不读契约的话很容易自己发明一个，或者干脆漏掉正文的下行。
 *
 * 其余字段（优先级 / 标签 / 严重度 / 步骤 / 备注 / 重复规则）
 * 是电脑本地的，见 `00-总体规划` §四，一律不下行。
 */
const SYNCED_AS_CREATE = new Set(['text', 'category', 'photos', 'businessDate'])

/** 可以被 patch 改的字段。**白名单**——不在表里的一律拒。 */
export type PatchableField =
  | 'text' | 'note' | 'category' | 'severity' | 'priority'
  | 'dueAt' | 'remindAt' | 'repeat' | 'steps' | 'tags' | 'businessDate'

type NonNullablePatch = Omit<Pick<Item, PatchableField>, 'dueAt' | 'remindAt' | 'repeat'>
export type ItemPatch = Partial<NonNullablePatch> & {
  dueAt?: string | null
  remindAt?: string | null
  repeat?: RepeatRule | null
}

/**
 * 改字段。
 *
 * 三条要点：
 *
 * 1. **改 `dueAt` 必抬 `dueUpdatedAtMs`，改 `remindAt` 必抬 `remindUpdatedAtMs`。**
 *    这两个戳是协议的字段级 LWW 依据，不抬的话手机端一个旧值就能赢回去。
 *    （原型的 `Item` 里根本没这两个字段，1b 补的。）
 * 2. **`statusUpdatedAtMs` 一个字都不许碰。** 契约 03 原话：
 *    「内容/管理编辑不得抬升该戳」。改正文不是生命周期变化。
 * 3. 值没变的字段直接丢掉——否则点进点出都会产生一条 `edit_log`，审计日志会被噪声淹掉。
 */
export function patchItem(item: Item, patch: ItemPatch, env: Env): ItemChange {
  const changed: ItemPatch = {}
  for (const [k, v] of Object.entries(patch) as [PatchableField, unknown][]) {
    let normalized = (k === 'dueAt' || k === 'remindAt' || k === 'repeat') && v === null
      ? undefined
      : v
    if (k === 'remindAt' && typeof normalized === 'string') {
      try {
        normalized = normalizeReminderInstant(normalized)
      } catch {
        throw new DomainError('BAD_FIELD', '提醒时间不是合法的业务时刻')
      }
    }
    if (!same((item as unknown as Record<string, unknown>)[k], normalized)) {
      (changed as Record<string, unknown>)[k] = normalized
    }
  }
  const keys = Object.keys(changed) as PatchableField[]
  if (keys.length === 0) throw new DomainError('NO_CHANGE', '没有字段发生变化')

  if (keys.includes('category') && item.type !== 'SITE_ISSUE') {
    throw new DomainError('BAD_FIELD', '只有问题才有分类')
  }
  if (keys.includes('category') && !changed.category) {
    throw new DomainError('BAD_FIELD', '问题的分类必填，不能清空')
  }

  // Nullable RPC values were normalized to undefined above before entering the domain patch.
  const next = { ...changed, updatedAtMs: stamp(env.nowMs, item.updatedAtMs) } as Partial<Item>
  const outbox: ItemChange['outbox'] = []

  if (keys.includes('dueAt')) {
    const s = stamp(env.nowMs, item.dueUpdatedAtMs)
    next.dueUpdatedAtMs = s
    outbox.push({ event: 'due', payload: { due_at: changed.dueAt ?? '', due_updated_at_ms: s } })
  }
  if (keys.includes('remindAt')) {
    const s = stamp(env.nowMs, item.remindUpdatedAtMs)
    next.remindUpdatedAtMs = s
    outbox.push({ event: 'remind', payload: { remind_at: changed.remindAt ?? '', remind_updated_at_ms: s } })
  }
  if (keys.some(k => SYNCED_AS_CREATE.has(k))) {
    // create = 整条的完整状态。payload 留空，阶段 3 发送时从行里取当前值。
    outbox.push({ event: 'create', payload: { reason: 'edit' } })
  }

  return { patch: next, timeline: { action: 'note', content: describe(item, changed) }, outbox }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  return JSON.stringify(a) === JSON.stringify(b)
}

const FIELD_LABEL: Record<string, string> = {
  text: '标题', note: '备注', category: '分类', severity: '严重度', priority: '优先级',
  dueAt: '截止', remindAt: '提醒', repeat: '重复', steps: '步骤', tags: '标签',
  businessDate: '业务日',
}

function describe(item: Item, changed: ItemPatch): string {
  const parts: string[] = []
  for (const [k, v] of Object.entries(changed)) {
    const label = FIELD_LABEL[k] ?? k
    if (k === 'text') parts.push('改标题')
    else if (v == null || v === '') parts.push(`清除${label}`)
    else if (k === 'steps' || k === 'tags') parts.push(`改${label}`)
    else if (k === 'repeat') parts.push(`重复改为${repeatLabel(v as RepeatRule)}`)
    else parts.push(`${label}改为 ${String(v)}`)
  }
  void item
  return parts.join('、')
}

/** 新建。id / 时间戳全部由调用方（service，即 main）给，domain 不产生。 */
export function newItem(
  input: { id: string; type: Item['type']; text: string; category?: Item['category'];
           dueAt?: string; myDayDate?: string },
  env: Env,
): { item: Item; change: ItemChange } {
  const text = input.text.trim()
  if (!text) throw new DomainError('BAD_FIELD', '正文不能为空')
  if (input.myDayDate !== undefined && !isDateKey(input.myDayDate)) throw new DomainError('BAD_FIELD','安排日必须是真实日期')

  /* 问题的分类必填（契约 03：「SITE_ISSUE 必填，其余两类恒空」）。
   * 界面新建时给不出分类，这里落一个默认值，详情面板里能改——
   * 比弹一个「先选分类」的对话框顺手，也比留空发出去违约强。 */
  const category = input.type === 'SITE_ISSUE' ? (input.category ?? '安全') : undefined

  const item: Item = {
    id: input.id,
    type: input.type,
    status: 'OPEN',
    text,
    businessDate: env.today,
    createdBy: 'pc',
    createdAtMs: env.nowMs,
    updatedAtMs: env.nowMs,
    statusUpdatedAtMs: env.nowMs,
    dueAt: input.dueAt,
    dueUpdatedAtMs: input.dueAt ? env.nowMs : undefined,
    photos: [],
    category,
    severity: input.type === 'SITE_ISSUE' ? 'mid' : undefined,
    steps: input.type === 'WORK_TASK' ? [] : undefined,
    tags: [],
    priority: 'normal',
    myDayDate: input.myDayDate,
    /* 本批创建时不开放归属选择，三类一律「工程」；独立版本在 v2 下同步。
     * 问题无论将来开不开放选择都只能是工程——库里的列级 CHECK 兜同一条，
     * 以后给 input 加归属时，SITE_ISSUE 仍须强制成 'work'。 */
    domain: 'work',
    domainUpdatedAtMs: stamp(env.nowMs, 0), domainUpdatedBy: 'pc', domainAsserted: 1,
    myDayUpdatedAtMs: stamp(env.nowMs, 0), myDayUpdatedBy: 'pc', myDayAsserted: 1,
    myDayOutboundPaused: 0,
    timeline: [],
  }

  return {
    item,
    change: {
      patch: {},                     // 整行是插入，不是更新
      timeline: { action: 'create', content: '创建' },
      outbox: [{ event: 'create', payload: { reason: 'new' } }],
    },
  }
}

/**
 * 删除。
 *
 * 墓碑字段必须在 payload 里带全：**行马上就没了**，
 * 阶段 3 发送时再想从 items 里捞 `last_known_type` 已经捞不到。
 * 这是「payload 只载行里恢复不出来的东西」那条原则最典型的一例。
 *
 * 契约 03 的墓碑字段：`id` / `deleted_at` / `deleted_at_ms` / `origin` / `last_known_type`。
 */
export function deleteItem(item: Item, env: Env): ItemChange {
  return {
    patch: {},
    timeline: { action: 'note', content: '删除' },
    outbox: [{
      event: 'delete',
      payload: {
        deleted_at_ms: env.nowMs,
        origin: 'pc',
        last_known_type: item.type,
      },
    }],
  }
}
