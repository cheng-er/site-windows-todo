/* 页边 AI 助手（renderer 侧，P2 线 D1，返工 r1）
 *
 * 组件只管渲染，状态全在这里，四件事：
 *
 *   0. **可用性探测**：`assist.available` 本地读（不发外部请求）。
 *      回包之前渲染端不知道 AI 配没配好——一个 AI 字都不画；
 *      变更广播来了重取一次，`ai.configure` 之后不用切页就能生效。
 *
 *   1. **当日缓存**：ui-prefs 的 assist 段，按 `day|domain` 分槽，
 *      每侧（myday/quad）当天最多 3 槽，落盘只留今天的。
 *      只有成功的结果落盘；失败和「没配好」只记本次会话，
 *      刷新就重新来——缓存文件不该替用户记住一次网络抖动。
 *      「没配好」和「缓存被挤掉」是两种状态：前者整页当没有 AI，
 *      后者槽没了照常出「none」让用户决定要不要再来一次。
 *
 *   2. **发起**：`assist.myDayFirst` / `assist.quadCheckup`，
 *      两条都是 local-only + read（不发 `mutate`，不会触发全量重拉）。
 *      我的一天每天自动发一次（待办 ≥3 件），四象限点开体检盒才发；
 *      集合变了都不自动重发，出「重新检查」等用户点。
 *
 *   3. **AI 写**：每条建议点了才算。信封 `__ai:{opId,provider,model}`，
 *      点一次一个新 opId；toast 带「撤销」调 `ai.undo`。
 *      `UNKNOWN_METHOD`（假后端）和 `FORBIDDEN`（远程页）都按「没配好」处理——
 *      AI 本来就不该在那些链路出现，静默比亮一行错误诚实。
 */

import { useEffect, useSyncExternalStore } from 'react'
import { ClientError, type AppClient } from '@core/client.ts'
import type {
  AssistPrefs, AssistSug, MyDayAssistCache, QuadAssistCache, SetSig,
} from '@core/domain/assist-prefs.ts'
import type { MyDayFirstResult, QuadCheckupResult } from '@core/service/assist.ts'
import { batchFailureText, rpcErrorText } from './errors'
import { saveUiPrefs } from './ui-prefs'
import { today } from './date'
import type { DomainSel } from './item'

/* 模块内存。`prefs` 与磁盘同步；其余是会话标记——
 * 不落盘的理由见文件头第 1 条。 */
let prefs: AssistPrefs = {}
const inflight = new Map<string, number>()

/* 缓存和异步会话状态共用订阅。组件每次通知后重读自己的当前槽，
 * 不把回包里的号码经回调送到 App（返工 r3 / R2-I2、R2-M1）。 */
const subscribers = new Set<() => void>()
let version = 0
export function subscribeAssist(listener: () => void): () => void {
  subscribers.add(listener)
  return () => { subscribers.delete(listener) }
}
function notifyAssist(): void {
  version++
  for (const listener of subscribers) listener()
}
const assistSnapshot = (): number => version
export function useAssistVersion(): number {
  return useSyncExternalStore(subscribeAssist, assistSnapshot)
}

const slotKey = (day: string, domain: DomainSel): string => `${day}|${domain}`
const requestKey = (type: 'myday' | 'quad', slot: string): string => `${type}:${slot}`
/** 加载文案只取实际在途状态，已有缓存/none/attempted 均不能代替它。 */
export function assistPending(type: 'myday' | 'quad', day: string, domain: DomainSel): boolean {
  return inflight.has(requestKey(type, slotKey(day, domain)))
}

/* ── 当前业务日与代次（返工 r2 / R1-I2）────────────────────
 * `curDay` 是这一进程认定的业务日；翻过日界就 +1 代次并统一清扫：
 * 旧日的缓存、seen/attempted/fail/dismiss、号码一起清。
 * 每次请求记下发出时的 (日, 代次)；回包时对不上就整包丢——
 * 不写缓存、不改页面状态。 */
let curDay = today()
let assistGen = 0
/** 助手类型 + 槽共同隔离：只认该助手该槽最新一次发出的代次。 */
const reqGen = new Map<string, number>()

/* 「没配好」/失败按 slotKey 记（定义在下面两处用到前先声明） */
const mydayAttempted = new Set<string>()
const mydayFail = new Map<string, string>()
const mydayOff = new Set<string>()
const quadAttempted = new Set<string>()
const quadFail = new Map<string, string>()
const quadOff = new Set<string>()

