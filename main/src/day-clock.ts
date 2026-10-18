/* 换日时钟（1.4.5）—— 主进程里「今天变了」的唯一来源
 *
 * 1.4.5 起业务日跟随本机时区。主进程有两件事以前没人管：
 *
 * 1. **零点**：托盘「今天 / 已逾期」只在数据或同步状态变化时才刷新，跨零点以后
 *    数字要等下一次写入才对；早上汇总要等下一次 30 秒轮询。
 * 2. **运行中改系统时区**：Node 的时区在启动时就定了，系统改时区它不会察觉，
 *    `delete process.env.TZ` 也不会重新探测（实测）。只能显式赋一个 IANA 名。
 *
 * 这里在三种时刻发出换日事件，托盘、提醒调度、各窗口订阅它：
 *   · 本机零点（定时器挂到「下一个本机午夜」，夏令时日 23 / 25 小时，不写 +86400000）；
 *   · 时区变化（主窗口收到 WM_TIMECHANGE → 重新取系统时区名 → 不同就赋给 process.env.TZ）；
 *   · 系统 resume（睡眠期间可能跨了零点、换了时区）。
 * 另有每分钟一次兜底比对：定时器被睡眠拖晚、或者有人改了系统时钟，下一分钟内也能收敛。
 *
 * 系统时区名从哪来由调用方注入（`detectZone`）。main.ts 用下面的 `detectSystemZone`：
 * 起一个不带 TZ 的子进程读 Intl 时区名——新进程总是现读系统设置，不受本进程已固定的时区影响。
 */

import { execFile } from 'node:child_process'
import { localZoneName, msToNextDay, todayKey } from '@core/domain/date.ts'

export type DayChangeReason = 'midnight' | 'timezone' | 'resume' | 'clock'

export interface DayChange {
  reason: DayChangeReason
  /** 事件发出时的本机业务日 */
  today: string
  previousDay: string
  /** 事件发出时的本机时区名 */
  zone: string
  previousZone: string
}

export interface DayClockDeps {
  now?: () => number
  /** 读当前**系统**时区名（不是本进程的）；读不到返回 null。 */
  detectZone?: () => Promise<string | null>
  /** 让本进程改用新时区。默认 `process.env.TZ = zone`（不能 delete，不能设成 ''）。 */
  applyZone?: (zone: string) => void
  /** 启动时本进程的时区名。默认 core 的 `localZoneName()`；后续跟踪成功赋给 Date 的值。 */
  currentZone?: () => string
  /** 兜底比对周期，默认 60 秒；0 表示不挂（测试手动驱动）。 */
  checkEveryMs?: number
  /** WM_TIMECHANGE 往往连发几条，合并窗口，默认 500ms。 */
  timeChangeDebounceMs?: number
  log?: (msg: string) => void
}

/** 是不是本运行时认得的 IANA 时区名。认不得的不赋给 TZ——赋错会变成 UTC。 */
export function isUsableZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return false
  try {
    return typeof new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone === 'string'
  } catch {
    return false
  }
}

type ExecFileLike = (
  file: string, args: string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; windowsHide: boolean; encoding: 'utf8' },
  cb: (err: Error | null, stdout: string) => void,
) => unknown

/**
 * 读**系统**当前时区名：起一个不带 TZ 的子进程（本程序自身以 ELECTRON_RUN_AS_NODE 运行）读 Intl 时区名。
 *
 * 为什么不在本进程读：Node 的时区启动即固定，系统改了它不知道；`delete process.env.TZ`
 * 不会重新探测；而本进程一旦切过时区，TZ 就是我们自己赋的值。新进程总是现读系统设置，
 * 实测（Electron 43，父进程 TZ=Asia/Shanghai、子进程环境去掉 TZ）读到系统的 America/Los_Angeles，约 250ms。
 * 只在 WM_TIMECHANGE、resume 时调用，不在轮询里。读不到（超时、被拦）返回 null，调用方当作「没变」。
 */
