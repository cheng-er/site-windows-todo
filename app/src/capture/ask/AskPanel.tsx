import { useEffect, useRef, useState } from 'react'
import type { AskSide } from '@core/ask/contracts.ts'
import { askScopeName } from '@core/ask/contracts.ts'
import type { Item } from '@core/types.ts'
import { Icon } from '../../components/icons'
import { useAsk, type AskClientFactory } from './useAsk'
import { useAskActions } from './useAskActions'
import { AnswerCard } from './AnswerCard'
import './ask.css'

export interface AskPanelProps {
  clientFor: AskClientFactory
  side: AskSide
  onOpenItem: (id: string) => void
  onClose?: () => void
  copyText?: (text: string) => Promise<void>
  undoDone?: (item: Item) => Promise<void>
  today: string
}
/** 独立组件：不接 CaptureApp，不实现 Tab 切换或桌面主窗通道。 */
export function AskPanel({ clientFor, side, onOpenItem, onClose, copyText = text => navigator.clipboard.writeText(text), undoDone, today }: AskPanelProps) {
  const ask = useAsk(clientFor, side), actions = useAskActions(ask.client, ask.result, ask.updateItem, undoDone)
  const { thinking, cancel } = ask
  const input = useRef<HTMLTextAreaElement>(null)
  const close = (): void => { ask.cancel(); onClose?.() }
  useEffect(() => {
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); if (thinking) cancel(); else onClose?.() } }
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key)
  }, [thinking, cancel, onClose])
  const [copyNotice, setCopyNotice] = useState('')
  const searchOnly = ask.result?.mode === 'search' && ask.result.searchReason === 'user-choice'
  const scopeName = askScopeName(ask.result?.query.domain ?? side, ask.result?.expanded)
  const copy = async (): Promise<void> => {
    const r = ask.result
    if (!r) return
    const titles = r.sources.flatMap(s => { const item = r.items.find(it => it.id === s.id); return item ? [item.text] : [] })
    const content = `${r.answer}\n\n依据：\n${titles.map((title, i) => `${i + 1}. ${title}`).join('\n')}`
    try { await copyText(content); setCopyNotice('已复制') } catch { setCopyNotice('复制失败，请重试') }
  }
  return <div className="ask-panel" aria-label="问 AI 面板">
    <header className="ask-panel-head"><span><Icon name="sparkF" size="s" />问 AI</span><span className="ask-scope">范围 {scopeName}</span>{onClose && <button className="ask-close" aria-label="关闭问答" onClick={close}>×</button>}</header>
    <textarea ref={input} aria-label="问 AI" className="ask-input" placeholder="问点什么…" value={ask.text} rows={2}
      onChange={e => ask.edit(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void ask.run(ask.result?.expanded, searchOnly) }
      }} />
    <div className="ask-key-hint"><span><kbd>Enter</kbd> {ask.thinking ? '取消' : '问一问'}</span><span><kbd>Esc</kbd> {ask.thinking ? '取消' : '收起'}</span><span>{ask.result?.mode === 'search' ? '普通搜索 · 范围' : 'AI 查找范围'} {scopeName}</span></div>
    {ask.thinking && <div className="ask-thinking" role="status"><span className="ask-spinner" />正在想…<button onClick={ask.cancel}>取消</button></div>}
    {ask.error && <p role="alert" className="ask-error">{ask.error}</p>}
    {ask.result && <AnswerCard result={ask.result} side={side} today={today} busy={actions.busy}
      onExpand={() => { void ask.run(true, searchOnly) }} onRephrase={() => { input.current?.focus(); input.current?.select() }}
      onSearch={() => { void ask.run(ask.result?.expanded, true) }} onCopy={() => { void copy() }}
      onDone={item => { void actions.done(item) }} onToday={item => { void actions.today(item, today) }} onOpenItem={onOpenItem} />}
    <span className="ask-copy-notice" aria-live="polite">{copyNotice}</span>
    {actions.toast && <div className="ask-toast" role="status"><span>{actions.toast.text}</span>
      {actions.toast.undo && <button disabled={actions.busy} onClick={() => { void actions.toast?.undo?.() }}>撤销</button>}
      <button aria-label="关闭提示" onClick={actions.dismiss}>×</button></div>}
  </div>
}
