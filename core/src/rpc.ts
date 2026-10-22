/* 方法注册表 —— IPC 壳与 HTTP 壳的**共同**入口
 *
 * `docs/architecture/01-架构-进程分工与传输壳.md` §3.1：两个壳不各自调零散 service 函数，
 * 而是共同进入这一个带运行时校验的 registry。
 * 壳只负责搬运字节，不做任何判断。
 *
 * 这里管四件事，缺一不可：
 *   1. 拒绝未知 method（**白名单**，不是黑名单）
 *   2. 运行时校验 params（TS 类型在运行时已经没了）
 *   3. 权限元数据 local-only / remote-allowed（阶段 4 开远程时不用回头改每个方法）
 *   4. 异常转成**稳定错误码**——stack、数据库路径、SQL 文本一律不出 main
 */

import type { ItemService, AiOrigin } from './service/items.ts'
import type { FilterService } from './service/filters.ts'
import { DomainError } from './domain/item.ts'
import {
  ValidationError, object, str, oneOf, optional, nullable, arrayOf, bool, int,
} from './validate.ts'
import { RpcError, type RpcErrorCode } from './errors.ts'
import type { SyncAcknowledge } from './sync/v2-storage.ts'
import { buildExport, type ExportFormat } from './service/export-file.ts'
import { todayKey } from './domain/date.ts'
import { patchFields, dateKey, reminderValue, aiEnvelope } from './item-params.ts'
import type { TemplateService } from './service/templates.ts'
import { PROJECT_METHODS } from './rpc-projects.ts'
import { NOTE_METHODS } from './rpc-notes.ts'
import { CANONICAL_STATUSES, CANONICAL_TYPES, ISSUE_CATEGORIES, shortcutProblem } from './types.ts'
import type { AutostartView, BatchOp, CanonicalStatus, CaptureDraftInput, Priority, SearchParams, WidgetPrefsPatch } from './types.ts'

/* 错误码定义在 errors.ts —— 那是个零依赖模块，
 * renderer 要按码分支但不该顺着这里的 import 链把数据库层拖进去。详见那个文件。 */
export { RpcError, type RpcErrorCode } from './errors.ts'

/** 调用来源。阶段 4 的远程走 'remote'。 */
export type Caller = 'local' | 'remote'
export type Permission = 'local-only' | 'remote-allowed'

export interface Services {
  agentAccess?: { status(): unknown; configure(patch: { enabled: boolean }): Promise<unknown>; connectionConfig?(): unknown;
    memoryRecent?(): Promise<unknown>; memoryUndo?(opId: string): Promise<unknown>; memoryDeactivate?(id: string): Promise<unknown>; memoryOpenFolder?(): Promise<unknown> } | null
  autostart?: {
    get(): Promise<AutostartView>
    set(input: { on: boolean }): Promise<AutostartView>
  } | null
  items: ItemService
  filters: FilterService
  templates: TemplateService
  /**
   * 同步的门面。**由 main 注入**——它依赖 Electron 的 safeStorage 与调度器，
   * core 碰不到那些。没接同步时传 null，相关方法会报 INTERNAL。
   */
  sync: SyncFacade | null
  /**
   * 存盘的门面。**由 main 注入**——弹保存对话框、写文件都是 Electron 的事。
   * `export.build` 不需要它（那条只产字符串），只有 `export.save` 要。
   */
  saveFile: SaveFileFacade | null
  /**
   * 远程访问的门面。**由 main 注入**——它要起 HTTPS 服务、读网卡。
   * 没接就传 null，相关方法报 INTERNAL。
   */
  remote: RemoteFacade | null
  /** 本地备份能力；不加入 remote-allowed 方法面。 */
  backup?: BackupFacade | null
  /** 数据完整性入口（检查数据、导出完整数据包）；碰本机文件，一律 local-only。 */
  data?: DataFacade | null
  /** 本机照片导出；只接 itemId + indices，不让 renderer 传路径。 */
  photos?: PhotoFacade | null
  /**
   * 提醒卡片门面。**由 main 注入**——卡片窗口、队列、通知都是 Electron 的事。
   * 设置与「没回应」标记的读写它内部走 db；动作语义（关卡、再响）在服务里。
   */
  reminders?: ReminderFacade | null
  /**
   * 桌面组件门面（P4）。**由 main 注入**——组件窗口、全局快捷键、
   * 几何记忆都是 Electron/屏幕的事；偏好存 meta，只在本机。
   */
  widget?: WidgetFacade | null
  /**
   * 广播用的合成版本（1.7）：事项、工程、笔记任一写入都会让它增长。
   * main 注入；未注入时退回事项 revision。工程 / 笔记的服务字段由 rpc-projects.ts、
   * rpc-notes.ts 用模块扩充（declare module）加到本接口上。
   */
  changeRevision?: () => number
}

/** 桌面组件与设置的门面。**全是 local-only**：窗口、快捷键、几何都只属这台电脑。 */
export interface WidgetFacade {
  hover?(input: { inside: boolean }): unknown
  /** 组件页与设置页看到的：快捷键现状 + 本机偏好 + 主题。 */
  settings(): unknown
  /** 合并写组件偏好（视图/归属/置顶/开合）。 */
  configure(patch: WidgetPrefsPatch): unknown
  /** 录好一个新组合键：立刻试注册，成功才替换旧的。 */
  record(input: { accelerator: string }): unknown
}

