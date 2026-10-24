import type { Db } from '../../core/src/db.ts'
import type { Clock, ItemService } from '../../core/src/service/items.ts'
import { businessDateTimeParts } from '../../core/src/domain/date.ts'
import { AgentReader, READ_METHODS } from '../../core/src/agent/reader.ts'
import { AgentWriter } from '../../core/src/agent/writer.ts'
import { AgentNotes, NOTE_AGENT_METHODS, type AgentNoteServices } from '../../core/src/agent/notes.ts'
import { AgentMemory, MEMORY_METHODS } from '../../core/src/agent/memory.ts'
import { AgentPhotos, type Thumbnail } from '../../core/src/agent/photos.ts'
import type { PhotoCacheService } from '../../core/src/photo-cache.ts'
import { UiStateStore } from './ui-state.ts'
import { AgentServer } from '../../core/src/agent/server.ts'
import { RpcError } from '../../core/src/errors.ts'
import type { AgentAccessLog, AgentAccessStatus, AgentConnectionConfig } from '../../core/src/agent/types.ts'

const KEY = 'agent_access_enabled'

/** main 拥有启停、仅本机偏好和广播；测试使用临时目录与真回环 HTTP，无需 Electron。 */
export class AgentAccess {
  readonly #prefs: UiStateStore
  readonly #clock: Clock
  readonly #server: AgentServer
  readonly #onStatus: () => void
  readonly #connectionConfig?: () => AgentConnectionConfig
  readonly #logs: AgentAccessLog[] = []
  readonly #memory: AgentMemory
  readonly #openFolder?: (path: string) => Promise<unknown>
  #enabled: boolean
  #revision = 0
  #error: string | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #callDay = ''
  #todayCalls = 0
  #shutdown = false

  constructor(opts: AgentNoteServices & { db: Db; items: ItemService; clock: Clock; stateDir: string; uiState?: UiStateStore; onStatus(): void; onChange?(): void; connectionConfig?(): AgentConnectionConfig; photoCache?: PhotoCacheService; thumbnail?: Thumbnail; openFolder?(path: string): Promise<unknown> }) {
    this.#clock = opts.clock; this.#onStatus = opts.onStatus
    this.#connectionConfig = opts.connectionConfig
    this.#openFolder = opts.openFolder
    this.#memory = new AgentMemory(opts.stateDir, () => opts.clock.nowMs(), () => { this.changed(); this.#onStatus() })
    this.#prefs = opts.uiState ?? new UiStateStore(opts.stateDir)
    const old = opts.db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', KEY)
    // 本机偏好优先；先可靠落盘再删旧行，迁移失败不得丢失旧设置。
    if (old) {
      if (this.#prefs.state.prefs.agentAccessEnabled === undefined) this.#prefs.saveAgentAccessEnabled(old.v === 'true')
      opts.db.run('DELETE FROM meta WHERE k = ?', KEY)
    }
    this.#enabled = this.#prefs.state.prefs.agentAccessEnabled === true
    const photos = new AgentPhotos(opts.items, opts.photoCache, opts.thumbnail)
    const reader = new AgentReader(opts.items, opts.clock, () => this.#revision, ref => photos.status(ref))
    const writer = new AgentWriter(opts.db, opts.items, opts.clock, () => { if (opts.onChange) opts.onChange(); else this.changed() })
    const notes = new AgentNotes({ ...opts, onChange: () => { if (opts.onChange) opts.onChange(); else this.changed() } })
    this.#server = new AgentServer({ stateDir: opts.stateDir, dispatch: async (m, p, a) => {
      if (typeof m === 'string' && (NOTE_AGENT_METHODS as readonly string[]).includes(m)) return notes.dispatch(m, p, a)
      if (typeof m === 'string' && (MEMORY_METHODS as readonly string[]).includes(m)) return this.#memory.dispatch(m, p, a)
      if (m === 'overview') {
        const overview = reader.dispatch(m, p) as object
        // 开工第一步不能被记忆文件夹拖垮（1.6 打包前复核 I3）：事项照常返回，记忆降级成一条提示。
        const memory = await this.#memory.dispatch('memory.index', {}).then(
          value => value as import('../../core/src/agent/memory-types.ts').MemoryIndex,
          (e: unknown) => ({ lines: [], errors: [{ file: '记忆', reason: `${e instanceof RpcError ? e.message : '记忆读取失败'}；事项功能不受影响` }] }))
        return { ...overview, memory: { ...memory, errorCount: memory.errors.length } }
      }
      return m === 'photos.get' ? photos.get(p) : typeof m === 'string' && (READ_METHODS as readonly string[]).includes(m) ? reader.dispatch(m, p) : writer.dispatch(m, p, a)
    },
      revision: () => this.#revision, nowMs: () => opts.clock.nowMs(), onLog: log => this.#log(log) })
  }

  status(): AgentAccessStatus {
    this.#rollDay()
    return { enabled: this.#enabled, running: this.#server.port > 0, port: this.#server.port || null,
      lastError: this.#error, lastAccess: this.#logs.at(-1) ?? null, todayCalls: this.#todayCalls,
      logs: this.#logs.map(log => ({ ...log, actor: { ...log.actor } })) }
  }

  connectionConfig(): AgentConnectionConfig {
    if (!this.#connectionConfig) throw new Error('接入配置未就绪')
    return this.#connectionConfig()
  }

  memoryRecent() { return this.#memory.recent() }
  memoryUndo(opId: string) { return this.#memory.dispatch('memory.undo', { opId }, { client: '本机设置' }) }
  memoryDeactivate(id: string) { return this.#memory.dispatch('memory.deactivate', { id }, { client: '本机设置' }) }
  async memoryOpenFolder() {
    if (!this.#openFolder) throw new Error('文件管理器未就绪')
    return this.#openFolder(await this.#memory.folder())
  }

  sync(): Promise<AgentAccessStatus> { return this.#enqueue(() => this.#sync()) }

  configure(patch: { enabled: boolean }): Promise<AgentAccessStatus> {
    return this.#enqueue(async () => {
      if (this.#shutdown) throw new Error('服务正在退出')
      this.#prefs.saveAgentAccessEnabled(patch.enabled)
      this.#enabled = patch.enabled
      return await this.#sync()
    })
  }

  changed(): void { this.#revision++; this.#server.broadcast() }

  stop(): Promise<void> {
    this.#shutdown = true
    return this.#enqueue(async () => { await this.#server.stop(); this.#onStatus() })
  }

  #enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(run)
    // 队列失败不能吞掉调用方的错误，也不能阻塞下一次关闭动作。
    this.#queue = result.then(() => undefined, () => undefined)
    return result
  }

  async #sync(): Promise<AgentAccessStatus> {
    try {
      if (this.#enabled && !this.#shutdown) await this.#server.start()
      else await this.#server.stop()
      this.#error = null
    } catch {
      this.#error = 'AI 工具接入未能启动或关闭，请重试。'
    }
    this.#onStatus()
    return this.status()
  }

  #rollDay(): void {
    const day = this.#clock.today()
    if (day !== this.#callDay) { this.#callDay = day; this.#todayCalls = 0 }
  }

  #log(log: AgentAccessLog): void {
    this.#rollDay()
    if (businessDateTimeParts(log.atMs).date === this.#callDay) this.#todayCalls++
    this.#logs.push(log)
    if (this.#logs.length > 100) this.#logs.shift()
    this.#onStatus()
  }
}
