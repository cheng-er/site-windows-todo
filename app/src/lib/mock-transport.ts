/* Transport 适配器：内存假数据（**仅开发模式**）
 *
 * `docs/architecture/01-架构-进程分工与传输壳.md` §5.4：DevPanel 的「数据场景」开关在接真 API 之后必须保住——
 * 极端数据（空 / 500 条 / 超长标题 / 20 张照片）的目验以后还要用。
 * 但**禁止为了 500 条场景往真库灌测试数据**。
 *
 * 所以做成第二个 Transport 实现：同一个 `AppClient` 接口，另一套后端。
 * DevPanel 切场景 = 换 transport，组件一行不动——
 * 这正是 §2.1 那个「renderer 只依赖一个接口」的设计顺手换来的第三个用途
 * （前两个是本机 IPC 和阶段 4 的远程 HTTP）。
 *
 * **领域计算复用真的那一份**（`@core/domain/item.ts`）：
 * 假的只有存储和传输，闭环/撤销/重复推进的规则不能有第二套，
 * 否则「原型上是对的、真库上是错的」这种问题会重新出现。
 */

import type { Transport } from '@core/client.ts'
import { ClientError } from '@core/client.ts'
import type { CanonicalStatus, Item, SearchParams } from '@core/types.ts'
import { closable } from '@core/types.ts'
import {
  setStatus, toggleDone, toggleMyDay, setPlanDate, setDomain, patchItem, delay as delayItem,
  DomainError, type DelayArgs, type ItemChange, type ItemPatch,
} from '@core/domain/item.ts'
import { localUpdatedAt } from '@core/service/mapper.ts'
import { searchItemList } from '@core/service/search.ts'
import { seed, type Scenario } from '../mock/data'
import type { Project } from '@core/project-types.ts'
import { createMockNoteContext, handleNoteMock } from '../notes/mock'

export type NetMode = 'instant' | 'slow' | 'fail'

export const NET_LABEL: Record<NetMode, string> = {
  instant: '即时',
  slow: '慢 300ms',
  fail: '必失败',
}

export interface MockOptions {
  scenario: Scenario
  net: NetMode
  /** DevPanel 可以改「今天」，用来验日切与逾期边界 */
  today: () => string
}

/** 假 API 的存在意义：**逼界面面对「慢」和「失败」**。
 *  静态原型只演快乐路径，而 bug 有一半藏在
 *  「慢的时候界面什么样、失败了怎么回滚、中栏和右栏谁先变」这三件事里。 */
const delay = (net: NetMode): Promise<void> =>
  net === 'instant' ? Promise.resolve() : new Promise(r => setTimeout(r, 300))

