/* 远程浏览器用的 transport —— HTTPS ＋ SSE
 *
 * `docs/architecture/01-架构-进程分工与传输壳.md` §2.1 那条的兑现：**两端共享方法契约、schema、registry、service，
 * 但 transport 是两条物理链路**。桌面注入 IPC 适配器，这里注入 HTTP 的。
 * 组件对此一无所知，它们只拿到一个 `AppClient`。
 *
 * 这也是 §3.4 那条经验的又一次回报：
 * **凡是将来要换实现的东西，先收在一个模块后面。**
 * 收在 `Transport` 后面之后，接远程这一步没有改动任何组件。
 */

import type { Transport } from '@core/client.ts'
import { ClientError } from '@core/client.ts'

/** CSRF 票。登录时拿到，之后每个写请求都带上。 */
let csrf = ''

export function setCsrf(v: string): void { csrf = v }

/** 现在这个页面是不是远程浏览器打开的（不在 Electron 里，但有我们的服务器）。 */
export function isRemotePage(): boolean {
  return typeof window !== 'undefined'
    && !window.api
    && window.location.protocol === 'https:'
}

/** 问一下服务器：当前有没有登录。顺便把 CSRF 票取回来。 */
export async function checkSession(): Promise<boolean> {
  try {
    const r = await fetch('/api/me', { credentials: 'same-origin' })
    const v = await r.json() as { ok?: boolean; csrf?: string }
    if (v.ok && v.csrf) { csrf = v.csrf; return true }
    return false
  } catch {
    return false
  }
}

export interface LoginResult { ok: boolean; message: string }

/** 入口守卫与关闭边界返回纯文本；在 JSON 解码前给出能指导用户恢复的提示。 */
async function entryRejection(res: Response): Promise<string | null> {
  if (res.status !== 403 && res.status !== 421 && res.status !== 503) return null
  const reason = (await res.clone().text()).trim()
  if (res.status === 503) return reason === 'remote stopped' ? '远程访问已关闭或正在重启，请稍后重试' : null
  if (res.status === 403 && reason === 'bad origin') return '请求来源被拒绝，请从设置页提供的 HTTPS 地址打开'
  if (res.status === 421 && reason === 'bad host') return '访问地址被拒绝，请使用设置页提供的局域网地址'
  return '没有权限'
}

export async function login(password: string): Promise<LoginResult> {
  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    })
    const rejected = await entryRejection(r)
    if (rejected) return { ok: false, message: rejected }
    const v = await r.json() as { ok?: boolean; csrf?: string; error?: string }
    if (r.ok && v.ok && v.csrf) { csrf = v.csrf; return { ok: true, message: '' } }
    /* 429 是退避。**要把等待时间说出来**——
     * 只说「登录失败」的话用户会一直点，而每点一次都让退避更长。 */
    if (r.status === 429) {
      const s = r.headers.get('Retry-After')
      return { ok: false, message: s ? `太频繁了，请等 ${s} 秒` : '太频繁了，稍后再试' }
    }
    return { ok: false, message: v.error ?? '登录失败' }
  } catch {
    return { ok: false, message: '连不上服务器' }
  }
}

export async function logout(): Promise<void> {
  try { await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' }) }
  catch { /* 连不上也没关系，本地照样当作登出 */ }
  csrf = ''
}

export function createHttpTransport(): Transport {
  return {
    async send(method, params, requestId) {
      let res: Response
      try {
        res = await fetch('/api/rpc', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', 'X-CSRF': csrf },
          body: JSON.stringify({ method, params, requestId }),
        })
      } catch {
        /* 网络断了。**用一个稳定的错误码**，界面照 `NETWORK` 处理，
         * 不去解析浏览器给的那句英文（那句各家不一样）。 */
        throw new ClientError('INTERNAL', '连不上服务器')
      }

      if (res.status === 401) throw new ClientError('FORBIDDEN', '会话已过期，请重新登录')
      const rejected = await entryRejection(res)
      if (rejected) throw new ClientError(res.status === 503 ? 'INTERNAL' : 'FORBIDDEN', rejected)

      const v = await res.json() as { ok?: boolean; value?: unknown; code?: string; message?: string }
      if (v.ok) return v.value
      throw new ClientError(
        (v.code ?? 'INTERNAL') as ConstructorParameters<typeof ClientError>[0],
        v.message ?? '调用失败')
    },

    onChange(cb, onResubscribe) {
      /* SSE。**`EventSource` 不能设请求头**，所以鉴权只能走 cookie——
       * 服务端那边同样的理由，见 `core/src/remote/server.ts`。
       *
       * 断线由浏览器自己重连（EventSource 的默认行为），
       * 我们不自己写重连逻辑：写了反而会和浏览器的重连打架。 */
      /* 剩余风险（1.5.2 终验记录）：服务端对 /api/events 回 401（会话失效）或 503（远程已关）时，
       * 按 EventSource 规范连接永久关闭、浏览器不再重连，也就不会再触发重连对账；
       * 这时只剩聚焦对账兜底（与 1.5.1 相同），RPC 也会因 401 进入重新登录。 */
      const es = new EventSource('/api/events', { withCredentials: true })
      // 初始读取可能早于 SSE 建立（例如页面重载），首次 open 也要补上这段空窗。
      let needsReconcile = true
      es.onerror = () => { needsReconcile = true }
      es.onopen = () => {
        if (!needsReconcile) return
        needsReconcile = false
        // 服务端不补发断线期间的通知；重连成功后复用客户端的全量对账语义。
        onResubscribe?.()
      }
      es.onmessage = (e) => {
        try {
          const d = JSON.parse(e.data as string) as { revision?: number }
          if (typeof d.revision === 'number') cb(d.revision)
        } catch { /* 心跳等非 JSON 帧，忽略 */ }
      }
      return () => es.close()
    },
  }
}