/** 提醒卡片与设置的门面。**全是 local-only**：账本在本机，不该被远程碰到。 */
export interface ReminderFacade {
  /** 卡片窗启动时主动拉当前该渲染的卡（服务重启后窗口重载的情况）。 */
  state(): unknown
  /** 卡片动作：done / ack / snooze / open / ackAll / openAll / close。 */
  act(input: { cardId: string; action: string; itemId?: string; option?: number; id?: string; planDate?: string | null; remindAt?: string | null }): unknown
  /** 提醒设置视图（含「稍后」选项的可编辑预设）。 */
  settings(): unknown
  /** 合并写设置。 */
  configure(patch: Record<string, unknown>): unknown
  /** 现在还挂着「没回应」标记的事项 id。 */
  unanswered(): unknown
  /** 清标记：打开这条 / 托盘「看没回应的提醒」两条路共用。 */
  clearUnanswered(input: { ids?: string[] }): unknown
}

/** main 侧实现。core 只认这个形状。 */
export interface RemoteFacade {
  status(): unknown
  configure(patch: Record<string, unknown>): Promise<unknown>
}

/** main 侧实现：弹对话框 → 写文件 → 回一个结果给界面。 */
export interface SaveFileFacade {
  save(input: { filename: string; ext: string; content: string }):
    Promise<{ saved: boolean; path?: string }>
}

/** main 侧实现，core 只认这个形状。 */
export interface SyncFacade {
  status(): unknown
  settings(): unknown
  configure(patch: Record<string, unknown>): unknown
  runNow(dryRun: boolean): Promise<unknown>
  /** R0-b 的人工逃生通道。**只由设置页那个按钮调**，没有任何自动调用点。 */
  abandonPendingDelivery(): unknown
  /** 把本机的拒收 / 冲突标成已处理，并推一次同步状态。不删证据，也不发给手机。 */
  acknowledge(input: SyncAcknowledge): unknown
}

interface ExportParams {
  format: ExportFormat
  type?: string
  status?: string
  search?: string
  today?: string
}

/** 今天的 `YYYY-MM-DD`，只用来起导出文件名。**同样按业务日（本机时区，1.4.5 起）**——
 *  导出文件名上的日期与库里的 `business_date` 不该差一天。 */
const todayLocal = (): string => todayKey(Date.now())

/** `{ kind, identity }` 或 `{ all: true }`。多一个键、少一个键、类型不对，都拒。 */
function parseAcknowledge(raw: unknown): SyncAcknowledge {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('', '要求对象')
  }
  const rec = raw as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.length === 1 && keys[0] === 'all') {
    if (rec.all !== true) throw new ValidationError('all', '只能是 true')
    return { all: true }
  }
  if (keys.length === 2 && Object.hasOwn(rec, 'kind') && Object.hasOwn(rec, 'identity')) {
    return {
      kind: oneOf(['rejection', 'conflict'] as const)(rec.kind, 'kind'),
      identity: str({ min: 1, max: 4000 })(rec.identity, 'identity'),
    }
  }
  throw new ValidationError('', '只能是 { kind, identity } 或 { all: true }')
}

export interface MethodDef {
  permission: Permission
  kind: 'read' | 'write'
  /** 本机偏好写入不广播业务版本。 */
  broadcast?: false
  /** 未标记的方法一律不给 AI。与远程权限独立，不扩大 remote-allowed。 */
  ai?: 'read' | 'write'
  /** 在 parse 之前检查原始键，连夹带 undefined 的越权字段也拒绝。 */
  aiParams?: (raw: Record<string, unknown>) => boolean
  parse: (raw: unknown) => unknown
  run: (svc: Services, params: never, ai?: AiOrigin) => unknown
}

const idParam = object({ id: str({ min: 1, max: 128 }) })

export interface BackupFacade {
  status(): unknown
  runManual(): Promise<unknown>
  openDirectory(): Promise<unknown> | unknown
  /** 重新核实现存全部自动备份（1.4.3 C 批）。重活走异步；并发进来返回同一次核实。 */
  recheck(): Promise<unknown>
  /** 最近一份检查通过的自动备份；摘要异步流式算，不在事件循环上堵大文件。 */
  latestChecked(): Promise<unknown>
}

/** 数据完整性门面（1.4.3 C 批）。**由 main 注入**——检查与打包都碰本机文件。 */
export interface DataFacade {
  /** 对当前活动库做只读检查（core 的 checkDataFile），不改任何数据。 */
  check(): unknown
  /** main 弹 .zip 保存对话框选路径，core 打包；用户取消返回 { saved:false }。
   *  已存在的目标文件不覆盖，返回中文原因让界面提示改名。 */
  exportPackage(): Promise<unknown>
}

export interface PhotoFacade {
  exportPhotos(input: { itemId: string; indices: number[] }): Promise<unknown> | unknown
}

const CLEARABLE_PATCH_FIELDS = new Set(['dueAt', 'remindAt', 'repeat'])

/**
 * 白名单。**加方法就在这里加一行**，三处 channel 名不用同时改。
 *
 * 权限现在就标，不等阶段 4：
 * 到那时再补，就要回头审每一个方法，而这种回头审最容易漏。
 */