export function createMockTransport(opts: MockOptions): Transport {
  let items: Item[] = seed(opts.scenario)
  let revision = 0
  const listeners = new Set<(rev: number) => void>()
  let nowMs = Date.now()
  let projectSeq = 0
  let projects: Project[] = ['东城项目', '办公区改造'].map((name, i) => ({
    id: `project-preview-${i + 1}`, name, sortOrder: i, createdAtMs: nowMs, updatedAtMs: nowMs,
    archivedAtMs: null, itemCount: 0, noteCount: 0,
  }))
  const bindings: Record<string, string> = Object.fromEntries(items.slice(0, 5).map((it, i) => [it.id, projects[i % 2]!.id]))
  const completions = new Map<string, { itemVersion: string; before: CanonicalStatus }>()

  const find = (id: string): Item => {
    const it = items.find(x => x.id === id)
    if (!it) throw new ClientError('NOT_FOUND', '事项不存在')
    return it
  }

  const findProject = (id: string): Project => {
    const p = projects.find(p => p.id === id)
    if (!p) throw new ClientError('NOT_FOUND', '工程不存在')
    return p
  }
  const projectName = (name: string, except = '', active = true): string => {
    const value = name.trim()
    if (!value || [...value].length > 60) throw new ClientError('BAD_FIELD', '工程名称须为 1–60 个字符')
    if (active && projects.some(p => p.id !== except && p.archivedAtMs === null && p.name.toLowerCase() === value.toLowerCase()))
      throw new ClientError('BAD_FIELD', '已有同名的未归档工程')
    return value
  }

  const doneToken = (it: Item) => ({ localEditId: it.timeline.length,
    itemVersion: JSON.stringify(it) })

  /** 把 domain 算出的 patch 落到内存数组上。真实现落的是 SQLite，规则是同一份——
   *  timeline 一条也照推（延期记录就靠它出现在 items.delays 里）。 */
  let mockSeq = 0
  const apply = (id: string, compute: (it: Item, env: { nowMs: number; today: string }) => ItemChange) => {
    const before = find(id)
    // 时钟往前走一点，好让版本戳像真的一样单调
    nowMs += 1
    const env = { nowMs, today: opts.today() }
    let change
    try {
      change = compute(before, env)
    } catch (e) {
      if (e instanceof DomainError) throw new ClientError(e.code as never, e.message)
      throw e
    }
    const after = { ...before, ...change.patch } as Item
    after.localUpdatedAtMs = Math.max(env.nowMs, localUpdatedAt(after))
    after.timeline = [...before.timeline,
      { id: `tl-mock-${++mockSeq}`, atMs: env.nowMs, action: change.timeline.action, content: change.timeline.content }]
    if (change.patch.status === 'DONE' && before.status !== 'DONE') {
      completions.set(id, { itemVersion: doneToken(after).itemVersion, before: before.status })
    }
    items = items.map(x => (x.id === id ? after : x))
    return { item: after, revision: ++revision }
  }

  return {
    async send(method, params) {
      await delay(opts.net)
      if (opts.net === 'fail') throw new ClientError('INTERNAL', '写入被拒绝（DevPanel 设了必失败）')

      // 1.7 笔记与拆出关联的模拟在 app/src/notes/mock/ 里，各线各改各的文件。
      // 笔记只有 notes-mock 的一份：index 把它的读写面接进上下文，拆出模拟改同一篇正文与 revision。
      const noteMock = handleNoteMock(method, params, createMockNoteContext({
        items: () => items,
        addItem: (item, projectId) => {
          items.push(item)
          if (projectId) bindings[item.id] = projectId
        },
        removeItem: id => {
          items = items.filter(item => item.id !== id)
          delete bindings[id]
        },
        projects: () => projects,
        bump: () => { notify({ revision: ++revision }) },
      }))
      if (noteMock.handled) return noteMock.result

      const p = (params ?? {}) as Record<string, string>
      switch (method) {
        case 'projects.list':
          return projects.filter(x => (params as { includeArchived?: boolean })?.includeArchived || x.archivedAtMs === null)
            .map(x => ({ ...x, itemCount: Object.values(bindings).filter(id => id === x.id).length }))
        case 'projects.bindings': return { ...bindings }
        case 'projects.create': {
          const name = projectName(p['name']!)
          const project: Project = { id: `project-mock-${++projectSeq}`, name, sortOrder: projects.length,
            createdAtMs: ++nowMs, updatedAtMs: nowMs, archivedAtMs: null, itemCount: 0, noteCount: 0 }
          projects = [...projects, project]
          return notify({ ...project, revision: ++revision })
        }
        case 'projects.rename':
        case 'projects.archive':
        case 'projects.unarchive': {
          const old = findProject(p['id']!)
          let change: Partial<Project>
          if (method === 'projects.rename') {
            const name = projectName(p['name']!, old.id, old.archivedAtMs === null)
            if (name === old.name) throw new ClientError('NO_CHANGE', '工程名称没有变化')
            change = { name }
          } else if (method === 'projects.archive') {
            if (old.archivedAtMs !== null) throw new ClientError('NO_CHANGE', '工程已归档')
            change = { archivedAtMs: ++nowMs }
          } else {
            if (old.archivedAtMs === null) throw new ClientError('NO_CHANGE', '工程未归档')
            projectName(old.name, old.id)
            change = { archivedAtMs: null }
          }
          const project = { ...old, ...change, updatedAtMs: ++nowMs }
          projects = projects.map(x => x.id === old.id ? project : x)
          return notify({ ...project, revision: ++revision })
        }
        case 'projects.remove': {
          const project = findProject(p['id']!)
          const count = Object.values(bindings).filter(id => id === project.id).length
          if (count) throw new ClientError('BAD_FIELD', `工程还有 ${count} 条事项 / 0 条笔记`)
          projects = projects.filter(x => x.id !== project.id)
          return notify({ id: project.id, revision: ++revision })
        }
        case 'items.setProject': {
          const item = find(p['itemId']!), projectId = p['projectId'] ?? null
          if ((bindings[item.id] ?? null) === projectId) throw new ClientError('NO_CHANGE', '工程没有变化')
          if (projectId !== null && findProject(projectId).archivedAtMs !== null) throw new ClientError('BAD_FIELD', '归档工程不能新绑定')
          if (projectId === null) delete bindings[item.id]
          else bindings[item.id] = projectId
          return notify({ item, revision: ++revision })
        }
        case 'items.list': {
          let out = items
          if (p['type']) out = out.filter(it => it.type === p['type'])
          if (p['status']) out = out.filter(it => it.status === p['status'])
          if (p['search']) {
            const q = p['search'].toLowerCase()
            out = out.filter(it =>
              it.text.toLowerCase().includes(q) || (it.note ?? '').toLowerCase().includes(q))
          }
          return out.map(it => it.status === 'DONE' ? { ...it, doneToken: doneToken(it) } : it)
        }
        case 'items.get': {
          const it = find(p['id']!)
          return it.status === 'DONE' ? { ...it, doneToken: doneToken(it) } : it
        }
        /* 找回页扩展搜索（批次 5）。语义不重写——直接调 core 那份
         * `searchItemList`，假数据和真 SQL 预筛走的是同一个判定。 */
        case 'items.search': {
          const sp = params as Partial<SearchParams>
          return searchItemList(items, {
            q: sp.q ?? '', domain: sp.domain ?? 'all',
            types: sp.types, since: sp.since, includeDone: sp.includeDone,
          }, opts.today())
        }
        case 'items.counts': {
          return {
            SITE_ISSUE: items.filter(it => it.type === 'SITE_ISSUE' && it.status !== 'DONE').length,
            WORK_TASK: items.filter(it => it.type === 'WORK_TASK' && it.status !== 'DONE').length,
            WORK_NOTE: items.filter(it => it.type === 'WORK_NOTE').length,
            all: items.length,
          }
        }
        case 'items.toggleDone': {
          const result = apply(p['id']!, toggleDone)
          return notify(result.item.status === 'DONE' ? { ...result, undoToken: doneToken(result.item) } : result)
        }
        case 'items.undoDone': {
          const input = params as { id: string; token: { localEditId: number; itemVersion: string }; restorePrevious?: boolean }
          const it = find(input.id), token = doneToken(it)
          if (it.status !== 'DONE' || token.localEditId !== input.token.localEditId || token.itemVersion !== input.token.itemVersion)
            return { outcome: 'conflict', item: it, revision }
          const completion = completions.get(input.id)
          if (input.restorePrevious && (!completion || completion.itemVersion !== token.itemVersion))
            return { outcome: 'conflict', item: it, revision }
          const backTo = input.restorePrevious ? completion!.before : 'OPEN'
          return notify({ ...apply(input.id, (item, env) => setStatus(item, backTo, env)), outcome: 'restored' })
        }
        case 'items.setStatus':
          return notify(apply(p['id']!, (it, env) => setStatus(it, p['status'] as never, env)))
        case 'items.toggleMyDay':
          return notify(apply(p['id']!, toggleMyDay))
        case 'items.setPlanDate':
          return notify(apply(p['id']!, (it, env) => setPlanDate(it, p['date'] ?? null, env)))
        case 'items.setDomain':
          return notify(apply(p['id']!, (it, env) => setDomain(it, p['domain'] as 'work' | 'daily', env)))
        /* 延期（阶段 B）：和真服务同一条 domain 路径——校验、记录、提醒平移都吃到 */
        case 'items.delay':
          return notify(apply(p['id']!, (it, env) => delayItem(it, {
            trigger: p['trigger'], toDue: p['toDue'] ?? null,
            planDate: p['planDate'], reason: p['reason'] ?? null, note: p['note'] ?? '',
          } as DelayArgs, env)))
        case 'items.delays':
          return items.flatMap(it => it.timeline
            .filter(t => t.action === 'delay')
            .map(t => ({ itemId: it.id, atMs: t.atMs, content: t.content })))
        /* 阶段 2 新增的几个。假后端只做到「不炸、语义对」，
         * 不复刻墓碑与发件箱——那些是真库的事，DevPanel 场景验的是界面。 */
        case 'items.create': {
          const id = `mock-${++mockSeq}`
          nowMs += 1
          const it = {
            id, type: p['type'], status: 'OPEN', text: String(p['text']).trim(),
            businessDate: opts.today(), createdBy: 'pc',
            createdAtMs: nowMs, updatedAtMs: nowMs, statusUpdatedAtMs: nowMs,
            dueAt: p['dueAt'], myDayDate: p['myDayDate'],
            photos: [], tags: [], priority: 'normal', manualUrgent: false, domain: 'work',
            category: p['type'] === 'SITE_ISSUE' ? '安全' : undefined,
            steps: closable(p['type'] as Item['type']) ? [] : undefined,
            timeline: [],
          } as unknown as Item
          items = [it, ...items]
          return notify({ item: it, revision: ++revision })
        }
        case 'items.patch': {
          const { id, ...rest } = params as Record<string, unknown> & { id: string }
          return notify(apply(id, (it, env) => patchItem(it, rest as ItemPatch, env)))
        }
        case 'items.delete': {
          find(p['id']!)
          delete bindings[p['id']!]
          items = items.filter(x => x.id !== p['id'])
          return notify({ id: p['id'], revision: ++revision })
        }
        case 'items.batch': {
          const { ids, op, status, priority } = params as
            { ids: string[]; op: string; status?: string; priority?: string }
          const done: string[] = []
          const failed: { id: string; code: string }[] = []
          for (const id of ids) {
            try {
              if (op === 'delete') { find(id); items = items.filter(x => x.id !== id); delete bindings[id] }
              else if (op === 'status') apply(id, (it, env) => setStatus(it, status as never, env))
              else if (op === 'priority') {
                apply(id, (it, env) => patchItem(it, { priority: (priority ?? 'normal') as Item['priority'] }, env))
              } else if (op === 'myDay') {
                /* 加到今天＝setPlanDate(今天)：提醒平移、NO_CHANGE 语义跟真服务同一份 */
                apply(id, (it, env) => setPlanDate(it, opts.today(), env))
              }
              done.push(id)
            } catch (e) {
              failed.push({ id, code: e instanceof ClientError ? e.code : 'INTERNAL' })
            }
          }
          return notify({ done, failed, revision: ++revision })
        }
        default:
          throw new ClientError('UNKNOWN_METHOD', '未知方法')
      }
    },

    onChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
  }

  function notify<T extends { revision: number }>(r: T): T {
    for (const cb of listeners) cb(r.revision)
    return r
  }
}