function pickDay<T>(map: Record<string, T> | undefined, day: string): Record<string, T> | undefined {
  const out: Record<string, T> = {}
  for (const [k, v] of Object.entries(map ?? {})) if (k.startsWith(`${day}|`)) out[k] = v
  return Object.keys(out).length ? out : undefined
}

function pruneKeyed(col: { keys(): IterableIterator<string>; delete(k: string): boolean }, day: string): void {
  for (const k of [...col.keys()]) if (!k.startsWith(`${day}|`)) col.delete(k)
}

/** 翻日统一清扫：缓存槽 + 会话标记 + 在途代次，一个不留（R1-I2）。 */
function pruneToDay(day: string): void {
  prefs = { myday: pickDay(prefs.myday, day), quad: pickDay(prefs.quad, day) }
  for (const col of [mydayAttempted, mydayFail, mydayOff, quadAttempted, quadFail, quadOff]) {
    pruneKeyed(col, day)
  }
  for (const k of [...reqGen.keys()]) if (!k.split(':')[1]?.startsWith(`${day}|`)) reqGen.delete(k)
}

/** 每次发起/恢复/落盘前都过一遍：日界翻了就换代、清旧。 */
function sweep(): void {
  const d = today()
  if (d === curDay) return
  curDay = d
  assistGen++
  pruneToDay(d)
}

/** 集合签名（M-9）：条数 + 排序后 id 串的 djb2 哈希。
 *  只回答「集合变没变」，不还原 id 列表。 */
function setSig(ids: readonly string[]): SetSig {
  const s = [...ids].sort().join(' ')
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return { n: ids.length, h: (h >>> 0).toString(36) }
}
const sameSig = (sig: SetSig, ids: readonly string[]): boolean => {
  const b = setSig(ids)
  return sig.n === b.n && sig.h === b.h
}

/** 每天每侧最多 3 槽——work/daily/all 正好，兜底也截到这里。 */
const SLOT_MAX = 3

/** 写槽 + 清旧：只留 `day` 当天的槽（换天就全换），当天超 3 个丢最早的。 */
function putSlot<T>(map: Record<string, T> | undefined, key: string, val: T, day: string): Record<string, T> {
  const out = pickDay(map, day) ?? {}
  out[key] = val
  const keys = Object.keys(out)
  if (keys.length > SLOT_MAX) for (const k of keys.slice(0, keys.length - SLOT_MAX)) delete out[k]
  return out
}

/* ── 0. 可用性探测（返工 r1 / I-2）────────────────────────
 * `assist.available` 只回 `{fast, deep}`。`null` = 还没问回来，
 * 也是「不画任何 AI 字样」的暗号——组件靠 `avail?.deep === true` 判。 */

export interface AiAvail { fast: boolean; deep: boolean }

let avail: AiAvail | null = null
let availAsked = false
let availInflight: Promise<void> | null = null
/* 在途时又收到变更广播：记脏，旧回包落地后必须再取一次（R1-M1）。
 * 不然「配好 → 立即又改」会被淹没在第一次的回包里。 */
let availDirty = false

/** 配置翻篇：上次留下的「没配好/失败/已尝试」全作废，让新一轮重判。 */
function clearAttemptMarkers(): void {
  mydayAttempted.clear(); mydayFail.clear(); mydayOff.clear()
  quadAttempted.clear(); quadFail.clear(); quadOff.clear()
}

async function refreshAvail(client: AppClient, invalidated = false): Promise<void> {
  if (availInflight) { if (invalidated) availDirty = true; return availInflight }
  availInflight = (async () => {
    try {
      const r = await client.request<AiAvail>('assist.available', {})
      const next: AiAvail = { fast: r.fast === true, deep: r.deep === true }
      if (avail && (avail.fast !== next.fast || avail.deep !== next.deep)) clearAttemptMarkers()
      avail = next
      availAsked = true
      notifyAssist()
    } catch (e) {
      if (e instanceof ClientError && (e.code === 'UNKNOWN_METHOD' || e.code === 'FORBIDDEN')) {
        avail = { fast: false, deep: false }
        availAsked = true
        notifyAssist()
      }
      /* 其余错误保持「不知道」——下一轮广播/下次挂载再问。 */
    } finally {
      availInflight = null
      if (availDirty) { availDirty = false; await refreshAvail(client) }
    }
  })()
  return availInflight
}