export const METHODS: Record<string, MethodDef> = {
  'items.list': {
    permission: 'remote-allowed',
    kind: 'read',
    ai: 'read',
    parse: object({
      type: optional(oneOf(CANONICAL_TYPES)),
      status: optional(oneOf(CANONICAL_STATUSES)),
      search: optional(str({ max: 200 })),
    }),
    run: (svc, p: { type?: string; status?: string; search?: string }) => svc.items.list(p, true),
  },

  'items.get': {
    permission: 'remote-allowed',
    kind: 'read',
    ai: 'read',
    parse: idParam,
    run: (svc, p: { id: string }) => {
      const item = svc.items.get(p.id)
      return item.status === 'DONE' ? { ...item, doneToken: svc.items.doneToken(item.id) } : item
    },
  },

  'items.counts': {
    permission: 'remote-allowed',
    kind: 'read',
    ai: 'read',
    parse: object({}),
    run: (svc) => svc.items.counts(),
  },

  'items.toggleDone': {
    permission: 'remote-allowed',
    kind: 'write',
    parse: idParam,
    run: (svc, p: { id: string }) => svc.items.toggleDone(p.id),
  },

  'items.undoDone': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      id: str({ min: 1, max: 128 }),
      token: object({ localEditId: int({ min: 0, max: Number.MAX_SAFE_INTEGER }), itemVersion: str({ min: 1 }) }),
      restorePrevious: optional(bool()),
    }),
    run: (svc, p: { id: string; token: { localEditId: number; itemVersion: string }; restorePrevious?: boolean }) =>
      svc.items.undoDone(p.id, p.token, p.restorePrevious),
  },

  'items.setStatus': {
    permission: 'remote-allowed',
    kind: 'write',
    parse: object({
      id: str({ min: 1, max: 128 }),
      status: oneOf(CANONICAL_STATUSES),
    }),
    run: (svc, p: { id: string; status: 'OPEN' | 'FOLLOW_UP' | 'DONE' }) => svc.items.setStatus(p.id, p.status),
  },

  'items.toggleMyDay': {
    permission: 'remote-allowed',
    kind: 'write',
    parse: idParam,
    run: (svc, p: { id: string }) => svc.items.toggleMyDay(p.id),
  },

  'items.create': {
    permission: 'remote-allowed',
    kind: 'write',
    parse: object({
      type: oneOf(CANONICAL_TYPES),
      text: str({ min: 1, max: 5000 }),
      category: optional(oneOf(ISSUE_CATEGORIES)),
      dueAt: optional(dateKey),
      myDayDate: optional(dateKey),
    }),
    run: (svc, p: Parameters<ItemService['create']>[0]) => svc.items.create(p),
  },

  'items.patch': {
    permission: 'remote-allowed',
    kind: 'write',
    ai: 'write',
    aiParams: raw => (raw.priority === 'high' || raw.priority === 'normal')
      && Object.keys(raw).every(k => k === 'id' || k === 'priority'),
    parse: patchFields,
    run: (svc, p: { id: string } & Record<string, never>, ai) => {
      const { id, ...rest } = p
      const domainPatch: Record<string, unknown> = {}
      for (const key of Object.keys(rest)) {
        if (!Object.hasOwn(rest, key)) continue
        const value = (rest as Record<string, unknown>)[key]
        // RPC null means an explicit clear; domain presence logic uses own-key + undefined.
        domainPatch[key] = CLEARABLE_PATCH_FIELDS.has(key) && value === null ? undefined : value
      }
      return svc.items.patch(id, domainPatch as Parameters<ItemService['patch']>[1], ai)
    },
  },

  'items.delete': {
    permission: 'remote-allowed',
    kind: 'write',
    parse: idParam,
    run: (svc, p: { id: string }) => svc.items.remove(p.id),
  },

  'items.batch': {
    permission: 'remote-allowed',
    kind: 'write',
    ai: 'write',
    aiParams: raw => (raw.op === 'myDay' || raw.op === 'priority')
      && Object.keys(raw).every(k => k === 'ids' || k === 'op' || (raw.op === 'priority' && k === 'priority')),
    parse: object({
      ids: arrayOf(str({ min: 1, max: 128 }), { max: 500 }),
      op: oneOf(['status', 'priority', 'myDay', 'delete'] as const),
      status: optional(oneOf(CANONICAL_STATUSES)),
      priority: optional(oneOf(['high', 'normal'] as const)),
    }),
    run: (svc, p: { ids: string[]; op: BatchOp; status?: CanonicalStatus; priority?: Priority }, ai) =>
      svc.items.batch(p.ids, p.op, { status: p.status, priority: p.priority }, ai),
  },

  /* 安排日 / 归属的 RPC 仍是 local-only（P1 批次 4）：不放进 remote-allowed 的 patch。
   * 同步 v2 会带上它们：各有独立版本和出箱事件，手机可以读、也可以回写。 */
  'items.setPlanDate': {
    permission: 'local-only',
    kind: 'write',
    ai: 'write',
    aiParams: raw => raw.date !== null,
    parse: object({ id: str({ min: 1, max: 128 }), date: nullable(dateKey) }),
    run: (svc, p: { id: string; date: string | null }, ai) => svc.items.setPlanDate(p.id, p.date, ai),
  },

  'items.setDomain': {
    permission: 'local-only',
    kind: 'write',
    parse: object({ id: str({ min: 1, max: 128 }), domain: oneOf(['work', 'daily'] as const) }),
    run: (svc, p: { id: string; domain: 'work' | 'daily' }) => svc.items.setDomain(p.id, p.domain),
  },

  /* 延期（阶段 B）。延期记录是本地审计，手机只看到新截止日。
   * 方法仍是 local-only；截止日同步走 due 出箱和 due 版本。
   * 新调用只接受 trigger='due'。解析器仍收下旧的 plan / planDate，领域层直接拒绝，不再改安排日。
   * `toDue` 允许 null：清空截止日也算延期。 */
  'items.delay': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      id: str({ min: 1, max: 128 }),
      trigger: oneOf(['plan', 'due'] as const),
      toDue: nullable(dateKey),
      planDate: optional(nullable(dateKey)),
      reason: nullable(str({ max: 40 })),
      note: str({ max: 2000 }),
    }),
    run: (svc, p: { id: string } & Parameters<ItemService['delay']>[1]) => svc.items.delay(p.id, p),
  },

  /* 随手记保存（P1 批次 7）：勾选的草稿一个事务里建好。
   * 方法仍是 local-only。归属和安排日会在同一笔写入里走出箱和独立版本；
   * 字段白名单和 `items.create` / `items.patch` 同口径，版本戳一样不收。 */
  'items.createDrafts': {
    permission: 'local-only',
    kind: 'write',
    ai: 'write',
    parse: object({
      /** 这一批草稿的 ID（小窗识别时生成）。同一批第二次来什么都不写（r2 F1） */
      batchId: optional(str({ min: 1, max: 64 })),
      drafts: arrayOf(object({
        type: oneOf(CANONICAL_TYPES),
        text: str({ min: 1, max: 5000 }),
        category: optional(oneOf(ISSUE_CATEGORIES)),
        domain: oneOf(['work', 'daily'] as const),
        planDate: optional(nullable(dateKey)),
        dueAt: optional(nullable(dateKey)),
        remindAt: optional(nullable(reminderValue)),
        businessDate: optional(dateKey),
      }), { max: 50 }),
    }),
    run: (svc, p: { drafts: CaptureDraftInput[]; batchId?: string }, ai) => svc.items.createDrafts(p.drafts, p.batchId, ai),
  },

  'items.delays': {
    permission: 'local-only',
    kind: 'read',
    ai: 'read',
    parse: object({}),
    run: (svc) => svc.items.delays(),
  },

  /* 搜索页搜索（P1 批次 5）。时间线是本地审计数据，所以 local-only——
   * 远程列表搜索照旧走 `items.list({search})`，那条一个参数都没动。 */
  'items.search': {
    permission: 'local-only',
    kind: 'read',
    ai: 'read',
    parse: object({
      q: str({ max: 200 }),
      domain: oneOf(['work', 'daily', 'all'] as const),
      types: optional(arrayOf(oneOf(CANONICAL_TYPES), { max: 3 })),
      since: optional(oneOf(['all', '7d', '30d'] as const)),
      includeDone: optional(bool()),
    }),
    run: (svc, p: SearchParams) => svc.items.search(p),
  },

  'backup.status': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.backup) throw new RpcError('INTERNAL', '备份未接入')
      return svc.backup.status()
    },
  },

  'backup.run': {
    permission: 'local-only',
    kind: 'write',
    parse: object({}),
    run: (svc) => {
      if (!svc.backup) throw new RpcError('INTERNAL', '备份未接入')
      return svc.backup.runManual()
    },
  },

  'backup.openDirectory': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.backup) throw new RpcError('INTERNAL', '备份未接入')
      return svc.backup.openDirectory()
    },
  },

  /* ── 数据完整性（1.4.3 C 批）─────────────────────────────────
   * 四条全是 local-only：检查要读真库、核实要读备份目录、
   * 完整数据包要写磁盘——远程页面连「有没有备份」都不该看见。 */
  'data.check': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.data) throw new RpcError('INTERNAL', '数据检查未接入')
      return svc.data.check()
    },
  },

  'export.dataPackage': {
    permission: 'local-only',
    /* kind 口径同 export.save：不写事项库，标 write 只会白触发全窗口重拉。 */
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.data) throw new RpcError('INTERNAL', '数据包导出未接入')
      return svc.data.exportPackage()
    },
  },

  'backup.recheck': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.backup) throw new RpcError('INTERNAL', '备份未接入')
      return svc.backup.recheck()
    },
  },

  'backup.latestChecked': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.backup) throw new RpcError('INTERNAL', '备份未接入')
      return svc.backup.latestChecked()
    },
  },

  'photos.export': {
    permission: 'local-only',
    kind: 'read',
    parse: object({
      itemId: str({ min: 1, max: 128 }),
      indices: arrayOf(int({ min: 0, max: 1000 }), { max: 50 }),
    }),
    run: (svc, p: { itemId: string; indices: number[] }) => {
      if (!svc.photos) throw new RpcError('INTERNAL', '照片导出未接入')
      return svc.photos.exportPhotos(p)
    },
  },

  /* ── 同步 ──────────────────────────────────────────────────
   * 权限那一列在这里第一次真正用上（1b 加元数据时就是为了这一刻）。
   *
   * `sync.status` 远程可读——知道同步好没好是正当需求。
   * **`sync.settings` / `sync.configure` 是 local-only**：
   * 那里面是云盘凭据。远程访问将来要开给「另一台电脑的浏览器」，
   * 让它能读写云盘密码等于把整个云盘账号交出去。
   * `sync.runNow` 也是 local-only —— 它会真的写云盘，
   * 那是单写者红线覆盖的动作，不该由远程发起。 */
  /* ── 远程访问（阶段 4）──────────────────────────────────────
   * **两条都是 local-only**，理由和 sync 三件套一样、甚至更硬：
   * 它们能改口令、能开关这台机器的网络监听面。
   * 让远程能调 `remote.configure`，等于让拿到一个会话的人
   * 把端口永久打开、或者把口令换成他自己的。 */
  'agentAccess.status': {
    permission: 'local-only', kind: 'read', parse: object({}),
    run: svc => {
      if (!svc.agentAccess) throw new RpcError('INTERNAL', 'AI 工具接入未就绪')
      return svc.agentAccess.status()
    },
  },
  'agentAccess.connectionConfig': {
    permission: 'local-only', kind: 'read', parse: object({}),
    run: svc => {
      if (!svc.agentAccess?.connectionConfig) throw new RpcError('INTERNAL', 'AI 工具接入配置未就绪')
      return svc.agentAccess.connectionConfig()
    },
  },
  'agentAccess.configure': {
    // 只改本机偏好，不广播业务 revision；状态由 main 独立推送。
    permission: 'local-only', kind: 'write', broadcast: false, parse: object({ enabled: bool() }),
    run: (svc, p: { enabled: boolean }) => {
      if (!svc.agentAccess) throw new RpcError('INTERNAL', 'AI 工具接入未就绪')
      return svc.agentAccess.configure(p)
    },
  },
  'agentAccess.memoryRecent': {
    permission: 'local-only', kind: 'read', parse: object({}),
    run: svc => {
      if (!svc.agentAccess?.memoryRecent) throw new RpcError('INTERNAL', '记忆未就绪')
      return svc.agentAccess.memoryRecent()
    },
  },
  'agentAccess.memoryUndo': {
    permission: 'local-only', kind: 'write', broadcast: false, parse: object({ opId: str({ min: 1, max: 128 }) }),
    run: (svc, p: { opId: string }) => {
      if (!svc.agentAccess?.memoryUndo) throw new RpcError('INTERNAL', '记忆未就绪')
      return svc.agentAccess.memoryUndo(p.opId)
    },
  },
  'agentAccess.memoryDeactivate': {
    permission: 'local-only', kind: 'write', broadcast: false, parse: object({ id: str({ min: 1, max: 128 }) }),
    run: (svc, p: { id: string }) => {
      if (!svc.agentAccess?.memoryDeactivate) throw new RpcError('INTERNAL', '记忆未就绪')
      return svc.agentAccess.memoryDeactivate(p.id)
    },
  },
  'agentAccess.memoryOpenFolder': {
    permission: 'local-only', kind: 'read', parse: object({}),
    run: svc => {
      if (!svc.agentAccess?.memoryOpenFolder) throw new RpcError('INTERNAL', '记忆未就绪')
      return svc.agentAccess.memoryOpenFolder()
    },
  },
  'remote.status': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.remote) throw new RpcError('INTERNAL', '远程未接入')
      return svc.remote.status()
    },
  },

  'remote.configure': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      enabled: optional(bool()),
      port: optional(int({ min: 1024, max: 65535 })),
      /** 空串 = 清掉口令（并强制关闭远程）；不传 = 不改 */
      password: optional(str({ max: 500 })),
    }),
    run: (svc, p: Record<string, unknown>) => {
      if (!svc.remote) throw new RpcError('INTERNAL', '远程未接入')
      return svc.remote.configure(p)
    },
  },

  /* ── 导出（阶段 5）──────────────────────────────────────────
   * 拆成两条是 §10.5.6 定的：
   *   `build` 只产字符串，**远程可用**（浏览器拿到自己下载）；
   *   `save` 要弹对话框写磁盘，**一律 local-only**——
   *   「写到指定路径」那一类方法不该由远程发起。 */
  'export.build': {
    permission: 'remote-allowed',
    kind: 'read',
    parse: object({
      format: oneOf(['csv', 'markdown', 'json']),
      type: optional(oneOf(CANONICAL_TYPES)),
      status: optional(oneOf(CANONICAL_STATUSES)),
      search: optional(str({ max: 200 })),
      today: optional(str({ max: 10 })),
    }),
    run: (svc, p: ExportParams) => {
      const { format, today, ...filter } = p
      return buildExport(svc.items.list(filter), format, today || todayLocal())
    },
  },

  'export.save': {
    permission: 'local-only',
    /* **`read` 不是笔误。** 这里的 `kind` 管的是「改不改事项库」，
     * 不是「有没有副作用」：标 `write` 会触发一次变更广播，
     * 于是每个窗口白白全量重拉一遍列表，而导出一条数据都没动。
     * 重复执行也安全——无非再弹一次保存对话框。 */
    kind: 'read',
    parse: object({
      format: oneOf(['csv', 'markdown', 'json']),
      type: optional(oneOf(CANONICAL_TYPES)),
      status: optional(oneOf(CANONICAL_STATUSES)),
      search: optional(str({ max: 200 })),
      today: optional(str({ max: 10 })),
    }),
    run: async (svc, p: ExportParams) => {
      if (!svc.saveFile) throw new RpcError('INTERNAL', '存盘未接入')
      const { format, today, ...filter } = p
      const built = buildExport(svc.items.list(filter), format, today || todayLocal())
      const saved = await svc.saveFile.save(built)
      /* csvWarnings 长在构建结果上、不是存盘结果——合并回去，
       * 界面才知道哪些单元格超了 Excel 上限（C 批）。
       * 取消保存（saved=false）时不带警告——文件根本没写出去，超长提示无从谈起（N01）。 */
      return { ...saved, ...(saved.saved && built.csvWarnings?.length ? { csvWarnings: built.csvWarnings } : {}) }
    },
  },

  'sync.status': {
    permission: 'remote-allowed',
    kind: 'read',
    parse: object({}),
    run: (svc) => svc.sync?.status() ?? { lastOutcome: 'NEVER', lastSummary: '同步未接入' },
  },

  'sync.settings': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.sync) throw new RpcError('INTERNAL', '同步未接入')
      return svc.sync.settings()
    },
  },

  'sync.configure': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      enabled: optional(bool()),
      baseUrl: optional(str({ max: 500 })),
      dir: optional(str({ max: 300 })),
      user: optional(str({ max: 200 })),
      /** 空串 = 清掉已存的密码；不传 = 不改 */
      password: optional(str({ max: 500 })),
      intervalMinutes: optional(int({ min: 0, max: 1440 })),
      /** 写闸。关掉它是切换日的显式动作，理由见 `main/src/sync-settings.ts`。 */
      dryRunOnly: optional(bool()),
      forceLegacy11: optional(bool()),
    }),
    run: (svc, p: Record<string, unknown>) => {
      if (!svc.sync) throw new RpcError('INTERNAL', '同步未接入')
      return svc.sync.configure(p)
    },
  },

  /**
   * 把「这条没采用 / 两端同时改过」标成已处理。
   *
   * **local-only**，和 `sync.configure` 一样：远程不该替坐在这台电脑前的人把提示清掉。
   * 只改本机 `handled`，不删行，也不进发给手机的协议。
   *
   * `kind` 是 `read`：它不动事项库。标 `write` 会把同一个 revision 再广播一次，
   * 订阅方会当成漏号。设置页和托盘靠同步状态推送刷新。
   */
  'sync.acknowledge': {
    permission: 'local-only',
    kind: 'read',
    parse: parseAcknowledge,
    run: (svc, p: SyncAcknowledge) => {
      if (!svc.sync) throw new RpcError('INTERNAL', '同步未接入')
      return svc.sync.acknowledge(p)
    },
  },

  'sync.runNow': {
    permission: 'local-only',
    kind: 'write',
    parse: object({ dryRun: optional(bool()) }),
    run: (svc, p: { dryRun?: boolean }) => {
      if (!svc.sync) throw new RpcError('INTERNAL', '同步未接入')
      return svc.sync.runNow(p.dryRun ?? false)
    },
  },

  /**
   * 放弃当前待确认下行批次，让它下一轮用新 `delivery_id` 重发。
   *
   * **`local-only`，而且只由设置页那个按钮触发。** 不给远程页，
   * 是因为它的后果（手机可能重复收到一批事件）需要按的人正看着这台机器。
   *
   * 事件**一条都不丢**：只清 pending 标记，`rowIds` 保持 `delivered = 0`。
   */
  'sync.abandonPendingDelivery': {
    permission: 'local-only',
    kind: 'write',
    parse: object({}),
    run: (svc) => {
      if (!svc.sync) throw new RpcError('INTERNAL', '同步未接入')
      return svc.sync.abandonPendingDelivery()
    },
  },

  /* ── 提醒卡片（P1 批次 6）────────────────────────────────────────
   * **全部 local-only**：账本在 meta 里、动作要动窗口，
   * 远程页连「稍后」的语义都没有，一条都不开放。
   *
   * `reminders.act` 标 write：它会写账本（稍后/没回应），
   * 「完成」更是真的动事项——写后广播让别的窗口跟着刷。 */
  'reminders.state': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => svc.reminders?.state() ?? { kind: 'none' },
  },

  'reminders.act': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      cardId: str({ min: 1, max: 64 }),
      action: oneOf(['done', 'ack', 'snooze', 'open', 'ackAll', 'openAll', 'close'] as const),
      itemId: optional(str({ min: 1, max: 128 })),
      option: optional(int({ min: 0, max: 8 })),
    }),
    run: (svc, p: { cardId: string; action: string; itemId?: string; option?: number }) => {
      if (!svc.reminders) throw new RpcError('INTERNAL', '提醒未接入')
      return svc.reminders.act(p)
    },
  },

  'reminders.settings': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.reminders) throw new RpcError('INTERNAL', '提醒未接入')
      return svc.reminders.settings()
    },
  },

  'reminders.configure': {
    permission: 'local-only',
    kind: 'write',
    parse: object({
      renotifyEveryMin: optional(int({ min: 1, max: 1440 })),
      renotifyMax: optional(int({ min: 1, max: 10 })),
      snooze: optional(arrayOf(object({
        kind: oneOf(['minutes', 'todayAt', 'tomorrowAt'] as const),
        minutes: optional(int({ min: 1, max: 43200 })),
        hour: optional(int({ min: 0, max: 23 })),
        minute: optional(int({ min: 0, max: 59 })),
      }), { max: 8 })),
      morningOn: optional(bool()),
      morningAt: optional(str({ min: 5, max: 5, pattern: /^([01]\d|2[0-3]):[0-5]\d$/ })),
      osNotify: optional(bool()),
    }),
    run: (svc, p: Record<string, unknown>) => {
      if (!svc.reminders) throw new RpcError('INTERNAL', '提醒未接入')
      return svc.reminders.configure(p)
    },
  },

  'reminders.unanswered': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => svc.reminders?.unanswered() ?? [],
  },

  'reminders.clearUnanswered': {
    permission: 'local-only',
    kind: 'write',
    parse: object({ ids: optional(arrayOf(str({ min: 1, max: 128 }), { max: 500 })) }),
    run: (svc, p: { ids?: string[] }) => {
      if (!svc.reminders) throw new RpcError('INTERNAL', '提醒未接入')
      return svc.reminders.clearUnanswered(p)
    },
  },

  /* ── 桌面组件（P4）─────────────────────────────────────────────
   * **全部 local-only**：窗口、快捷键、几何都只属这台电脑。
   * 组件页自己走 widget:call 白名单调进来；设置页走主窗的 app:rpc——
   * 两边进的是同一个 registry，校验只有一处。 */
  'app.autostart.get': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.autostart) throw new RpcError('INTERNAL', '开机自启未接入')
      return svc.autostart.get()
    },
  },
  'app.autostart.set': {
    permission: 'local-only',
    kind: 'write',
    parse: object({ on: bool() }),
    run: (svc, p: { on: boolean }) => {
      if (!svc.autostart) throw new RpcError('INTERNAL', '开机自启未接入')
      return svc.autostart.set(p)
    },
  },
  'widget.hover': {
    permission: 'local-only',
    // 临时窗口状态：不落盘、不广播业务 revision、不生成幂等键。
    kind: 'read',
    parse: object({ inside: bool() }),
    run: (svc, p: { inside: boolean }) => {
      if (!svc.widget?.hover) throw new RpcError('INTERNAL', '桌面组件未接入')
      return svc.widget.hover(p)
    },
  },
  'widget.settings': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: (svc) => {
      if (!svc.widget) throw new RpcError('INTERNAL', '桌面组件未接入')
      return svc.widget.settings()
    },
  },

  'widget.configure': {
    permission: 'local-only',
    /* write：写完广播 change——设置页/组件页互相看得到对方的改动。 */
    kind: 'write',
    parse: object({
      view: optional(oneOf(['quad', 'month'] as const)),
      domain: optional(oneOf(['work', 'daily', 'all'] as const)),
      pinned: optional(bool()),
      open: optional(bool()),
      opacity: optional((raw: unknown, path = '') => {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new ValidationError(path, '要求有限数字')
        return Math.max(0.4, Math.min(1, raw))
      }),
      hoverOpaque: optional(bool()),
    }),
    run: (svc, p: WidgetPrefsPatch) => {
      if (!svc.widget) throw new RpcError('INTERNAL', '桌面组件未接入')
      return svc.widget.configure(p)
    },
  },

  'widget.record': {
    permission: 'local-only',
    kind: 'write',
    /* 快捷键格式规矩只有一处（types.ts 的 shortcutProblem） */
    parse: object({
      accelerator: (raw: unknown, path = '') => {
        const v = str({ min: 1, max: 40 })(raw, path)
        const why = shortcutProblem(v)
        if (why) throw new ValidationError(path, why)
        return v
      },
    }),
    run: (svc, p: { accelerator: string }) => {
      if (!svc.widget) throw new RpcError('INTERNAL', '桌面组件未接入')
      return svc.widget.record(p)
    },
  },

  'ai.undo': {
    permission: 'local-only',
    kind: 'write',
    parse: object({ opId: str({ min: 1, max: 128 }) }),
    run: (svc, p: { opId: string }) => svc.items.undoAi(p.opId),
  },

  'ai.ops': {
    permission: 'local-only',
    kind: 'read',
    parse: object({ limit: optional(int({ min: 0, max: 100 })) }),
    run: (svc, p: { limit?: number }) => svc.items.aiOps(p.limit),
  },
}

