import { useEffect, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { AgentAccessStatus } from '@core/agent/types.ts'
import { Row, Toggle } from '../settings-ui'
import { sinceText } from './shared'

export function AgentAccessSection({ client }: { client: AppClient | null }) {
  const [status, setStatus] = useState<AgentAccessStatus | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    if (!client) return () => { alive.current = false }
    const load = () => {
      const ticket = ++sequence.current
      void client.request<AgentAccessStatus>('agentAccess.status').then(value => {
        if (alive.current && ticket === sequence.current) { setStatus(value); setError('') }
      }).catch(() => { if (alive.current && ticket === sequence.current) setError('未能读取接入状态，请重试。') })
    }
    const unsubscribe = client.subscribe(load)
    return () => { alive.current = false; unsubscribe() }
  }, [client])

  const configure = async (enabled: boolean) => {
    if (!client || busy) return
    setBusy(true)
    const ticket = ++sequence.current
    try {
      const value = await client.request<AgentAccessStatus>('agentAccess.configure', { enabled })
      if (alive.current && ticket === sequence.current) { setStatus(value); setError('') }
    } catch { if (alive.current) setError('未能更改接入开关，请重试。') }
    finally { if (alive.current) setBusy(false) }
  }

  return <section className="set-group" id="set-agent-access">
    <h2>AI 工具接入</h2>
    <div className="set-card">
      <Row label="允许本机 AI 工具读写闪记" hint="默认关闭。当前版本只提供读取。">
        <Toggle on={status?.enabled ?? false} onChange={value => { void configure(value) }}
          disabled={!client || !status || busy} label="允许本机 AI 工具读写闪记" />
      </Row>
      <div className="set-callout">只有这台电脑上的程序能连接。连接口令保存在数据目录的 <code>agent-access.json</code> 里，
        每次打开开关或重启闪记都会换新口令；关掉开关立即断开。</div>
      {!client && <p className="set-muted">请在这台电脑的闪记里设置。</p>}
      {(error || status?.lastError) && <p role="alert">{error || status?.lastError}</p>}
      {status?.enabled && <>
        <Row label="运行状态"><span className="set-value">{status.running ? '运行中' : '未运行'}</span></Row>
        <Row label="端口"><span className="set-value">{status.port ?? '未监听'}</span></Row>
        <Row label="最近一次访问"><span className="set-value">{status.lastAccess
          ? `${sinceText(status.lastAccess.atMs)} · ${status.lastAccess.actor.client || '未声明调用方'}` : '还没有过'}</span></Row>
        <Row label="今天的调用次数"><span className="set-value">{status.todayCalls}</span></Row>
      </>}
      <Row label="复制接入配置" hint="下一版提供"><button type="button" className="btn" disabled title="下一版提供">复制接入配置</button></Row>
    </div>
  </section>
}
