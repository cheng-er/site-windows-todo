/* 登录失败退避 —— 按源 IP 键控的指数延迟
 *
 * 裁定（§10.5.4）：**指数延迟，不做硬锁定**。
 *
 * 不硬锁的理由不是宽松，是**硬锁会被卡死**：
 * 一个坏掉的重试循环把账号锁上之后，你正好在工地要用，
 * 而解锁的办法是「等」或者「回办公室改配置」。
 * 延迟能拖垮暴力破解（30 秒一次，一天两千多次），
 * 又不会把合法用户挡在门外。
 *
 * **按源 IP 键控**：不分 IP 的话，另一台机器上一个坏掉的标签页，
 * 能把你手机上的登录一起钉在 30 秒。
 */

/** 第 n 次失败之后要等多久（毫秒）。封顶 30 秒。 */
const STEPS = [0, 500, 1_000, 2_000, 5_000, 10_000, 30_000]

/** 多久没有失败就把计数清掉。半小时——比任何一次正常输错都长。 */
const FORGET_MS = 30 * 60_000

/** 记多少个 IP。**有上限**：不设的话，扫段的攻击者能把内存撑爆。 */
const MAX_KEYS = 1000

interface Entry { fails: number; lastMs: number }

export class LoginBackoff {
  readonly #map = new Map<string, Entry>()

  /** 现在还要等多久才允许再试。0 = 可以试。 */
  waitMs(key: string, nowMs: number): number {
    const e = this.#map.get(key)
    if (!e) return 0
    if (nowMs - e.lastMs > FORGET_MS) { this.#map.delete(key); return 0 }
    const need = STEPS[Math.min(e.fails, STEPS.length - 1)]!
    return Math.max(0, e.lastMs + need - nowMs)
  }

  fail(key: string, nowMs: number): void {
    const e = this.#map.get(key)
    if (e && nowMs - e.lastMs <= FORGET_MS) {
      e.fails++; e.lastMs = nowMs
    } else {
      this.#evictIfFull()
      this.#map.set(key, { fails: 1, lastMs: nowMs })
    }
  }

  /** 登录成功就清掉——**成功之后不该还背着历史包袱**。 */
  succeed(key: string): void { this.#map.delete(key) }

  /** 全清。改口令之后调 —— 理由见 `RemoteServer.resetLoginBackoff`。 */
  clear(): void { this.#map.clear() }

  /** 给「远程状态可见」用：最近有多少次失败。 */
  totalFails(nowMs: number): number {
    let n = 0
    for (const [k, e] of this.#map) {
      if (nowMs - e.lastMs > FORGET_MS) this.#map.delete(k)
      else n += e.fails
    }
    return n
  }

  /** 满了就丢最久没动的那个。丢掉只意味着那个 IP 的退避重新开始。 */
  #evictIfFull(): void {
    if (this.#map.size < MAX_KEYS) return
    let oldestKey = ''
    let oldest = Infinity
    for (const [k, e] of this.#map) if (e.lastMs < oldest) { oldest = e.lastMs; oldestKey = k }
    if (oldestKey) this.#map.delete(oldestKey)
  }
}
