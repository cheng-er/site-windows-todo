/* 数据接入层 —— TanStack Query ＋ 并发安全的乐观更新
 *
 * 这个文件替掉了原型的 `mock/api.ts`。`docs/architecture/01-架构-进程分工与传输壳.md` §3.4 已经写明
 * 「接真 API 后一行不用改」那句是**不成立**的：
 * 原来的 `commit(label)` 只收一个中文动作名，表达不了任何真实写入。
 * 能原样保留的是**交互体验和失败提示**，不是数据编排代码。
 *
 * 最要紧的一条在下面 `useItemMutation` 的注释里：
 * **TanStack Query 官方的乐观更新示例有并发缺陷，不能照抄。**
 */

import { useCallback, useEffect, useMemo } from 'react'
import {
  useMutation, useQuery, useQueryClient, type QueryClient,
} from '@tanstack/react-query'
import type { AppClient } from '@core/client.ts'
import { ClientError } from '@core/client.ts'
import type { BatchOp, CanonicalStatus, DoneToken, Filter, Item, Priority, SavedFilter, Template, TemplateRow, UndoDoneResult } from '@core/types.ts'
import type { CsvWarning } from '@core/service/export-file.ts'
import type { ItemPatch } from '@core/domain/item.ts'
import { applyOptimistic, reconcile, rollback } from '@core/optimistic.ts'
import { batchFailureText, rpcErrorText } from './errors'
import { delayPatch, doneWord, planDatePatch, type DelayInput } from './item'
import { isRemotePage } from './http-transport'
import type { ToastTone } from './assist'
import { downloadRemotePhotos } from './photo-download'

export const ITEMS_KEY = ['items'] as const
export const FILTERS_KEY = ['filters'] as const
export const TEMPLATES_KEY = ['templates'] as const
export const DELAYS_KEY = ['delays'] as const
/** 提醒账本（批次 6）：设置视图与「没回应」标记。local-only——远程页调了必 FORBIDDEN。 */
export const REMINDER_SETTINGS_KEY = ['reminder-settings'] as const
export const REMINDER_UNANSWERED_KEY = ['reminder-unanswered'] as const

/** 本地延期记录的一条（`items.delays` 返回的原始形状；content 是 JSON，用 `delayOf` 解）。 */
export interface DelayRow { itemId: string; atMs: number; content: string }

/** main 写方法的返回。**权威版本在这里**，renderer 的乐观值只用于显示。 */
interface WriteResult { item: Item; revision: number; undoToken?: DoneToken }

/** 本机聚焦以五分钟兜底漏通知；隐藏期间继续收 IPC，普通托盘开合无需全量读取。 */
const FOCUS_RECONCILE_MS = 5 * 60_000
interface ItemsRead {
  sequence: number
  generation: number
  revision?: number
  signal: AbortSignal
  done: Promise<boolean>
}
interface ItemsSync {
  generation: number
  sequence: number
  revision?: number
  broadcastRevision?: number
  read?: ItemsRead
  confirmed?: ItemsRead
  lastReconciledAt: number
  needsReconcile: boolean
}
// 不共用不同后端/QueryClient 的版本；切换 DevPanel 后旧请求不能确认新后端。
const itemsSync = new WeakMap<QueryClient, WeakMap<AppClient, ItemsSync>>()
function syncFor(client: AppClient, qc: QueryClient): ItemsSync {
  let clients = itemsSync.get(qc)
  if (!clients) { clients = new WeakMap(); itemsSync.set(qc, clients) }
  let state = clients.get(client)
  if (!state) {
    state = { generation: 0, sequence: 0, lastReconciledAt: 0, needsReconcile: true }
    clients.set(client, state)
  }
  return state
}
const validRevision = (revision: number | undefined): revision is number =>
  revision !== undefined && Number.isSafeInteger(revision) && revision >= 0
const covers = (state: ItemsSync, read: ItemsRead | undefined, revision: number): boolean =>
  !!read && !read.signal.aborted && read.generation === state.generation
  && read.revision !== undefined && read.revision >= revision

