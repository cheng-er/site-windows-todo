/* WebDAV 客户端 —— 只够用，不做通用库
 *
 * 用途只有一个：读写 123 云盘上的 `上行.json` / `下行.json`。
 * 所以只实现 GET / PUT / 存在性判断，不碰 PROPFIND / LOCK / 集合遍历。
 *
 * **不依赖 Electron**（`fetch` 在 Node 24 与 Electron 主进程里都有），
 * 所以它留在 core，能被 `node --test` 直接测。
 */

export interface WebdavConfig {
  /** 形如 `https://webdav.123pan.cn/webdav` */
  baseUrl: string
  user: string
  password: string
  /** 云盘上的目录，如 `/工地记录/同步` */
  dir: string
  timeoutMs?: number
  retries?: number
}

export interface WebdavClient {
  /** 读一个文件。**不存在返回 null，不抛**——手机还没传过是正常状态，不是错误。 */
  get(name: string): Promise<string | null>
  /** 写一个文件。 */
  put(name: string, body: string): Promise<void>
  /** 这个客户端能不能写。dry-run 下是 false。 */
  readonly writable: boolean
  /**
   * 「我在看哪个位置」。**用来把「文件不存在」说清楚。**
   *
   * 起因是真连云盘那天：目录填错时的提示是「云盘上还没有上行.json
   * （手机端尚未上传）」——看着像手机没传，实际是在错的地方找。
   * **两种情况处置完全不同，提示却一模一样**，那是最费时间的一类错。
   */
  readonly where: string
}

export class WebdavError extends Error {
  readonly status: number
  readonly retryable: boolean
  constructor(status: number, message: string, retryable: boolean) {
    super(message)
    this.status = status
    this.retryable = retryable
    this.name = 'WebdavError'
  }
}

const DEFAULT_TIMEOUT = 30_000
const DEFAULT_RETRIES = 2

/** 5xx 与网络层错误重试；4xx 不重试——那是我们自己的问题，重试多少次都一样。 */
const isRetryable = (status: number): boolean => status === 0 || status === 429 || status >= 500

export function createWebdavClient(
  cfg: WebdavConfig,
  fetchImpl: typeof fetch = fetch,
): WebdavClient {
  const timeout = cfg.timeoutMs ?? DEFAULT_TIMEOUT
  const retries = cfg.retries ?? DEFAULT_RETRIES
  const auth = 'Basic ' + Buffer.from(`${cfg.user}:${cfg.password}`).toString('base64')

  const urlOf = (name: string): string => {
    const base = cfg.baseUrl.replace(/\/+$/, '')
    const dir = cfg.dir.replace(/^\/+|\/+$/g, '')
    return dir ? `${base}/${dir}/${encodeURIComponent(name)}` : `${base}/${encodeURIComponent(name)}`
  }

  /** 带超时与重试的单次请求。 */
  async function request(method: string, name: string, body?: string): Promise<Response> {
    let lastErr: unknown
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), timeout)
      try {
        const res = await fetchImpl(urlOf(name), {
          method,
          headers: {
            Authorization: auth,
            ...(body !== undefined ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
          },
          body,
          signal: ctrl.signal,
        })
        if (res.status >= 400 && isRetryable(res.status) && attempt < retries) {
          lastErr = new WebdavError(res.status, `${method} ${name} → ${res.status}`, true)
          await backoff(attempt)
          continue
        }
        return res
      } catch (e) {
        /* 网络层错误（超时、连不上）。**这类一律可重试**——
         * 云盘偶发抖动很常见，一次失败就放弃会让同步频繁「失败」，
         * 用户以为坏了其实只是网络打了个嗝。 */
        lastErr = e
        if (attempt < retries) { await backoff(attempt); continue }
        throw new WebdavError(0, `${method} ${name} 网络失败：${msg(e)}`, true)
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastErr instanceof Error ? lastErr : new WebdavError(0, '未知失败', true)
  }

  return {
    writable: true,
    where: urlOf(''),

    async get(name) {
      const res = await request('GET', name)
      if (res.status === 404) return null      // 手机还没传过，正常
      if (!res.ok) {
        throw new WebdavError(res.status, `读取 ${name} 失败：${res.status}`, isRetryable(res.status))
      }
      return await res.text()
    },

    async put(name, body) {
      const res = await request('PUT', name, body)
      /* 部分云盘 PUT 成功返回 200/201/204，都算成功。
       *
       * **没有做「临时文件 + MOVE」的原子写**：123 云盘的 WebDAV 对 MOVE 的支持
       * 没验过，多一步失败点。代价是 PUT 中断会留下半截文件——
       * 但那是**半截 JSON，读的一侧会解析失败并硬失败**，
       * 属于能被发现的坏，不是静默的坏。可接受。 */
      if (!res.ok) {
        throw new WebdavError(res.status, `写入 ${name} 失败：${res.status}`, isRetryable(res.status))
      }
    },
  }
}

/**
 * 只读包装 —— **dry-run 的架构保证**。
 *
 * `设计\01-架构` §3.5 那条经验在这里复用：
 * **红线要靠架构，不靠纪律。**
 * 阶段 6 并行期要求「同步 dry-run 只读不写云盘」，
 * 如果只是在调用点加一个 `if (!dryRun) put(...)`，
 * 那么将来任何一个新加的写入点都可能漏掉那个判断——
 * 而漏掉的后果是**两版同时对手机端写，数据分歧**。
 *
 * 包一层之后，dry-run 下 `put` 根本不可用，想违反也违反不了。
 */
export function readOnlyClient(inner: WebdavClient): WebdavClient {
  return {
    writable: false,
    where: inner.where,
    get: (name) => inner.get(name),
    put: () => Promise.reject(new WebdavError(0, 'dry-run 模式不允许写云盘', false)),
  }
}

/**
 * **写闸 —— 唯一决定「这一轮能不能写云盘」的地方。**
 *
 * 有两个来源会把一轮同步压成只读，它们的性质不一样：
 *
 * - `dryRunOnly`：**配置项，默认开**。阶段 6 并行期用的长期闸——
 *   老 C# 版还在跑、还在写同一个 `下行.json`，这期间新版**一次都不能写**。
 * - `requestedDryRun`：设置页「试跑（不写）」那个按钮，单次生效。
 *
 * 分开两个入参而不是让调用点自己 `||`，是因为**调用点会漏**。
 * 实测过一次：`SyncScheduler` 的定时 tick 写的是 `{ dryRun: false }`，
 * 也就是说配好凭据之后**两分钟内就会往真云盘 PUT**——
 * 手动那个「试跑」按钮完全管不住定时器。
 * 把两个来源收在一个函数里，新的调用点想绕开都得先看见它。
 *
 * 返回的是包装后的客户端，不是一个布尔值：**压成只读之后 `put` 根本不存在**，
 * 后面的代码想违反也违反不了（同 `readOnlyClient` 的理由）。
 */
export function davFor(
  inner: WebdavClient,
  opts: { dryRunOnly: boolean; requestedDryRun: boolean },
): WebdavClient {
  return opts.dryRunOnly || opts.requestedDryRun ? readOnlyClient(inner) : inner
}

const backoff = (attempt: number): Promise<void> =>
  new Promise(r => setTimeout(r, 500 * Math.pow(2, attempt)))

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
