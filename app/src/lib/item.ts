/* 事项级领域逻辑。纯函数，不碰 React、不碰存储——将来直接搬到主进程复用。 */

import type { CanonicalStatus, Item, RepeatRule, TimelineEntry } from '../types'
import { STATUS_LABEL } from '../types'
import { addDays, addMonths, today } from './date'

let seq = 0
const uid = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`

function push(item: Item, action: TimelineEntry['action'], content: string): TimelineEntry[] {
  return [...item.timeline, { id: uid(), atMs: Date.now(), action, content }]
}

export const repeatLabel = (r: RepeatRule): string =>
  r.kind === 'daily' ? '每天'
  : r.kind === 'weekly' ? '每周'
  : r.kind === 'monthly' ? '每月'
  : r.kind === 'yearly' ? '每年'
  : `每 ${r.everyDays} 天`

/** 按重复规则推进一次。基准是「已到期的那一天和今天里较晚的一个」——
 *  离线几天回来只算下一次，不补历史实例（Todoist / MS To Do 的做法）。 */
export function advanceDue(due: string | undefined, rule: RepeatRule): string {
  const base = due && due > today() ? due : today()
  switch (rule.kind) {
    case 'daily':   return addDays(base, 1)
    case 'weekly':  return addDays(base, 7)
    case 'monthly': return addMonths(base, 1)
    case 'yearly':  return addMonths(base, 12)
    case 'custom':  return addDays(base, Math.max(1, rule.everyDays))
  }
}

/** 点圆圈。
 *  - 普通事项：OPEN/FOLLOW_UP ⇄ DONE，可撤销，不填结果、不二次确认
 *  - 带重复的待办：完成时不落 DONE，而是把 due 推到下一次并回到未闭环，id 不变
 *  记录（WORK_NOTE）不该走到这里——它没有圆圈。 */
export function toggleDone(item: Item): Item {
  const now = Date.now()

  if (item.status !== 'DONE' && item.repeat && item.type === 'WORK_TASK') {
    const next = advanceDue(item.dueAt, item.repeat)
    return {
      ...item,
      dueAt: next,
      updatedAtMs: now,
      // 重复推进不是生命周期变化，不抬 statusUpdatedAtMs
      steps: item.steps?.map(s => ({ ...s, done: false })),
      timeline: push(item, 'status', `完成一次，下次 ${next}`),
    }
  }

  const to = item.status === 'DONE' ? 'OPEN' : 'DONE'
  return {
    ...item,
    status: to,
    updatedAtMs: now,
    statusUpdatedAtMs: now, // 撤销也要抬升，否则同步侧会被旧戳盖回去
    timeline: push(item, 'status', to === 'DONE' ? '闭环' : '撤销闭环'),
  }
}

/** 显式设状态。三态都能到——手机端会发 FOLLOW_UP 过来，界面必须够得着。
 *  任何生命周期变化都抬 statusUpdatedAtMs，它独立于 updatedAtMs（协议要求）。 */
export function setStatus(item: Item, to: CanonicalStatus): Item {
  if (item.status === to) return item
  const now = Date.now()
  return {
    ...item,
    status: to,
    updatedAtMs: now,
    statusUpdatedAtMs: now,
    timeline: push(item, 'status', `状态改为${STATUS_LABEL[to]}`),
  }
}

export function setField<K extends keyof Item>(item: Item, key: K, value: Item[K]): Item {
  return { ...item, [key]: value, updatedAtMs: Date.now() }
}

export function isInMyDay(item: Item): boolean {
  return item.myDayDate === today()
}

/** 我的一天：次日自动清空——判定用业务日，不用自然时间，
 *  所以应用连开几天不重启也会自己切。 */
export function toggleMyDay(item: Item): Item {
  return { ...item, myDayDate: isInMyDay(item) ? undefined : today(), updatedAtMs: Date.now() }
}

export function newItem(type: Item['type'], text: string): Item {
  const now = Date.now()
  const t = today()
  return {
    id: `pc-${now.toString(36)}${(seq++).toString(36)}`,
    type,
    status: 'OPEN',
    createdBy: 'pc',
    text,
    businessDate: t,
    createdAtMs: now,
    updatedAtMs: now,
    statusUpdatedAtMs: now,
    photos: [],
    tags: [],
    domain: 'work',
    // 问题分类必填（协议要求），新建时先给个默认值，详情面板里能改
    category: type === 'SITE_ISSUE' ? '安全' : undefined,
    severity: type === 'SITE_ISSUE' ? 'mid' : undefined,
    steps: type === 'WORK_TASK' ? [] : undefined,
    timeline: [{ id: uid(), atMs: now, action: 'create', content: '创建' }],
  }
}