async function refreshItems(client: AppClient, qc: QueryClient, revision?: number, force = false): Promise<void> {
  const state = syncFor(client, qc)
  if (validRevision(revision)) {
    state.revision = Math.max(state.revision ?? revision, revision)
    if (!force) {
      if (!state.needsReconcile && covers(state, state.confirmed, revision)) return
      const read = state.read
      // 只共享覆盖此版本的请求；被乐观更新取消的读取不算覆盖。
      if (covers(state, read, revision)) {
        await read!.done
        if (!state.needsReconcile && covers(state, state.confirmed, revision)) return
        if (state.read !== read) return refreshItems(client, qc, revision)
      }
    }
  }
  const previousRead = state.read
  await qc.invalidateQueries({ queryKey: ITEMS_KEY })
  // Query 会共享尚无缓存的首次读取，即使 invalidate 请求取消旧读。
  // 若那份快照开始得太早，完成后再读，避免启动期间的广播落空。
  if (previousRead && state.read === previousRead && qc.getQueryState(ITEMS_KEY)?.status === 'success'
    && (previousRead.generation !== state.generation || (validRevision(revision) && !covers(state, previousRead, revision)))) {
    await qc.invalidateQueries({ queryKey: ITEMS_KEY })
  }
}

function settleItemWrites(client: AppClient, qc: QueryClient, results?: { revision?: number }[]): Promise<void> {
  // 失败、NO_CHANGE、部分成功或旧接口没有版本号：仍全量对账。
  if (!results?.length || results.some(r => !validRevision(r.revision))) return refreshItems(client, qc, undefined, true)
  return refreshItems(client, qc, Math.max(...results.map(r => r.revision!)))
}

/* ── 读 ──────────────────────────────────────────────────────── */

/**
 * 全量拉一次，筛选与分组仍在 renderer 做。
 *
 * 为什么不按视图分别查：
 *   `01-架构` §5.0 已经定了「分组 / 筛选 / 日期格式化留 renderer」。
 *   全量拿回来还有一个实际好处——**乐观更新时左栏计数能立刻跟着动**。
 *   计数若来自另一个查询，点完圆圈得等重拉才更新，那一下就露馅了。
 *   数据量：现在 96 条，十年后几千条，一次全量是微秒级的事。
 */
export function useItems(client: AppClient) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: ITEMS_KEY,
    queryFn: ({ signal }) => {
      const state = syncFor(client, qc)
      const request = client.request<Item[]>('items.list', {})
      let finishRead!: (ok: boolean) => void
      const read: ItemsRead = {
        sequence: ++state.sequence, generation: state.generation, revision: state.revision, signal,
        done: new Promise<boolean>(resolve => { finishRead = resolve }),
      }
      const onAbort = (): void => finishRead(false)
      signal.addEventListener('abort', onAbort, { once: true })
      // 取消时立即放行等待中的写结算，不等待不可中断的 IPC/HTTP 返回。
      void request.then(() => {
        if (!signal.aborted && read.generation === state.generation) {
          state.confirmed = read
          state.lastReconciledAt = Date.now()
          state.needsReconcile = false
          finishRead(true)
        } else finishRead(false)
      }, () => {
        if (!signal.aborted && read.generation === state.generation) state.needsReconcile = true
        finishRead(false) // 原 request 仍交给 Query 报错，此 promise 仅供结算等待。
      }).finally(() => signal.removeEventListener('abort', onAbort))
      state.read = read
      return request
    },
    // 广播来了才重拉，不靠轮询也不靠 stale 时间
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}

/**
 * 订阅 main 的变更广播，收到就重拉。
 *
 * 普通 change 可复用写结算已经发起的全量读取；gap/重连始终全量对账。
 */
