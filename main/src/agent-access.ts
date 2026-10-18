import type { Db } from '../../core/src/db.ts'
import type { Clock, ItemService } from '../../core/src/service/items.ts'
import { businessDateTimeParts } from '../../core/src/domain/date.ts'
import { AgentReader } from '../../core/src/agent/reader.ts'
import { AgentServer } from '../../core/src/agent/server.ts'
import type { AgentAccessLog, AgentAccessStatus } from '../../core/src/agent/types.ts'

const KEY = 'agent_access_enabled'

/** main 拥有启停、仅本机偏好和广播；测试使用临时目录与真回环 HTTP，无需 Electron。 */
export class AgentAccess {
  readonly #db: Db
  readonly #clock: Clock
  readonly #server: AgentServer
  readonly #onStatus: () => void
  readonly #logs: AgentAccessLog[] = []
  #enabled: boolean
  #revision = 0
  #error: string | null = null
  #queue: Promise<unknown> = Promise.resolve()
  #callDay = ''
  #todayCalls = 0
  #shutdown = false

  constructor(opts: { db: Db; items: ItemService; clock: Clock; stateDir: string; onStatus(): void }) {
    this.#db = opts.db; this.#clock = opts.clock; this.#onStatus = opts.onStatus
    this.#enabled = this.#db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', KEY)?.v === 'true'
    const reader = new AgentReader(opts.items, opts.clock, () => this.#revision)
    this.#server = new AgentServer({ stateDir: opts.stateDir, dispatch: (m, p) => reader.dispatch(m, p),
      revision: () => this.#revision, nowMs: () => opts.clock.nowMs(), onLog: log => this.#log(log) })
  }

  status(): AgentAccessStatus {
    this.#rollDay()
    return { enabled: this.#enabled, running: this.#server.port > 0, port: this.#server.port || null,
      lastError: this.#error, lastAccess: this.#logs.at(-1) ?? null, todayCalls: this.#todayCalls,
      logs: this.#logs.map(log => ({ ...log, actor: { ...log.actor } })) }
  }

  sync(): Promise<AgentAccessStatus> { return this.#enqueue(() => this.#sync()) }

  configure(patch: { enabled: boolean }): Promise<AgentAccessStatus> {
    return this.#enqueue(async () => {
      if (this.#shutdown) throw new Error('服务正在退出')
      this.#db.run('INSERT INTO meta(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', KEY, String(patch.enabled))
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
