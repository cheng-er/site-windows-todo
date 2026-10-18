import { useEffect, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { AgentAccessStatus, AgentConnectionConfig } from '@core/agent/types.ts'
import type { MemoryRecent } from '@core/agent/memory-types.ts'
import { Row, Toggle } from '../settings-ui'
import { sinceText } from './shared'

export function AgentAccessSection({ client }: { client: AppClient | null }) {
  const [status, setStatus] = useState<AgentAccessStatus | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [config, setConfig] = useState<AgentConnectionConfig | null>(null)
  const [copied, setCopied] = useState('')
  const [memory, setMemory] = useState<MemoryRecent | null>(null)
  const [memoryError, setMemoryError] = useState('')
  const [memoryBusy, setMemoryBusy] = useState(false)
  const [memoryResult, setMemoryResult] = useState('')
  const sequence = useRef(0)
  const memorySequence = useRef(0)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    if (!client) return () => { alive.current = false }
    const load = () => {
      const ticket = ++sequence.current
      void client.request<AgentAccessStatus>('agentAccess.status').then(value => {
        if (alive.current && ticket === sequence.current) { setStatus(value); setError('') }
      }).catch(() => { if (alive.current && ticket === sequence.current) setError('未能读取接入状态，请重试。') })
      const memoryTicket = ++memorySequence.current
      void client.request<MemoryRecent>('agentAccess.memoryRecent').then(value => {
        if (alive.current && memoryTicket === memorySequence.current) { setMemory(value); setMemoryError('') }
      }).catch(() => { if (alive.current && memoryTicket === memorySequence.current) setMemoryError('未能读取记忆，请检查记忆文件夹后重试。') })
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

  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); if (alive.current) { setCopied(`已复制${label}`); setError('') } }
    catch { if (alive.current) setError('未能复制，请手动选择下方文本复制。') }
  }
  const memoryAction = async (method: string, params: Record<string, string> = {}) => {
    if (!client || memoryBusy) return
    ++memorySequence.current
    setMemoryBusy(true); setMemoryResult('')
    try {
      const result = await client.request<{ undone?: number; skipped?: { reason: string }[]; opened?: boolean }>(method, params)
      const memoryTicket = ++memorySequence.current
      const next = await client.request<MemoryRecent>('agentAccess.memoryRecent')
      if (!alive.current) return
      if (memoryTicket === memorySequence.current) { setMemory(next); setMemoryError('') }
      setMemoryResult(method === 'agentAccess.memoryUndo'
        ? `已撤销 ${result.undone ?? 0} 条改动。${result.skipped?.map(s => s.reason).join('；') ?? ''}`
        : method === 'agentAccess.memoryDeactivate' ? '已停用，文件仍然保留。'
          : result.opened === false ? '未能打开记忆文件夹，请重试。' : '已打开记忆文件夹。')
    } catch { if (alive.current) setMemoryError('记忆操作没有完成，请检查记忆文件夹并重新读取后重试。') }
    finally { if (alive.current) setMemoryBusy(false) }
  }
  const showConfig = async () => {
    if (!client) return
    try {
      const value = await client.request<AgentConnectionConfig>('agentAccess.connectionConfig')
      if (!alive.current) return
      setConfig(value)
      await copy(`Claude Code（PowerShell）：\n${value.claudeCode}\n\nCodex（config.toml）：\n${value.codex}`, '接入配置')
    } catch { if (alive.current) setError('未能生成接入配置，请重试。') }
  }

  return <section className="set-group" id="set-agent-access">
    <h2>AI 工具接入</h2>
    <div className="set-card">
      <Row label="允许本机 AI 工具读写闪记" hint="默认关闭。可读写，不能删除。">
        <Toggle on={status?.enabled ?? false} onChange={value => { void configure(value) }}
          disabled={!client || !status || busy} label="允许本机 AI 工具读写闪记" />
      </Row>
      <div className="set-callout">只有这台电脑上的程序能连接。连接口令保存在数据目录的 <code>agent-access.json</code> 里，
        每次打开开关或重启闪记都会换新口令；关掉开关立即断开。</div>
      {!client && <p className="set-muted">请在这台电脑的闪记里设置。</p>}
      {(error || status?.lastError) && <p role="alert">{error || status?.lastError}</p>}
      <Row label="本机记忆" hint="保存在数据目录的「记忆」文件夹，可手改，不同步到手机。">
        <button type="button" className="btn" disabled={!client || memoryBusy}
          onClick={() => { void memoryAction('agentAccess.memoryOpenFolder') }}>打开记忆文件夹</button>
      </Row>
      {memoryError && <p role="alert">{memoryError}</p>}
      {memoryResult && <p role="status">{memoryResult}</p>}
      {!!memory?.errors?.length && <div role="alert">以下文件格式错误，已跳过：
        <ul>{memory.errors.map(e => <li key={e.file}>{e.file}：{e.reason}</li>)}</ul>
      </div>}
      <h3>最近记住的</h3>
      {!memory?.changes?.length && <p className="set-muted">还没有记忆变更。</p>}
      <ul aria-label="最近记住的">{memory?.changes?.map(change => <li key={change.opId}>
        <p><time dateTime={change.at}>{change.at}</time> · {change.actor.client} · {change.action}</p>
        {change.memories.map(m => <p key={m.id}>{m.text}（{m.status}）
          {m.status === '有效' && <button type="button" className="btn" disabled={memoryBusy}
            aria-label={`停用：${m.text}`} onClick={() => { void memoryAction('agentAccess.memoryDeactivate', { id: m.id }) }}>停用</button>}
        </p>)}
        <button type="button" className="btn" disabled={memoryBusy || change.undone}
          aria-label={`撤销：${change.opId}`} onClick={() => { void memoryAction('agentAccess.memoryUndo', { opId: change.opId }) }}>{change.undone ? '已撤销' : '撤销'}</button>
      </li>)}</ul>
      {status?.enabled && <>
        <Row label="运行状态"><span className="set-value">{status.running ? '运行中' : '未运行'}</span></Row>
        <Row label="端口"><span className="set-value">{status.port ?? '未监听'}</span></Row>
        <Row label="最近一次访问"><span className="set-value">{status.lastAccess
          ? `${sinceText(status.lastAccess.atMs)} · ${status.lastAccess.actor.client || '未声明调用方'}` : '还没有过'}</span></Row>
        <Row label="今天的调用次数"><span className="set-value">{status.todayCalls}</span></Row>
      </>}
      <Row label="复制接入配置" hint="无需另装 Node"><button type="button" className="btn" disabled={!client} onClick={() => { void showConfig() }}>复制接入配置</button></Row>
      <p className="set-muted">复制后粘贴到对应工具里；闪记不会自动改它们的配置。</p>
      {config && <>
        <Row label="Claude Code（PowerShell）"><button type="button" className="btn" onClick={() => { void copy(config.claudeCode, ' Claude Code 命令') }}>复制 Claude Code 命令</button></Row>
        <textarea aria-label="Claude Code 命令" readOnly rows={4} value={config.claudeCode} style={{ width: '100%', boxSizing: 'border-box' }} />
        <Row label="Codex（config.toml）"><button type="button" className="btn" onClick={() => { void copy(config.codex, ' Codex 配置') }}>复制 Codex 配置</button></Row>
        <textarea aria-label="Codex 配置" readOnly rows={6} value={config.codex} style={{ width: '100%', boxSizing: 'border-box' }} />
      </>}
      {copied && <p role="status" className="set-muted">{copied}</p>}
    </div>
  </section>
}