export function detectSystemZone(
  execPath: string = process.execPath, run: ExecFileLike = execFile as unknown as ExecFileLike,
): Promise<string | null> {
  return new Promise(resolve => {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    delete env['TZ']
    delete env['NODE_OPTIONS']
    try {
      run(execPath, ['-e', 'process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone)'],
        { env, timeout: 10_000, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => {
          const zone = typeof stdout === 'string' ? stdout.trim() : ''
          resolve(err || !isUsableZone(zone) ? null : zone)
        })
    } catch {
      resolve(null)
    }
  })
}

export class DayClock {
  readonly #d: DayClockDeps
  readonly #listeners = new Set<(e: DayChange) => void>()
  #day = ''
  #zone = ''
  /** Date 已固定使用的时区；Intl 名可能先跟上系统，不能用它判断 Date 是否已切换。 */
  #dateZone = ''
  #midnightTimer: ReturnType<typeof setTimeout> | null = null
  #checkTimer: ReturnType<typeof setInterval> | null = null
  #timeChangeTimer: ReturnType<typeof setTimeout> | null = null
  /** 时区重读串行执行：前一次没读完，后一次接在它后面。 */
  #zoneChain: Promise<unknown> = Promise.resolve()
  #running = false

  constructor(deps: DayClockDeps = {}) { this.#d = deps }

  #now(): number { return this.#d.now?.() ?? Date.now() }
  #currentZone(): string { return this.#dateZone || this.#d.currentZone?.() || localZoneName() }

  /** 当前记着的本机业务日。 */
  get today(): string { return this.#day || todayKey(this.#now()) }
  get zone(): string { return this.#zone || this.#currentZone() }

  /** 订阅换日事件；返回退订函数。监听者抛错不影响其他监听者。 */
  onChange(fn: (e: DayChange) => void): () => void {
    this.#listeners.add(fn)
    return () => { this.#listeners.delete(fn) }
  }

  start(): void {
    if (this.#running) return
    this.#running = true
    /* 在 Intl 与 Date 尚一致的启动阶段固定 Date 的时区；不发事件、不记切换日志。
     * 后续只认成功 applyZone 的值，避免系统已改 Intl、Date 却仍用旧偏移。 */
    this.#dateZone = this.#currentZone()
    if (!this.#d.applyZone && !process.env['TZ']) process.env['TZ'] = this.#dateZone
    this.#day = todayKey(this.#now())
    this.#zone = this.#currentZone()
    this.#armMidnight()
    const every = this.#d.checkEveryMs ?? 60_000
    if (every > 0) {
      this.#checkTimer = setInterval(() => { this.check() }, every)
      this.#checkTimer.unref?.()
    }
  }

  stop(): void {
    this.#running = false
    if (this.#midnightTimer) clearTimeout(this.#midnightTimer)
    if (this.#checkTimer) clearInterval(this.#checkTimer)
    if (this.#timeChangeTimer) clearTimeout(this.#timeChangeTimer)
    this.#midnightTimer = this.#checkTimer = this.#timeChangeTimer = null
  }

  /** 兜底比对：业务日变了就发 'clock'（零点定时器被拖晚、系统时钟被改）。返回是否发了事件。 */
  check(): boolean {
    if (!this.#running) return false
    const today = todayKey(this.#now())
    if (today === this.#day) return false
    this.#armMidnight()
    this.#emit('clock', today, this.#currentZone())
    return true
  }

  /** 主窗口收到 WM_TIMECHANGE（改时区、改时钟、对时都会发）。合并连发后重读时区。 */
  timeChanged(): void {
    if (!this.#running) return
    if (this.#timeChangeTimer) clearTimeout(this.#timeChangeTimer)
    this.#timeChangeTimer = setTimeout(() => {
      this.#timeChangeTimer = null
      void this.refreshZone('timechange')
    }, this.#d.timeChangeDebounceMs ?? 500)
  }

  /** 系统从睡眠恢复：重读时区、重挂零点定时器，无论变没变都发一次 'resume'。 */
  resume(): Promise<void> {
    return this.#serial(async () => {
      if (!this.#running) return
      const changed = await this.#syncZone('resume')
      this.#armMidnight()
      this.#emit(changed ? 'timezone' : 'resume', todayKey(this.#now()), this.#currentZone())
    })
  }

  /**
   * 重读系统时区。变了 → 赋给本进程、重挂定时器、发 'timezone'；
   * 没变但业务日变了（改的是系统时钟）→ 发 'clock'；都没变只重挂定时器。
   */
  refreshZone(source = 'manual', selectedZone?: string): Promise<void> {
    return this.#serial(async () => {
      if (!this.#running) return
      const changed = await this.#syncZone(source, selectedZone)
      this.#armMidnight()
      const today = todayKey(this.#now())
      if (changed || source === 'setting') this.#emit('timezone', today, this.#currentZone())
      else if (today !== this.#day) this.#emit('clock', today, this.#currentZone())
    })
  }

  #serial(job: () => Promise<void>): Promise<void> {
    const next = this.#zoneChain.then(job, job)
    this.#zoneChain = next.catch(() => undefined)
    return next
  }

  /** 读系统时区，和本进程不同就切过去。返回本进程时区是否变了。 */
  async #syncZone(source: string, selectedZone?: string): Promise<boolean> {
    const before = this.#currentZone()
    let detected: string | null = null
    try {
      detected = selectedZone ?? (this.#d.detectZone ? await this.#d.detectZone() : null)
    } catch (e) {
      this.#log(`换日时钟：读系统时区失败（${source}）：${e instanceof Error ? e.message : String(e)}`)
      return false
    }
    if (detected === null || detected === before) return false
    if (!isUsableZone(detected)) {
      this.#log(`换日时钟：系统时区名不认得，不切换（${source}）：${JSON.stringify(detected)}`)
      return false
    }
    try {
      if (this.#d.applyZone) this.#d.applyZone(detected)
      else process.env['TZ'] = detected
      this.#dateZone = detected
    } catch (e) {
      this.#log(`换日时钟：切换时区失败（${source}）：${e instanceof Error ? e.message : String(e)}`)
      return false
    }
    this.#log(`换日时钟：系统时区 ${before} → ${detected}（${source}）`)
    return true
  }

  #armMidnight(): void {
    if (this.#midnightTimer) clearTimeout(this.#midnightTimer)
    this.#midnightTimer = null
    if (!this.#running) return
    this.#midnightTimer = setTimeout(() => { this.#onMidnight() }, msToNextDay(this.#now()))
    this.#midnightTimer.unref?.()
  }

  #onMidnight(): void {
    this.#midnightTimer = null
    if (!this.#running) return
    const today = todayKey(this.#now())
    this.#armMidnight()
    /* 定时器早到（还没过零点）时只重挂，不发事件 */
    if (today !== this.#day) this.#emit('midnight', today, this.#currentZone())
  }

  #emit(reason: DayChangeReason, today: string, zone: string): void {
    const e: DayChange = { reason, today, previousDay: this.#day, zone, previousZone: this.#zone }
    this.#day = today
    this.#zone = zone
    for (const fn of this.#listeners) {
      try { fn(e) } catch (err) {
        this.#log(`换日时钟：监听者出错（${reason}）：${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  #log(msg: string): void {
    if (this.#d.log) this.#d.log(msg)
    else console.log(msg)
  }
}

/** 保存设置前先确认能读到本机时区，避免显示已切换、实际仍按北京计算。 */
export async function resolveBusinessZone(
  mode: 'beijing' | 'local' | undefined, detect: () => Promise<string | null> = detectSystemZone,
): Promise<string> {
  if (mode !== 'local') return 'Asia/Shanghai'
  const zone = await detect()
  if (!isUsableZone(zone)) throw new Error('没能读取本机时区，请重试。')
  return zone
}