export function useChangeSubscription(client: AppClient, qc: QueryClient): void {
  useEffect(() => {
    return client.subscribe((reason, revision) => {
      const state = syncFor(client, qc)
      if (reason === 'resubscribe' || (validRevision(revision)
        && state.broadcastRevision !== undefined && revision < state.broadcastRevision)) {
        state.generation++
        state.revision = undefined
        state.broadcastRevision = undefined
        state.confirmed = undefined
        state.needsReconcile = true
      }
      if (validRevision(revision)) state.broadcastRevision = revision
      void refreshItems(client, qc, revision, reason !== 'change')
      /* 写操作可能顺手写了延期记录——一起失效，这条查询便宜 */
      void qc.invalidateQueries({ queryKey: DELAYS_KEY })
      /* 提醒账本变更（卡片动作/再响转没回应）也走同一条广播——两个本地键一起刷 */
      void qc.invalidateQueries({ queryKey: REMINDER_UNANSWERED_KEY })
      void qc.invalidateQueries({ queryKey: REMINDER_SETTINGS_KEY })
    })
  }, [client, qc])

  // 远程 SSE 不保证补发，保留聚焦即对账；本机隐藏仍收 IPC，仅异常或超时补账。
  useEffect(() => {
    const state = syncFor(client, qc)
    const onFocus = (): void => {
      if (isRemotePage()) { client.invalidate('manual'); return }
      if (qc.getQueryState(ITEMS_KEY)?.fetchStatus === 'fetching') return
      if (state.needsReconcile || Date.now() - state.lastReconciledAt >= FOCUS_RECONCILE_MS) client.invalidate('manual')
    }
    const onOffline = (): void => { state.needsReconcile = true }
    const onOnline = (): void => client.invalidate('resubscribe')
    window.addEventListener('focus', onFocus)
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [client, qc])
}

/** 保存的筛选。落库了，所以重开还在。 */
export function useSavedFilters(client: AppClient) {
  return useQuery({
    queryKey: FILTERS_KEY,
    queryFn: () => client.request<SavedFilter[]>('filters.list', {}),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}


export function useTemplates(client: AppClient) {
  return useQuery({
    queryKey: TEMPLATES_KEY,
    queryFn: () => client.request<Template[]>('templates.list', {}),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}

/** 本地延期记录（详情页「延期记录」节、统计页「延期原因」共用）。
 *  `items.delays` 是 local-only——远程页拿它必 FORBIDDEN，直接不查。 */
export function useDelays(client: AppClient) {
  return useQuery({
    queryKey: DELAYS_KEY,
    queryFn: () => client.request<DelayRow[]>('items.delays', {}),
    enabled: !isRemotePage(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}

/* ── 提醒（P1 批次 6）：全部 local-only ──────────────────────────
 * 远程页没有卡片窗，也没有托盘——这两个查询对它一律 FORBIDDEN，
 * `enabled` 直接挡住，而不是让它失败一次再退化。 */

/** 提醒设置视图（含「稍后」预设标签）。只在打开设置页时拉——别的页面用不到。 */
export function useReminderSettings(client: AppClient, enabled: boolean) {
  return useQuery({
    queryKey: REMINDER_SETTINGS_KEY,
    queryFn: () => client.request<ReminderSettingsView>('reminders.settings', {}),
    enabled: enabled && !isRemotePage(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}

/** 现在挂着「提醒没回应」标记的事项 id。小标跟着它走。 */
export function useUnansweredReminders(client: AppClient, enabled: boolean) {
  return useQuery({
    queryKey: REMINDER_UNANSWERED_KEY,
    queryFn: () => client.request<string[]>('reminders.unanswered', {}),
    enabled: enabled && !isRemotePage(),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  })
}

/** reminders.settings 返回的形状（main 端 ReminderService.settings()）。 */
export interface ReminderSettingsView {
  renotifyEveryMin: number
  renotifyMax: number
  snooze: { kind: 'minutes' | 'todayAt' | 'tomorrowAt'; minutes?: number; hour?: number; minute?: number }[]
  snoozeLabels: string[]
  morningOn: boolean
  morningAt: string
  osNotify: boolean
}

/* ── 写 ──────────────────────────────────────────────────────── */

export interface MutationInput {
  /** RPC 方法名 */
  method: string
  /** 受影响的事项 id。批量操作就是多个。 */
  ids: string[]
  /** 每个 id 的额外参数 */
  params?: (id: string) => Record<string, unknown>
  /** 乐观预测：界面立刻长什么样。**结果以 main 返回的为准。** */
  optimistic: (it: Item) => Item
  /** 失败提示里的动作名 */
  label: string
  /** 仅失败后的步骤提交可确认服务端已处于目标值。 */
  acceptNoChange?: boolean
  /** 每条权威写入独立反馈，不依赖共享 mutation observer 的最后一次回调。 */
  onItemSuccess?: (result: WriteResult) => void
}

interface Ctx { prev: Map<string, Item>; readSequence: number }

const patchCache = (qc: QueryClient, next: (list: Item[]) => Item[]): void => {
  qc.setQueryData<Item[]>(ITEMS_KEY, old => (old ? next(old) : old))
}

/**
 * 并发安全的乐观更新。
 *
 * ## 为什么不能照抄 TanStack Query 官方示例
 *
 * 官方那段是：
 *
 * ```
 * onMutate: 存整份快照 prev
 * onError:  setQueryData(prev)      ← 整份还原
 * ```
 *
 * **两笔并发 mutation 会互相误伤。** A 先发（快照 S0），B 后发（快照 S0+A），
 * 若 B 成功而 A 失败，A 的 `onError` 把缓存还原成 S0，
 * **B 的成功结果被一起抹掉**。用户看到的是「我明明改成功了，它自己变回去了」。
 *
 * 原型里手写的那套（`setItems(before)`）是同一个毛病，`01-架构` §3.4 已点名。
 *
 * ## 这里的做法
 *
 * - `onMutate`：只记**受影响的那几条**的旧值；
 * - `onError`：只把那几条改回去，**不碰缓存里的其他条目**；
 * - `onSuccess`：拿 main 返回的**权威 Item** 覆盖，而不是相信乐观预测；
 * - `onSettled`：只补尚未被广播读取覆盖的版本；失败仍全量对账。
 */
export function useItemMutation(client: AppClient, onError: (msg: string) => void) {
  const qc = useQueryClient()

  return useMutation<WriteResult[], unknown, MutationInput, Ctx>({
    mutationFn: async (input) => {
      /* 批量操作现在是逐条发。方法表里还没有批量 RPC——
       * 加一个是阶段 2 的事，那时要连带想清楚「批量里一条失败怎么办」。
       * 现在批量规模只有几条，逐条发是可接受的。 */
      const out: WriteResult[] = []
      for (const id of input.ids) {
        try {
          const result = await client.mutate<WriteResult>(input.method, {
            id, ...(input.params?.(id) ?? {}),
          })
          out.push(result)
          input.onItemSuccess?.(result)
        } catch (e) {
          if (!(input.acceptNoChange && e instanceof ClientError && e.code === 'NO_CHANGE' &&
            !e.message.startsWith('正在同步'))) throw e
          // RPC 确认无需改动，保留当前乐观值；onSettled 仍会重拉对账。
        }
      }
      return out
    },

    onMutate: async (input) => {
      // 取消在途重拉，否则它可能带着旧数据回来盖掉乐观值
      await qc.cancelQueries({ queryKey: ITEMS_KEY })
      const list = qc.getQueryData<Item[]>(ITEMS_KEY) ?? []
      const prev = new Map<string, Item>()
      const ids = new Set(input.ids)
      for (const it of list) if (ids.has(it.id)) prev.set(it.id, it)

      patchCache(qc, l => applyOptimistic(l, input.ids, input.optimistic))
      return { prev, readSequence: syncFor(client, qc).sequence }
    },

    onSuccess: (results, _input, ctx) => {
      // 用 main 返回的权威 Item 对账 —— 乐观预测可能算得不一样（比如版本戳）
      const state = syncFor(client, qc)
      // 写响应可能晚于更高版本的全量读，不能用旧响应覆盖已经对账的状态。
      const fresh = results.filter(r => !(state.confirmed && state.confirmed.sequence > ctx.readSequence
        && covers(state, state.confirmed, r.revision)))
      patchCache(qc, l => reconcile(l, fresh.map(r => r.item)))
    },

    onError: (err, _input, ctx) => {
      // **只回滚受影响的那几条**，缓存里其他条目原样不动
      if (ctx?.prev.size) patchCache(qc, l => rollback(l, ctx.prev))
      /* 非 ClientError（壳层异常、网络层 TypeError 等）的 message 是原文，不上界面；
       * rpcErrorText 只认码表，其余落成通用句。原文走控制台留排查线索。 */
      if (!(err instanceof ClientError)) console.warn('批量操作未分类错误：', err)
      onError(rpcErrorText(err))
    },

    // 对账独立于写入反馈；慢读不能延长 mutation pending 或挡住失败重试。
    onSettled: (results, error, input) => {
      void settleItemWrites(client, qc, !error && results?.length === input.ids.length ? results : undefined)
    },
  })
}

/* ── 给组件用的窄接口 ────────────────────────────────────────── */

/**
 * 让浏览器把一段文本当文件存下来。远程导出用。
 *
 * **CSV 的 BOM 已经在 content 里了**（`export-file.ts` 加的），
 * 所以这里必须原样放进 Blob，不能再指定编码——
 * 再编一次的话 Excel 打开又是乱码，而那正是这个功能存在的理由。
 */
function downloadInBrowser(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  // 立刻回收，不然这份内容会一直占着内存直到刷新
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface Actions {
  toggleDone(ids: string[]): void
  setStatus(ids: string[], to: CanonicalStatus): void
  /** 安排日：设成哪天，`null` = 不安排 */
  setPlanDate(ids: string[], date: string | null): Promise<boolean>
  /** 归属：工程 / 日常（本地字段，问题只能是工程） */
  setDomain(ids: string[], domain: 'work' | 'daily'): void
  /** 写新截止日与本地延期记录。 */
  delay(id: string, args: DelayInput): Promise<boolean>
  create(input: { type: Item['type']; text: string; dueAt?: string; myDayDate?: string },
         domain?: 'work' | 'daily'): void
  batch(ids: string[], op: BatchOp, arg?: { status?: CanonicalStatus; priority?: Priority }): Promise<number | null>
  saveFilter(input: { id?: string; name: string; filter: Filter }): void
  deleteFilter(id: string): void
  /* true=落库成功；false=失败（回滚与报错已在内部完成）。
   * 详情草稿要拿这个结果决定「失败草稿是否继续留着等重试」。 */
  patch(id: string, p: ItemPatch, label: string, options?: { acceptNoChange?: boolean }): Promise<boolean>
  remove(ids: string[]): void
  /** 导出。三种格式都走同一条：main 弹保存对话框、写文件。
   *  返回导出附带信息（CSV 超长清单），供设置页逐条点名；取消/失败为 null 或空清单。 */
  exportFile(format: 'csv' | 'markdown' | 'json'): Promise<{ saved?: boolean; warnings?: CsvWarning[] } | null>
  /** 照片导出只接受事项 id 和索引，main/remote 各自走受控下载面。 */
  exportPhotos(itemId: string, indices: number[]): void
  /** 把选中的几条存成模板 */
  saveTemplate(name: string, rows: TemplateRow[]): void
  /** 一键按模板建多条 */
  applyTemplate(id: string, domain?: 'work' | 'daily' | 'all'): void
  deleteTemplate(id: string): void
  pendingIds: Set<string>
}

/**
 * 把 domain 的纯计算接到乐观预测上。
 *
 * 注意这里的乐观值**只用于显示**：`nowMs` 在 renderer 算的和 main 铸的不是同一个，
 * 落库以 main 返回的为准（`01-架构` §3.1 的硬约束）。
 * 所以这里刻意用一个粗糙的本地时间，不去假装它权威。
 */
export function useActions(
  client: AppClient,
  toast: (msg: string, opts?: { undo?: () => void; tone?: ToastTone }) => void,
): Actions {
  /* 写失败一律报错语气（mutation 的 onError 只给一句话） */
  const m = useItemMutation(client, msg => toast(msg, { tone: 'error' }))
  const qc = useQueryClient()

  /** 不做乐观更新的写：直接发，回来再全量刷。用于会改变条数的操作。 */
  const mutateRaw = useCallback(async (
    method: string, params: Record<string, unknown>, label: string, more: string[] = [],
  ) => {
    let results: { revision?: number }[] | undefined
    try {
      results = [await client.mutate<{ revision?: number }>(method, params)]
      for (const id of more) results.push(await client.mutate(method, { ...params, id }))
    } catch (e) {
      results = undefined
      toast(rpcErrorText(e, `${label}失败`), { tone: 'error' })
    } finally {
      void settleItemWrites(client, qc, results)
    }
  }, [client, qc, toast])

  const pendingIds = useMemo(
    () => new Set(m.isPending ? (m.variables?.ids ?? []) : []),
    [m.isPending, m.variables])

  const toggleDone = useCallback((ids: string[]) => {
    m.mutate({
      method: 'items.toggleDone', ids, label: '闭环',
      optimistic: it => it.status === 'DONE'
        ? { ...it, status: 'OPEN', closedAtMs: undefined, closedBy: undefined }
        : { ...it, status: 'DONE' },
      onItemSuccess: ({ item, undoToken }) => {
        // 每笔成功各绑定自己的令牌；原状态由服务端审计恢复，不信任查询缓存。
        if (item.status === 'DONE' && undoToken) {
          toast(`已${doneWord(item.type)}`, {
            undo: async () => {
              let result: UndoDoneResult | undefined
              try {
                result = await client.mutate<UndoDoneResult>('items.undoDone', {
                  id: item.id, token: undoToken, restorePrevious: true,
                })
                if (result.outcome === 'conflict') toast('状态已变化，未撤销', { tone: 'error' })
                const state = syncFor(client, qc)
                const restored = result.item
                if (restored && !covers(state, state.confirmed, result.revision)) patchCache(qc, list => reconcile(list, [restored]))
              } catch {
                toast('没能撤销', { tone: 'error' })
              } finally {
                void settleItemWrites(client, qc, result?.outcome === 'restored' ? [result] : undefined)
              }
            },
          })
        }
      },
    })
  }, [m, toast, qc, client])

  const setStatus = useCallback((ids: string[], to: CanonicalStatus) => {
    m.mutate({
      method: 'items.setStatus', ids, label: '改状态',
      params: () => ({ status: to }),
      optimistic: it => ({ ...it, status: to }),
    })
  }, [m])

  const setPlanDate = useCallback((ids: string[], date: string | null) => {
    return m.mutateAsync({
      method: 'items.setPlanDate', ids, label: '改哪天做',
      params: () => ({ date }),
      optimistic: it => planDatePatch(it, date ?? undefined),
    }).then(() => true, () => false)
  }, [m])

  const setDomain = useCallback((ids: string[], domain: 'work' | 'daily') => {
    m.mutate({
      method: 'items.setDomain', ids, label: '改归属',
      params: () => ({ domain }),
      optimistic: it => ({ ...it, domain }),
    })
  }, [m])

  const delay = useCallback((id: string, args: DelayInput) => {
    return m.mutateAsync({
      method: 'items.delay', ids: [id], label: '延期',
      params: () => ({ ...args }),
      optimistic: it => delayPatch(it, args),
    }).then(() => true, () => false)
  }, [m])

  /* 新建与删除会改变列表的**条数**，不只是改某一条。
   * 乐观地往缓存里插一条假的会带来一堆边界（假 id 怎么办、真 id 回来后怎么换），
   * 而收益只有一次往返的延迟。**先不做乐观，等 main 回来再刷**——
   * 本机 IPC 的往返是亚毫秒级，看不出来。
   *
   * 归属不进 create 参数：归属是 local-only 的，`items.create` 是 remote-allowed——
   * 给它加参等于让远程也能定归属，所以非工程的在建完之后再补一笔 setDomain（P1 批次 4）。 */
  const create = useCallback((input: { type: Item['type']; text: string; dueAt?: string; myDayDate?: string },
                              domain: 'work' | 'daily' = 'work') => {
    void (async () => {
      let results: { revision?: number }[] | undefined
      try {
        const r = await client.mutate<WriteResult>('items.create', input)
        results = [r]
        if (domain !== 'work') results.push(await client.mutate('items.setDomain', { id: r.item.id, domain }))
      } catch (e) {
        results = undefined
        toast(rpcErrorText(e, '新建失败'), { tone: 'error' })
      } finally {
        void settleItemWrites(client, qc, results)
      }
    })()
  }, [client, qc, toast])

  const remove = useCallback((ids: string[]) => {
    void mutateRaw('items.delete', { id: ids[0] }, '删除', ids.slice(1))
  }, [mutateRaw])

  /** 改字段。**乐观**——它只动一条的内容，边界干净。
   *  返回成败给详情草稿用：失败时草稿要留着等重试，不是跟着回滚一起消失。 */
  const patch = useCallback((id: string, p: ItemPatch, label: string, options?: { acceptNoChange?: boolean }): Promise<boolean> => {
    /* mutateAsync 才能把成败带回调用方；错误提示仍在 mutation 的 onError 里弹，
     * 这里不重复 toast。 */
    return m.mutateAsync({
      method: 'items.patch', ids: [id], label,
      acceptNoChange: options?.acceptNoChange === true && Object.keys(p).length === 1 && Array.isArray(p.steps),
      params: () => p as Record<string, unknown>,
      optimistic: it => {
        const next = { ...it, ...p } as Item
        for (const key of ['dueAt', 'remindAt', 'repeat'] as const) {
          if (Object.hasOwn(p, key) && p[key] === null) next[key] = undefined
        }
        return next
      },
    }).then(() => true, () => false)
  }, [m])

  /**
   * 批量。一次 RPC，**每条各自原子**，失败的点名报出来。
   *
   * 不逐条发的两个原因：revision 会涨 N 次、广播 N 次；
   * 而且一条失败之后剩下的就不发了（try/catch 包着整个循环）。
   */
  const batch = useCallback(async (ids: string[], op: BatchOp,
                             arg?: { status?: CanonicalStatus; priority?: Priority }) => {
    let results: { revision?: number }[] | undefined
    try {
      const r = await client.mutate<{ done: string[]; failed: { id: string; code: string }[]; revision: number }>(
        'items.batch', { ids, op, ...arg })
      // **失败要说清楚是几条**，只说「批量失败」等于让人自己去猜
      // 码一律翻成中文（T13）：用户界面不出现 NOT_CLOSABLE 这类内部码
      const real = r.failed.filter(f => f.code !== 'NO_CHANGE')
      if (!r.failed.length) results = [r]
      if (real.length) toast(`${r.done.length} 条已处理，${real.length} 条未处理：${batchFailureText(real[0]!.code)}`, { tone: 'error' })
      return r.done.length
    } catch (e) {
      toast(rpcErrorText(e, '批量操作失败'), { tone: 'error' })
      return null
    } finally {
      void settleItemWrites(client, qc, results)
    }
  }, [client, qc, toast])

  const saveFilter = useCallback((input: { id?: string; name: string; filter: Filter }) => {
    void (async () => {
      try { await client.mutate('filters.save', input) }
      catch (e) { toast(rpcErrorText(e, '保存清单失败'), { tone: 'error' }) }
      finally { void qc.invalidateQueries({ queryKey: FILTERS_KEY }) }
    })()
  }, [client, qc, toast])

  const deleteFilter = useCallback((id: string) => {
    void (async () => {
      try { await client.mutate('filters.delete', { id }) }
      catch (e) { toast(rpcErrorText(e, '删除清单失败'), { tone: 'error' }) }
      finally { void qc.invalidateQueries({ queryKey: FILTERS_KEY }) }
    })()
  }, [client, qc, toast])

  /* 导出。**两条路，按有没有本机壳分**：
   *
   * - 桌面窗口 → `export.save`：main 弹保存对话框、写磁盘。
   * - 远程浏览器 → `export.build` ＋ 浏览器自己下载。
   *   「写到指定路径」是 `local-only`（§10.5.6 定的），远程调它必然 FORBIDDEN——
   *   **原来两边都调 save，于是远程点导出只会得到一句「没有权限」**。
   *
   * 都走 `request` 不走 `mutate`：这两个方法标的都是 `kind: 'read'`
   * （不动事项库；标 write 会白白触发一次全窗口重拉，理由写在 rpc.ts）。 */
  const exportFile = useCallback((format: 'csv' | 'markdown' | 'json') => {
    return (async (): Promise<{ saved?: boolean; warnings?: CsvWarning[] } | null> => {
      try {
        if (isRemotePage()) {
          const e = await client.request<{ filename: string; content: string; csvWarnings?: CsvWarning[] }>(
            'export.build', { format })
          downloadInBrowser(e.filename, e.content)
          toast(`已下载：${e.filename}`)
          /* CSV 超长定位跟保存一样要带给界面（1.4.3 C 批）——远程页也看得到提示。 */
          return { saved: true, warnings: e.csvWarnings }
        }
        const r = await client.request<{ saved: boolean; path?: string; csvWarnings?: CsvWarning[] }>('export.save', { format })
        // 取消不是失败，别报错吓人
        toast(r.saved ? `已导出：${r.path ?? ''}` : '已取消导出')
        /* 取消保存时警告不回界面——文件没写出去，超长提示无从谈起（N01）。 */
        return { saved: r.saved, warnings: r.saved ? r.csvWarnings : undefined }
      } catch (e) {
        toast(rpcErrorText(e, '导出失败'), { tone: 'error' })
        return null
      }
    })()
  }, [client, toast])

  const exportPhotos = useCallback((itemId: string, indices: number[]) => {
    void (async () => {
      try {
        if (isRemotePage()) {
          const results = await downloadRemotePhotos(itemId, indices)
          const ok = results.filter(x => x.ok).length
          const failed = results.length - ok
          if (failed) toast(`已下载 ${ok} 张，${failed} 张失败`, { tone: 'error' })
          else toast(`已下载 ${ok} 张照片`)
          return
        }
        const result = await client.request<{
          saved: boolean
          results: { index: number; ok: boolean; message?: string }[]
        }>('photos.export', { itemId, indices })
        for (const failure of result.results.filter(x => !x.ok)) console.warn('照片导出原始诊断：', failure)
        const ok = result.results.filter(x => x.ok).length
        const failed = result.results.length - ok
        const text = result.saved
          ? (failed ? `已导出 ${ok} 张，${failed} 张失败` : `已导出 ${ok} 张照片`)
          : (failed ? '照片导出没有完成，请重试。' : '已取消导出')
        /* 有失败的才是报错语气；全成功、取消导出都是中性 */
        if (failed) toast(text, { tone: 'error' })
        else toast(text)
      } catch (e) {
        toast(rpcErrorText(e, '照片导出失败'), { tone: 'error' })
      }
    })()
  }, [client, toast])

  const saveTemplate = useCallback((name: string, rows: TemplateRow[]) => {
    void (async () => {
      try {
        await client.mutate('templates.save', { name, rows })
        toast(`已存为模板「${name}」（${rows.length} 条）`)
      } catch (e) {
        toast(rpcErrorText(e, '存模板失败'), { tone: 'error' })
      } finally { void qc.invalidateQueries({ queryKey: TEMPLATES_KEY }) }
    })()
  }, [client, qc, toast])

  const applyTemplate = useCallback((id: string, domain: 'work' | 'daily' | 'all' = 'work') => {
    void (async () => {
      let results: { revision?: number }[] | undefined
      try {
        const r = await client.mutate<{ created: string[]; failed: string[]; revision?: number }>(
          'templates.apply', { id, domain })
        if (!r.failed.length) results = [r]
        /* **失败的要说出来。** 服务端是「建成几条算几条」，
         * 只报成功数的话用户不会知道有一条没建上。 */
        if (r.failed.length === 0) toast(`已建 ${r.created.length} 条`)
        else toast(`已建 ${r.created.length} 条，${r.failed.length} 条失败：操作没有完成，请重试。`, { tone: 'error' })
      } catch (e) {
        toast(rpcErrorText(e, '应用模板失败'), { tone: 'error' })
      } finally { void settleItemWrites(client, qc, results) }
    })()
  }, [client, qc, toast])

  const deleteTemplate = useCallback((id: string) => {
    void (async () => {
      try { await client.mutate('templates.delete', { id }) }
      catch (e) { toast(rpcErrorText(e, '删除模板失败'), { tone: 'error' }) }
      finally { void qc.invalidateQueries({ queryKey: TEMPLATES_KEY }) }
    })()
  }, [client, qc, toast])

  return { toggleDone, setStatus, setPlanDate, setDomain, delay, create, patch, remove,
           batch, saveFilter, deleteFilter, exportFile, exportPhotos,
           saveTemplate, applyTemplate, deleteTemplate, pendingIds }
}
