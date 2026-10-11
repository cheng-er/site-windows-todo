/* 页边 AI 助手（P2 线 D1）——「先做这 3 件」与四象限体检的建议生成
 *
 * 四条死规矩（任务单）：
 *   · **AI 只产建议，不碰库**——每条都要用户点按钮才写；
 *   · **少发为好**：本线只发标题（受 `contentScope().title` 管），
 *     步骤 / 备注 / 时间线**即使开着也不发**，照片永远不发；
 *   · **AI 说的不算数**：返回的 id 必须 ⊆ 发过去的集合；
 *     `up` 只能给现在不重要的、`down` 只能给现在重要且**没截止日**的；
 *     `plan` 的日期必须在 [今天, 今天+14]；理由一律截 40 字；
 *     first 与 addToday 不许相交；候选集与今天待办构造上就互斥；
 *   · **没配好 = 零请求**：`available()` 不过直接回 not-configured，
 *     一个请求都不发。
 *
 * 这里不 import rpc.ts / db.ts——Service 层只认注入的门面，
 * renderer 的类型检查也不该顺着这里拖进 node 依赖。
 */

import { addDays, businessDateTimeParts, diffDays, isDateKey } from '../domain/date.ts'
import type { AssistPick, AssistSug } from '../domain/assist-prefs.ts'
import type { Item, ItemDomain } from '../types.ts'
import { localUpdatedAt } from './mapper.ts'
import type { JsonSchema } from '../ai/types.ts'
import type { AiGateway } from './ai-gateway.ts'

export type { AssistPick, AssistSug, AssistSugKind } from '../domain/assist-prefs.ts'

/** 只取本线用到的两面：事项列表 + AI 门面。ItemService 天然满足。 */
export interface AssistDeps {
  items: { list(): Item[] }
  ai?: AiGateway | null
}

export interface AssistParams {
  /** YYYY-MM-DD 业务日；两个方法都只服务「今天这一页」。 */
  day: string
  domain: ItemDomain | 'all'
}

export interface AssistFail {
  ok: false
  /** 'not-configured'：界面当作没有 AI；'failed'：显示灰行「AI 暂不可用」。 */
  reason: 'not-configured' | 'failed'
  /** 已打码的原始说明，给界面转人话。 */
  error?: string
}

export interface MyDayFirstOk {
  ok: true
  provider: string
  model: string
  /** 今天待办里挑的，最多 3 条，按建议顺序。 */
  first: AssistPick[]
  /** 「还没排进今天」里挑的，最多 2 条；保证不在今天待办里、也不与 first 相交。 */
  addToday: AssistPick[]
}
export type MyDayFirstResult = MyDayFirstOk | AssistFail

export interface QuadCheckupOk {
  ok: true
  provider: string
  model: string
  /** 最多 5 条，程序校验过。 */
  suggestions: AssistSug[]
}
export type QuadCheckupResult = QuadCheckupOk | AssistFail

const REASON_MAX = 40

/* ── 发出去的载荷 ───────────────────────────────────────────
 * 只含结构字段（id、类型、归属、重要性、截止日、安排日、是否逾期、
 * 建了几天、几天没动、有没有提醒）+ 可选标题。
 * **刻意不带** steps / note / timeline / photos ——任务单钉死了，
 * 别因为开关开着就往 payload 里塞。 */
interface PayloadItem {
  id: string
  type: 'task' | 'issue'
  domain: ItemDomain
  priority: 'high' | 'normal'
  dueAt?: string
  planDate?: string
  overdue: boolean
  ageDays: number
  idleDays: number
  hasReminder: boolean
  title?: string
}

const toPayload = (it: Item, day: string, withTitle: boolean): PayloadItem => {
  const row: PayloadItem = {
    id: it.id,
    type: it.type === 'SITE_ISSUE' ? 'issue' : 'task',
    domain: it.domain,
    priority: it.priority === 'high' ? 'high' : 'normal',
    overdue: !!it.dueAt && it.dueAt < day,
    ageDays: Math.max(0, diffDays(it.businessDate, day)),
    idleDays: Math.max(0, diffDays(businessDateTimeParts(localUpdatedAt(it)).date, day)),
    hasReminder: !!it.remindAt,
  }
  if (it.dueAt) row.dueAt = it.dueAt
  if (it.myDayDate) row.planDate = it.myDayDate
  if (withTitle) row.title = it.text
  return row
}

/** 建议池 = 没做完的待办 + 问题（随手记不进池），按归属过滤。 */
const pool = (items: Item[], p: AssistParams): Item[] =>
  items.filter(it => it.type !== 'WORK_NOTE' && it.status !== 'DONE'
    && (p.domain === 'all' || it.domain === p.domain))

