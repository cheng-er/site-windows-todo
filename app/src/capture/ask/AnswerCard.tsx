import { askScopeName, type AskSide } from '@core/ask/contracts.ts'
import type { Item } from '@core/types.ts'
import { TYPE_LABEL, closable } from '@core/types.ts'
import { Icon } from '../../components/icons'
import { askFailureText, type AskViewResult } from './useAsk'

export interface AnswerCardProps {
  result: AskViewResult
  side: AskSide
  today: string
  busy?: boolean
  onExpand: () => void
  onRephrase: () => void
  onSearch: () => void
  onCopy: () => void
  onDone: (item: Item) => void
  onToday: (item: Item) => void
  onOpenItem: (id: string) => void
}
export function AnswerCard({ result: r, side, today, busy, onExpand, onRephrase, onSearch, onCopy, onDone, onToday, onOpenItem }: AnswerCardProps) {
  const canExpand = side !== 'all' && !r.expanded, other = side === 'daily' ? '工程' : '日常'
  const noAnswer = r.mode === 'not-found', search = r.mode === 'search'
  const rows = r.itemsGone ? [] : r.mode === 'answer' ? r.sources.flatMap(s => {
    const item = r.items.find(it => it.id === s.id); return item ? [{ item, reason: s.reason }] : []
  }) : noAnswer ? [] : r.items.map(item => ({ item, reason: '' }))
  const name = askScopeName(r.query.domain, r.expanded)
  const sourceLabel = r.mode === 'answer' ? '依据（点标题打开；右边的按钮直接处理）' : '查到的事项（点标题打开）'
  return <section className="ask-answer" aria-label="回答卡片">
    <header className="ask-answer-head">
      <span>{search ? r.searchReason === 'user-choice' ? `普通搜索 · 关键词「${r.question}」` : `普通搜索 · AI 暂不可用，改用关键词「${r.question}」搜` : <>回答 · 范围 <strong>{name}</strong></>}</span>
      <span className="ask-head-actions">
        {canExpand && !noAnswer && !r.itemsGone && <button onClick={onExpand} disabled={busy}>也查{other}</button>}
        {r.mode === 'answer' && !r.itemsGone && <button onClick={onCopy}>复制</button>}
      </span>
    </header>
    {r.itemsGone && <p className="ask-conclusion">{r.mode === 'answer' ? '依据的事项已经不在了' : '这些事项已经不在了'}</p>}
    {r.mode === 'answer' && !r.itemsGone && <p className="ask-conclusion">{r.answer}</p>}
    {noAnswer && !r.itemsGone && <>
      <p className="ask-conclusion">没找到</p>
      <p className="ask-empty-detail">{name}这边没有找到足够的依据。试试别的说法，或用普通搜索找找。</p>
      <div className="ask-next"><button onClick={onRephrase}>换个说法</button>{canExpand && <button onClick={onExpand} disabled={busy}>也查{other}</button>}<button onClick={onSearch} disabled={busy}>改用普通搜索</button></div>
    </>}
    {r.mode === 'fallback' && !r.itemsGone && <p className="ask-failure">AI 暂不可用：{askFailureText(r.fail?.message)}，下面是查到的事项</p>}
    {rows.length > 0 && <div className="ask-sources"><p className="ask-sources-label">{sourceLabel}</p><ul>{rows.map(({ item, reason }) => <li key={item.id}>
      <span className="ask-type" title={TYPE_LABEL[item.type]}><Icon name={item.type === 'SITE_ISSUE' ? 'warn' : item.type === 'WORK_NOTE' ? 'rec' : 'check'} size="s" /></span>
      <div className="ask-source-text"><button className="ask-title" onClick={() => onOpenItem(item.id)} title={item.text}>{item.text}</button>{reason && <small>{reason}</small>}</div>
      <div className="ask-row-actions">
        <button disabled={busy || !closable(item.type) || item.status === 'DONE'} onClick={() => onDone(item)}>{item.status === 'DONE' ? '已完成' : '完成'}</button>
        {r.mode === 'answer' && <button disabled={busy || item.status === 'DONE' || item.myDayDate === today} onClick={() => onToday(item)}>{item.myDayDate === today ? '已在今天' : '加到今天'}</button>}
        <button onClick={() => onOpenItem(item.id)}>打开</button>
      </div>
    </li>)}</ul></div>}
    {search && !rows.length && !r.itemsGone && <p className="ask-conclusion">没找到</p>}
    <footer className="ask-answer-foot">{search ? '普通搜索不会把任何内容发出这台电脑' : r.usage.count > 0
      ? `这次用到：${name}这边 ${r.usage.count} 条事项的${r.usage.categories.join('、')}；不含照片${r.usage.provider ? ` · ${r.usage.provider} · ${r.usage.model}` : ''}`
      : `问题已发给 ${r.usage.provider ?? '未返回服务商'}·${r.usage.model ?? '未返回模型'}，没有发送任何事项`}</footer>
  </section>
}
