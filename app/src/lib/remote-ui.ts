/* 远程访问的界面接线
 *
 * 两个方法都是 `local-only`（`core/src/rpc.ts` 里标的），
 * 所以这个模块**只在桌面窗口里有意义**——远程浏览器自己调不到。
 * 那正是设计意图：拿到一个远程会话的人，不该能把端口永久打开、
 * 也不该能把口令换成他自己的。
 *
 * 状态**轮询而不是订阅**：会话数、失败登录次数这些没有变更事件，
 * 而它们的变化频率是「几秒到几分钟」。为它专门开一条推送通道
 * 不值得——`sync` 那条推送是因为同步状态和界面动作强相关。
 */

import { useCallback, useEffect, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { rpcErrorText } from './errors'
import type { ToastFn } from './assist'

export interface RemoteStatusView {
  running: boolean
  port: number
  urls: string[]
  fingerprint: string
  sessions: { peer: string; sinceMs: number; lastSeenMs: number }[]
  lastAccessMs: number
  failedLogins: number
  lastError: string
}

export interface RemoteUi {
  status: RemoteStatusView | null
  /** 远程本身调不到这两个方法，那时 status 恒为 null，界面不显示这一节 */
  configure: (patch: Record<string, unknown>) => void
}

/** 轮询间隔。开着的时候勤一点（要看得见谁连进来），关着就慢。 */
const POLL_ON_MS = 5_000
const POLL_OFF_MS = 30_000

export function useRemoteUi(client: AppClient, toast: ToastFn): RemoteUi {
  const [status, setStatus] = useState<RemoteStatusView | null>(null)

  const refresh = useCallback(() => {
    void client.request<RemoteStatusView>('remote.status', {})
      .then(setStatus)
      /* 远程浏览器调它会拿到 FORBIDDEN —— 那是对的，
       * 界面上就不显示这一节，不该弹错误吓人。 */
      .catch(() => setStatus(null))
  }, [client])

  useEffect(() => {
    refresh()
    let t: ReturnType<typeof setTimeout>
    const tick = (): void => {
      refresh()
      t = setTimeout(tick, status?.running ? POLL_ON_MS : POLL_OFF_MS)
    }
    t = setTimeout(tick, status?.running ? POLL_ON_MS : POLL_OFF_MS)
    return () => clearTimeout(t)
  }, [refresh, status?.running])

  const configure = useCallback((patch: Record<string, unknown>) => {
    void client.mutate<RemoteStatusView>('remote.configure', patch)
      .then(s => {
        setStatus(s)
        /* **起失败要说出来。** 端口被占是最常见的一种，
         * 静默失败的话开关显示「已开启」而实际没在听。 */
        if (patch['enabled'] === true && !s.running) {
          toast(s.lastError ? `远程没能启动：${s.lastError}` : '远程没能启动（是不是没设口令？）', { tone: 'error' })
        }
      })
      .catch((e: unknown) => toast(rpcErrorText(e, '保存远程设置失败'), { tone: 'error' }))
  }, [client, toast])

  return { status, configure }
}