/** 一次请求最多发 60 条。超了按「逾期 → 7 天内截止 → 重要 → 最近更新」取舍，
 * 让 AI 先看最该看的；剩下没发出去的也就永远不会被建议（id ⊆ 发出集合）。 */
const PAYLOAD_MAX = 60
function capPool(items: Item[], day: string): Item[] {
  if (items.length <= PAYLOAD_MAX) return items
  const d7 = addDays(day, 7)
  return items
    .map((it, i) => ({ it, i,
      k: [it.dueAt && it.dueAt < day ? 0 : 1,
          it.dueAt && it.dueAt <= d7 ? 0 : 1,
          it.priority === 'high' ? 0 : 1] as const }))
    .toSorted((a, b) =>
      a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2]
      || localUpdatedAt(b.it) - localUpdatedAt(a.it) || a.i - b.i)
    .slice(0, PAYLOAD_MAX)
    .map(x => x.it)
}

/** id ⊆ 发出集合、去重、截量、理由截 40 字。 */
function picks(raw: unknown, allowed: ReadonlySet<string>, cap: number): AssistPick[] {
  if (!Array.isArray(raw)) return []
  const out: AssistPick[] = []
  for (const e of raw) {
    if (out.length >= cap) break
    if (!e || typeof e !== 'object') continue
    const { id, reason } = e as { id?: unknown; reason?: unknown }
    if (typeof id !== 'string' || !allowed.has(id) || out.some(x => x.id === id)) continue
    out.push({ id, reason: typeof reason === 'string' ? reason.slice(0, REASON_MAX) : '' })
  }
  return out
}

const fail = (res: { reason: string; message: string }): AssistFail =>
  ({ ok: false, reason: 'failed', error: res.message })

/** 渲染端开局探一下：两个用途各自配没配好。本地判断，不发任何外部请求。 */
export function assistAvailable(svc: AssistDeps): { fast: boolean; deep: boolean } {
  return { fast: svc.ai?.available('fast') === true, deep: svc.ai?.available('deep') === true }
}

/* ── 我的一天「先做这 3 件」 ──────────────────────────────── */

const MYDAY_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    first: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, reason: { type: 'string' } },
        required: ['id', 'reason'],
        additionalProperties: false,
      },
    },
    addToday: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, reason: { type: 'string' } },
        required: ['id', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['first', 'addToday'],
  additionalProperties: false,
}

const MYDAY_SYSTEM = [
  '你是工地排程助手。看「今天的待办」和「还没排进今天的事项」，给出建议。只输出 JSON，不要任何解释。',
  '规则：',
  '- first：从 todo 里挑最多 3 条今天先做，按建议顺序排；每条带 40 字以内的理由。',
  '- addToday：从 notToday 里挑最多 2 条建议补排进今天；每条带 40 字以内的理由。',
  '- notToday 里的都是**不在今天待办里**的：以前排过没做完的、或明后天才截止的。它和 todo 不相交，同一条 id 不许两边都出现。',
  '- 只能用给到的 id；拿不准就少挑，不要硬凑。',
].join('\n')

export async function assistMyDayFirst(svc: AssistDeps, p: AssistParams): Promise<MyDayFirstResult> {
  const ai = svc.ai
  if (!ai || !ai.available('deep')) return { ok: false, reason: 'not-configured' }

  const items = pool(svc.items.list(), p)
  /* 与 day-pools 同口径：我的一天 = 排了今天 + 截止已到（自动进）。
   * 「还没排进今天」（设计 D-1b）= 不在今天待办里，且：
   *   · 以前排过哪天做（planDate < 今天）没做完、也没挪到今天；或
   *   · 明天/后天截止。
   * 两个条件都显式排除「已在今天」——候选集和 todo 构造上互斥。 */
  const inToday = (it: Item): boolean => it.myDayDate === p.day || (!!it.dueAt && it.dueAt <= p.day)
  const todoPool = items.filter(inToday)
  const notTodayPool = items.filter(it => !inToday(it)
    && ((!!it.myDayDate && it.myDayDate < p.day)
      || (!!it.dueAt && it.dueAt <= addDays(p.day, 2))))
  /* 60 条上限作用在两池的**并集**上（返工 r2 / R1-I3）：先分池再各截会让
   * 池外的无关项挤掉真正的今天待办。截完再按原归属分回去。 */
  const capped = new Set(capPool([...todoPool, ...notTodayPool], p.day).map(it => it.id))
  const todo = todoPool.filter(it => capped.has(it.id))
  const notToday = notTodayPool.filter(it => capped.has(it.id))
  /* 不变式钉死：候选集 ∩ todo = ∅。capPool 不动 id，这里只是防以后谁改口径。 */
  const todoIdSet = new Set(todo.map(it => it.id))
  if (notToday.some(it => todoIdSet.has(it.id))) {
    throw new Error('assist.myDayFirst: 候选集与今天待办相交')
  }
  const withTitle = ai.contentScope().title === true
  const pack = (list: Item[]) => list.map(it => toPayload(it, p.day, withTitle))

  const res = await ai.complete('deep', {
    system: MYDAY_SYSTEM,
    messages: [{ role: 'user', content: JSON.stringify({ today: p.day, todo: pack(todo), notToday: pack(notToday) }) }],
    schema: MYDAY_SCHEMA,
    maxTokens: 600,
    timeoutMs: 20_000,
  })
  if (!res.ok) return fail(res)

  const body = (res.json ?? {}) as { first?: unknown; addToday?: unknown }
  const candIds = new Set(notToday.map(it => it.id))
  const first = picks(body.first, todoIdSet, 3)
  const firstIds = new Set(first.map(x => x.id))
  /* AI 若把同一条塞进两个数组，addToday 退让——它已在「先做」里，不再当「还没排」。
   * 先剔除再截 2 条：名额留给真正没排进今天的。 */
  const addTodayAllowed = new Set([...candIds].filter(id => !firstIds.has(id)))
  const addToday = picks(body.addToday, addTodayAllowed, 2)
  return { ok: true, provider: res.provider, model: res.model, first, addToday }
}