/** 组件挂上就取一次；变更广播（含 `ai.configure` 之后的）每次重取。 */
export function useAiAvail(client: AppClient | null): AiAvail | null {
  const current = useSyncExternalStore(subscribeAssist, () => avail)
  useEffect(() => {
    if (!client) return
    if (!availAsked) void refreshAvail(client)
    return client.subscribe(() => void refreshAvail(client, true))
  }, [client])
  return client ? current : null
}

/** 启动时 ui-prefs 恢复；只留当天的槽——解析层滤过一道，这里再兜底（R1-I2）。 */
export function restoreAssistPrefs(p: AssistPrefs | undefined): void {
  sweep()
  prefs = { myday: pickDay(p?.myday, curDay), quad: pickDay(p?.quad, curDay) }
  notifyAssist()
}

/** 测试与 DevPanel：只清进程内缓存与标记，不写磁盘。 */
export function resetAssistMemory(): void {
  prefs = {}
  avail = null
  availAsked = false
  availInflight = null
  availDirty = false
  curDay = today()
  reqGen.clear()
  clearAttemptMarkers()
  inflight.clear()
  notifyAssist()
}

const persist = (fail: (m: string) => void): void => {
  sweep()                    // 落盘前最后再过一遍日界
  saveUiPrefs({ assist: prefs }, fail)
  notifyAssist()
}

/* ── 我的一天 ──────────────────────────────────────────── */

export type MydayGlossState =
  /** AI 没配好 / 链路没有这个方法：一个字都不渲染 */
  | { kind: 'off' }
  /** 还没发过：组件在 effect 里补发（待办 ≥3 才发） */
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'failed'; error: string }
  /** 「知道了」：当天收起，什么都不渲染 */
  | { kind: 'dismissed' }
  | { kind: 'ready'; cache: MyDayAssistCache; stale: boolean }

export function mydayGlossState(day: string, domain: DomainSel, todoIds: readonly string[]): MydayGlossState {
  sweep()
  const k = slotKey(day, domain)
  const c = prefs.myday?.[k]
  if (c) {
    if (c.dismissed) return { kind: 'dismissed' }
    return { kind: 'ready', cache: c, stale: !sameSig(c.sig, todoIds) }
  }
  if (mydayOff.has(k)) return { kind: 'off' }
  if (assistPending('myday', day, domain)) return { kind: 'loading' }
  if (mydayFail.has(k)) return { kind: 'failed', error: mydayFail.get(k)! }
  /* attempted 只代表「试过」，不代表「在加载」（R1-I2）：
   * 没缓存、没在途就回到 none，让组件按规则决定要不要自动发。 */
  return { kind: 'none' }
}

/** 旁注这一槽会不会真的渲染——App 靠它决定挂不挂 .has-rail（I-2）。 */
export function mydayGlossVisible(state: MydayGlossState): boolean {
  if (state.kind === 'off' || state.kind === 'dismissed') return false
  if (state.kind === 'none') return false
  return true
}

/** 「采纳顺序」当前生效的序号表（数组顺序即 1/2/3）；只读，不写。 */
export function mydayOrderIds(day: string, domain: DomainSel): string[] {
  sweep()
  return [...(prefs.myday?.[slotKey(day, domain)]?.order ?? [])]
}

/** 发一次「先做这 3 件」。自动与手动走同一条路；inflight 去重。
 *  回包带「发出日 + 代次」验证：翻日了或被更新的请求顶掉了就整包丢（R1-I2）。 */
