import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { NoteTemplateEntry } from '@core/notes/template-types.ts'
import type { TemplateWriteView } from './rpc-views'
import { rpcErrorText } from '../../lib/errors'
import { BUILTIN_NAMES, templateStatus } from './template-form'
import { TemplateDiagnostics } from './TemplateDiagnostics'
import { TemplateEditor } from './TemplateEditor'
import './templates.css'

export function TemplateSection({ client }: { client: AppClient | null }) {
  return <section className="set-group tpl-section" id="set-templates"><h2>笔记模板</h2><div className="set-card">
    {client ? <TemplateManager client={client} /> : <p className="set-hint">笔记模板只在这台电脑上管理。</p>}
  </div></section>
}

function TemplateManager({ client }: { client: AppClient }) {
  const [entries, setEntries] = useState<NoteTemplateEntry[]>([])
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<NoteTemplateEntry | null>(null)
  const [diagnosticResult, setDiagnosticResult] = useState<TemplateWriteView | null>(null)
  const sequence = useRef(0), [opener, setOpener] = useState<HTMLElement | null>(null)
  const refresh = useCallback(async (canApply: () => boolean = () => true) => {
    const ticket = ++sequence.current
    const list = await client.request<NoteTemplateEntry[]>('noteTemplates.list', {})
    if (!Array.isArray(list)) throw new Error('模板列表返回格式不正确')
    if (ticket === sequence.current && canApply()) { setEntries(list); setLoaded(true) }
  }, [client])
  useEffect(() => {
    let active = true
    void refresh(() => active).catch(e => { if (active) setError(rpcErrorText(e, '未能读取模板，请重新读取。')) })
    return () => { active = false }
  }, [refresh])
  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError(''); setDiagnosticResult(null)
    try { await action() }
    catch (e) { setError(rpcErrorText(e, '操作没有完成，请重试。')) }
    finally { setBusy(false) }
  }
  const open = async (entry: NoteTemplateEntry) => {
    const latest = await client.request<NoteTemplateEntry | null>('noteTemplates.get', { id: entry.id })
    if (!latest?.definition || latest.status !== 'ok') { await refresh(); setError('模板目前不可用，请查看文件检查，修复文件后重新读取。'); return }
    setSelected(latest)
  }
  const write = async (method: string, id: string) => {
    const result = await client.mutate<TemplateWriteView>(method, { id })
    if ('entry' in result) {
      setSelected(result.entry)
      try { await refresh() } catch (e) { setError(rpcErrorText(e, '模板已写入，但列表未能刷新，请重新读取。')) }
    }
    else setDiagnosticResult(result)
  }
  return <>
      <p className="set-hint">模板决定新笔记的字段和正文骨架，也可以直接改模板文件。</p>
      <div className="tpl-list-actions"><button type="button" className="btn" disabled={busy} onClick={() => void run(() => refresh())}>重新读取</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => { await client.request('noteTemplates.openFolder', {}) })}>打开模板文件夹</button></div>
      {error && <p role="alert" className="tpl-error">{error}</p>}
      {!loaded && !error && <p role="status">正在读取模板…</p>}
      {loaded && entries.length === 0 && <p>还没有模板，可以恢复一个内置模板。</p>}
      <div className="tpl-template-list" aria-label="模板列表">
        {entries.map(entry => <article key={entry.file} className="tpl-template-row">
          <div className="tpl-template-title"><b>{entry.definition?.icon} {entry.definition?.name || entry.file}</b><code>{entry.id ?? '编号不可读'}</code><span className={entry.status === 'ok' ? 'tpl-muted' : 'tpl-error'}>{templateStatus(entry)}</span></div>
          <p className="tpl-muted">{entry.file}</p>
          <TemplateDiagnostics diagnostics={entry.diagnostics} text={entry.text} />
          <div className="tpl-list-actions"><button type="button" className="btn" aria-label={`编辑${entry.definition?.name || entry.file}`} disabled={busy || entry.status !== 'ok'} onClick={e => { setOpener(e.currentTarget); void run(() => open(entry)) }}>编辑</button>
            <button type="button" className="btn" aria-label={`复制${entry.definition?.name || entry.file}成新类型`} disabled={busy || entry.status !== 'ok'} onClick={e => { setOpener(e.currentTarget); void run(() => write('noteTemplates.duplicate', entry.id!)) }}>复制成新类型</button>
            {entry.status !== 'ok' && <span className="tpl-muted">在模板文件夹中修复后，重新读取。</span>}</div>
        </article>)}
      </div>
      <h4>恢复内置模板</h4><p className="tpl-muted">仅恢复缺失的内置模板。编号已被文件占用时会说明原因。</p>
      <div className="tpl-list-actions">{Object.entries(BUILTIN_NAMES).map(([id, name]) => <button type="button" className="btn" key={id} disabled={busy} onClick={e => { setOpener(e.currentTarget); void run(() => write('noteTemplates.restoreBuiltin', id)) }}>恢复{name}</button>)}</div>
      {diagnosticResult && 'diagnostics' in diagnosticResult && <TemplateDiagnostics diagnostics={diagnosticResult.diagnostics} text={entries.find(e => e.file === diagnosticResult.diagnostics[0]?.file)?.text ?? ''} />}
      {diagnosticResult && 'conflict' in diagnosticResult && <p role="alert" className="tpl-error">目标文件已存在，未覆盖。请重新读取模板列表。</p>}
      {selected?.definition && <TemplateEditor restoreTarget={opener} key={selected.file} initial={selected} entries={entries} client={client} onClose={() => setSelected(null)} onSaved={() => refresh()} />}
  </>
}