/* ── 四象限 AI 体检 ──────────────────────────────────────── */

const QUAD_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['up', 'down', 'plan'] },
          id: { type: 'string' },
          reason: { type: 'string' },
          date: { type: ['string', 'null'] },
        },
        required: ['kind', 'id', 'reason', 'date'],
        additionalProperties: false,
      },
    },
  },
  required: ['suggestions'],
  additionalProperties: false,
}

const QUAD_SYSTEM = [
  '你是工地排程助手。看这批没做完的待办和问题（payload 里有结构字段，priority/planDate/dueAt/overdue/ageDays/idleDays），给调整建议。只输出 JSON，不要任何解释。',
  '每条建议：kind + id + 40 字以内的 reason；最多 5 条；同一条事项只给一条。拿不准就别给。',
  'kind：',
  '- up：可能该标重要（priority 是 normal 才给）；',
  '- down：标了重要但很久没动、也没截止日（priority 是 high 才给）；',
  '- plan：还没安排哪天做（planDate 没有或已过去才给），并给一个 date（YYYY-MM-DD），必须在 today 起 14 天内、含今天。up/down 时 date 填 null。',
].join('\n')

export async function assistQuadCheckup(svc: AssistDeps, p: AssistParams): Promise<QuadCheckupResult> {
  const ai = svc.ai
  if (!ai || !ai.available('fast')) return { ok: false, reason: 'not-configured' }

  const items = capPool(pool(svc.items.list(), p), p.day)
  const withTitle = ai.contentScope().title === true
  const res = await ai.complete('fast', {
    system: QUAD_SYSTEM,
    messages: [{ role: 'user', content: JSON.stringify({ today: p.day, items: items.map(it => toPayload(it, p.day, withTitle)) }) }],
    schema: QUAD_SCHEMA,
    maxTokens: 800,
    timeoutMs: 15_000,
  })
  if (!res.ok) return fail(res)

  const byId = new Map(items.map(it => [it.id, it] as const))
  const raw = (res.json ?? {}) as { suggestions?: unknown }
  const out: AssistSug[] = []
  if (Array.isArray(raw.suggestions)) {
    for (const e of raw.suggestions) {
      if (out.length >= 5) break
      if (!e || typeof e !== 'object') continue
      const { kind, id, reason, date } = e as { kind?: unknown; id?: unknown; reason?: unknown; date?: unknown }
      if (kind !== 'up' && kind !== 'down' && kind !== 'plan') continue
      if (typeof id !== 'string') continue
      const it = byId.get(id)
      if (!it || out.some(x => x.id === id)) continue
      const sug: AssistSug = { kind, id, reason: typeof reason === 'string' ? reason.slice(0, REASON_MAX) : '' }
      if (kind === 'up') {
        if (it.priority === 'high') continue         // 只能给现在不重要的
      } else if (kind === 'down') {
        /* 只能给现在重要、且没截止日的。「很久没动」交给 AI 判断；
         * 有截止日的在程序这里直接丢（D-5）。 */
        if (it.priority !== 'high' || it.dueAt) continue
      } else {
        /* plan：日期必须落在 [今天, 今天+14]；事项已经排了今天或以后就不重复建议。 */
        if (typeof date !== 'string' || !isDateKey(date) || date < p.day || date > addDays(p.day, 14)) continue
        if (it.myDayDate && it.myDayDate >= p.day) continue
        sug.date = date
      }
      out.push(sug)
    }
  }
  return { ok: true, provider: res.provider, model: res.model, suggestions: out }
}