/* 1.7 工程与笔记的方法表放在各自文件里（并行实施不改同一处）；键不得与上面重复。 */
for (const extra of [PROJECT_METHODS, NOTE_METHODS]) {
  for (const [name, def] of Object.entries(extra)) {
    if (Object.hasOwn(METHODS, name)) throw new Error(`RPC 方法重复：${name}`)
    METHODS[name] = def
  }
}

/* ── requestId 防重 ────────────────────────────────────────────
 * 单写者解决的是「同时持有写句柄」，**不解决重复请求**（`01-架构` §3.5）。
 * 网络抖动、renderer 重试、用户连点，都会让同一笔写发两次。
 *
 * 有界，不是无限缓存——这是防重，不是结果缓存。 */
const DEDUP_MAX = 256

interface DedupEntry { result: unknown; aiOpId?: string }

export class Rpc {
  readonly #svc: Services
  readonly #seen = new Map<string, DedupEntry>()
  readonly #onChange: ((revision: number) => void) | undefined

  constructor(svc: Services, onChange?: (revision: number) => void) {
    this.#svc = svc
    this.#onChange = onChange
  }

  /**
   * 唯一的分派入口。
   * @param caller 'local' = 本机窗口；'remote' = 阶段 4 的浏览器
   */
  dispatch(method: unknown, rawParams: unknown, caller: Caller = 'local', requestId?: unknown): unknown {
    const hasAiEnvelope = rawParams !== null && typeof rawParams === 'object' && Object.hasOwn(rawParams, '__ai')
    if (caller === 'remote' && hasAiEnvelope) throw new RpcError('FORBIDDEN', '远程不能使用 AI 来源信封')
    if (typeof method !== 'string' || !Object.hasOwn(METHODS, method)) {
      // 不回显收到的 method 内容，避免把注入内容原样反射回去
      throw new RpcError('UNKNOWN_METHOD', '未知方法')
    }
    const def = METHODS[method]!

    if (caller === 'remote' && def.permission === 'local-only') {
      throw new RpcError('FORBIDDEN', '该方法不对远程开放')
    }

    let ai: AiOrigin | undefined
    if (hasAiEnvelope) {
      if (!def.ai) throw new RpcError('FORBIDDEN', '该调用不对 AI 开放')
      if (Array.isArray(rawParams)) throw new RpcError('BAD_PARAMS', 'AI 参数要求对象')
      const { __ai, ...rest } = rawParams as Record<string, unknown>
      try {
        ai = aiEnvelope(__ai)
      } catch (e) {
        throw new RpcError('BAD_PARAMS', e instanceof ValidationError ? e.message : 'AI 来源不合法')
      }
      if (def.aiParams && !def.aiParams(rest)) throw new RpcError('FORBIDDEN', 'AI 参数超出允许范围')
      rawParams = rest
    }

    let params: unknown
    try {
      params = def.parse(rawParams ?? {})
    } catch (e) {
      throw new RpcError('BAD_PARAMS', e instanceof ValidationError ? e.message : '参数不合法')
    }

    // 条件撤销每次重新核验令牌；重复请求必须返回当前冲突，不能重播旧成功。
    // 其他写方法沿用 requestId 防重；读方法重复执行，避免旧缓存。
    const key = def.kind === 'write' && method !== 'ai.undo' && method !== 'items.undoDone'
      && typeof requestId === 'string' && requestId
      ? ai ? JSON.stringify(['ai', ai.opId, ai.provider, ai.model, method, requestId]) : `${method}:${requestId}` : null
    if (key) {
      const hit = this.#seen.get(key)
      if (hit) return hit.result
    }

    let result: unknown
    try {
      result = def.run(this.#svc, params as never, ai)
    } catch (e) {
      throw toRpcError(e)
    }

    /* **异步方法的拒绝也要收成稳定错误码。**
     *
     * dispatch 本身保持同步返回（207 项测试都靠这个直接拿值），
     * 但允许 run 返回 Promise —— 传输壳会 await。
     * 不接这个 catch 的话，异步方法抛出的原始异常会绕过 toRpcError，
     * 把 SQLite 报错、栈、数据库路径原样漏到 renderer。
     *
     * 这个洞是接同步时才暴露的：**在此之前所有方法都是同步的**，
     * 冒烟里报的是「An object could not be cloned」——
     * Electron 结构化克隆一个 Promise 直接炸，那才是第一现场。 */
    if (isThenable(result)) {
      result = result.then(v => v, (e: unknown) => { throw toRpcError(e) })
    }

    // 撤回后不让旧的 AI 重试命中「保存成功」缓存；服务层会拒绝复用已撤回 opId。
    if (method === 'ai.undo' && (result as { undone: number }).undone > 0) {
      for (const [seenKey, entry] of this.#seen) {
        if (entry.aiOpId === (params as { opId: string }).opId) this.#seen.delete(seenKey)
      }
    }

    if (key) {
      this.#seen.set(key, { result, aiOpId: ai?.opId })
      // 超界就丢最老的（Map 保持插入序）
      while (this.#seen.size > DEDUP_MAX) {
        const oldest = this.#seen.keys().next().value
        if (oldest === undefined) break
        this.#seen.delete(oldest)
      }
    }

    /* 广播在 commit **之后**（`01-架构` §3.3）。
     * service 的 #apply 已经 commit 完才返回，所以这里发是安全的。
     * 它只是「缓存已失效」的提示，不是事实源——订阅方拿到就全量重拉。 */
    if (def.kind === 'write' && def.broadcast !== false && (method !== 'ai.undo' || (result as { undone: number }).undone > 0)
      && (method !== 'items.undoDone' || (result as { outcome: string }).outcome === 'restored')) {
      this.#onChange?.(this.#svc.changeRevision?.() ?? this.#svc.items.revision)
    }

    return result
  }
}

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  v !== null && typeof v === 'object' && typeof (v as PromiseLike<unknown>).then === 'function'

/** 领域异常 → 稳定错误码。**未知异常一律 INTERNAL，原文只进日志。** */
function toRpcError(e: unknown): RpcError {
  if (e instanceof RpcError) {
    if (e.code === 'INTERNAL') {
      console.error('rpc: INTERNAL 原始异常：', e)
      return new RpcError('INTERNAL', '内部错误')
    }
    return e
  }
  if (e instanceof DomainError) {
    const known: RpcErrorCode[] = ['NOT_FOUND', 'NOT_CLOSABLE', 'NO_CHANGE', 'BAD_FIELD', 'FORBIDDEN', 'INTERNAL']
    const code = known.includes(e.code as RpcErrorCode) ? (e.code as RpcErrorCode) : 'INTERNAL'
    if (code === 'INTERNAL') {
      console.error('rpc: INTERNAL 原始异常：', e)
      return new RpcError('INTERNAL', '内部错误')
    }
    return new RpcError(code, e.message)
  }
  // 这里刻意不带 e.message：SQLite 的报错会把表名、列名甚至 SQL 原文带出去。
  // 原文不能丢——进日志（r1-I5），界面只见泛化句。
  console.error('rpc: 未分类异常已泛化为 INTERNAL：', e)
  return new RpcError('INTERNAL', '内部错误')
}