export async function requestMydayFirst(
  client: AppClient, day: string, domain: DomainSel, todoIds: readonly string[],
): Promise<void> {
  const k = slotKey(day, domain)
  const reqKey = requestKey('myday', k)
  if (inflight.has(reqKey)) return
  sweep()
  /* 槽日不是本机业务日：live() 必假、回包注定被丢——不登记 attempted、不发、
   * 不 notify（1.4.5 C；否则回 none → effect 再发，无限重发真实 AI 请求）。 */
  if (day !== today()) return
  mydayAttempted.add(k)
  const gen = ++assistGen
  reqGen.set(reqKey, gen)
  inflight.set(reqKey, gen)
  notifyAssist()
  const sig = setSig(todoIds)
  /* 回包还能不能写：日界没翻、自己还是这个槽最新的一次发出 */
  const live = (): boolean => gen === reqGen.get(reqKey) && day === today()
  try {
    const r = await client.request<MyDayFirstResult>('assist.myDayFirst', { day, domain })
    if (!live()) return                    // 迟到的旧回包：整包丢
    if (!r.ok) {
      if (r.reason === 'not-configured') mydayOff.add(k)
      else mydayFail.set(k, r.error ?? '')
      return
    }
    prefs = {
      ...prefs,
      myday: putSlot(prefs.myday, k, {
        day, domain, sig,
        first: r.first, addToday: r.addToday,
        provider: r.provider, model: r.model,
        order: [], dismissed: false,
      }, day),
    }
    mydayFail.delete(k)
    persist(() => undefined)
  } catch (e) {
    if (!live()) return                    // 异常也一样：旧包不碰状态
    if (e instanceof ClientError && (e.code === 'UNKNOWN_METHOD' || e.code === 'FORBIDDEN')) mydayOff.add(k)
    else mydayFail.set(k, e instanceof ClientError ? e.message : String(e))
  } finally {
    if (inflight.get(reqKey) === gen) inflight.delete(reqKey)
    if (!live() && !prefs.myday?.[k] && !inflight.has(reqKey)) mydayAttempted.delete(k)
    notifyAssist()
  }
}

/** 「知道了」：当天收起旁注。槽还在、号码还在——重开当天不再弹。 */
export function dismissMydayGloss(day: string, domain: DomainSel, fail: (m: string) => void = console.warn): void {
  const k = slotKey(day, domain)
  const c = prefs.myday?.[k]
  if (!c) return
  prefs = { ...prefs, myday: { ...prefs.myday, [k]: { ...c, dismissed: true } } }
  persist(fail)
}

/** 「采纳顺序」：只写 ui-prefs，**不碰事项**。`null` = 取消标记。 */
export function adoptMydayOrder(
  day: string, domain: DomainSel, ids: string[] | null, fail: (m: string) => void = console.warn,
): void {
  const k = slotKey(day, domain)
  const c = prefs.myday?.[k]
  if (!c) return
  prefs = { ...prefs, myday: { ...prefs.myday, [k]: { ...c, order: ids ?? [] } } }
  persist(fail)
}

/* ── 四象限 ────────────────────────────────────────────── */

export type QuadAssistState =
  | { kind: 'off' }
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'failed'; error: string }
  /** 槽命中当天该归属；ids 和发出时不一样 = stale，等用户点「重新检查」（D-4） */
  | { kind: 'ready'; cache: QuadAssistCache; stale: boolean }

export function quadAssistState(day: string, domain: DomainSel, ids: readonly string[]): QuadAssistState {
  sweep()
  const k = slotKey(day, domain)
  const c = prefs.quad?.[k]
  if (c) return { kind: 'ready', cache: c, stale: !sameSig(c.sig, ids) }
  if (quadOff.has(k)) return { kind: 'off' }
  if (assistPending('quad', day, domain)) return { kind: 'loading' }
  if (quadFail.has(k)) return { kind: 'failed', error: quadFail.get(k)! }
  /* 同 myday：attempted 不等于 loading（R1-I2）。 */
  return { kind: 'none' }
}

/** 点开体检盒时发一次；`force` 是「重新检查」专用——集合变了只走它（D-4）。
 *  回包同样带「发出日 + 代次」验证（R1-I2）。 */
export async function requestQuadCheckup(
  client: AppClient, day: string, domain: DomainSel, ids: readonly string[], force = false,
): Promise<void> {
  const k = slotKey(day, domain)
  const reqKey = requestKey('quad', k)
  sweep()
  /* 同 myday：槽日不是本机业务日就不发——force（「重新检查」）也不例外（1.4.5 C）。 */
  if (day !== today()) return
  if (inflight.has(reqKey) || (!force && quadAttempted.has(k))) return
  quadAttempted.add(k)
  const gen = ++assistGen
  reqGen.set(reqKey, gen)
  inflight.set(reqKey, gen)
  notifyAssist()
  const sig = setSig(ids)
  const live = (): boolean => gen === reqGen.get(reqKey) && day === today()
  try {
    const r = await client.request<QuadCheckupResult>('assist.quadCheckup', { day, domain })
    if (!live()) return
    if (!r.ok) {
      if (r.reason === 'not-configured') quadOff.add(k)
      else quadFail.set(k, r.error ?? '')
      return
    }
    prefs = {
      ...prefs,
      quad: putSlot(prefs.quad, k, {
        day, domain, sig,
        suggestions: r.suggestions, provider: r.provider, model: r.model,
      }, day),
    }
    quadFail.delete(k)
    persist(() => undefined)
  } catch (e) {
    if (!live()) return
    if (e instanceof ClientError && (e.code === 'UNKNOWN_METHOD' || e.code === 'FORBIDDEN')) quadOff.add(k)
    else quadFail.set(k, e instanceof ClientError ? e.message : String(e))
  } finally {
    if (inflight.get(reqKey) === gen) inflight.delete(reqKey)
    if (!live() && !prefs.quad?.[k] && !inflight.has(reqKey)) quadAttempted.delete(k)
    notifyAssist()
  }
}

/* ── AI 写（点了才算）────────────────────────────────────── */

export interface AiAttribution { provider: string; model: string }
/** 提示条语气：error 左边画红（`.toast.err`），其余中性。由调用处显式给，不从文案猜。 */
export type ToastTone = 'info' | 'error'
export type ToastFn = (text: string, opts?: { sub?: string; undo?: () => void; tone?: ToastTone }) => void

interface AiUndoResult { undone: number; skipped: unknown[]; alreadyUndone?: boolean }
interface BatchLike { done?: string[]; failed?: { id: string; code: string }[] }

async function undoAiOp(client: AppClient, opId: string, toast: ToastFn): Promise<void> {
  try {
    const r = await client.mutate<AiUndoResult>('ai.undo', { opId })
    if (r.alreadyUndone) toast('已经撤销过了')
    else if (r.undone > 0 && r.skipped.length > 0) {
      /* 部分成功要说清两头：撤了几处、几处因为被改过没动（D-6） */
      toast(`已撤销 ${r.undone} 处；${r.skipped.length} 处已经被改过，没动`)
    }
    else if (r.skipped.length > 0) toast('已经被改过，没动')
    else if (r.undone > 0) toast('已撤销')
    else toast('没有可撤销的改动')
  } catch (e) {
    toast(rpcErrorText(e, '撤销没能完成'), { tone: 'error' })
  }
}

/** 一次点击 = 一个新 opId。method/args 由调用点给死，这里不猜语义：
 *  · 加到今天   → items.batch  { ids: [id], op: 'myDay' }
 *  · 标为重要   → items.patch  { id, priority }
 *  · 安排到某天 → items.setPlanDate { id, date }（日期不能早于今天，服务层拒） */
export async function aiWrite(
  client: AppClient,
  attr: AiAttribution,
  method: 'items.batch' | 'items.patch' | 'items.setPlanDate',
  args: Record<string, unknown>,
  label: string,
  title: string,
  toast: ToastFn,
): Promise<boolean> {
  const opId = crypto.randomUUID()
  let r: BatchLike | undefined
  try {
    r = await client.mutate<BatchLike>(method, {
      ...args,
      __ai: { opId, provider: attr.provider, model: attr.model },
    })
  } catch (e) {
    toast(rpcErrorText(e, `${label}没能完成`), { tone: 'error' })
    return false
  }
  /* items.batch 逐条报失败（M-2）：有人没动成不装成功；
   * NO_CHANGE 不算失败（它本来就在目标态）。 */
  const real = (r?.failed ?? []).filter(f => f.code !== 'NO_CHANGE')
  if (real.length) {
    const n = r?.done?.length ?? 0
    toast(`${label}：${n} 条已处理，${real.length} 条未处理：${batchFailureText(real[0]!.code)}`,
      n > 0 ? { sub: '按 AI 建议', undo: () => { void undoAiOp(client, opId, toast) }, tone: 'error' } : { tone: 'error' })
    return n > 0
  }
  toast(`已${label}：${title}`, {
    sub: '按 AI 建议',
    undo: () => { void undoAiOp(client, opId, toast) },
  })
  return true
}

/* ── 四象限建议的渲染前校验 ────────────────────────────────
 * core 已经过滤过一轮；这里再滤一轮**显示时**的口径：
 * 建议落缓存之后事项可能已变（别处改了优先级、排了日子），
 * 对不上的就当它不存在——和「id 不在集合就丢弃」同一个道理。 */

export interface SugItemShape { id: string; priority?: string; myDayDate?: string; dueAt?: string }

export function liveSug(sug: AssistSug, it: SugItemShape | undefined, today: string): boolean {
  if (!it) return false
  if (sug.kind === 'up') return it.priority !== 'high'
  if (sug.kind === 'down') return it.priority === 'high' && !it.dueAt
  return !!sug.date && sug.date >= today && (!it.myDayDate || it.myDayDate < today)
}
