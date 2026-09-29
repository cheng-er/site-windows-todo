/* 延期弹窗（任务单 §3.5，照 v3 `#myday/delay`）：两步——先写说明，再定新截止日。
 *
 * 触发只有两种，其余改日/改截止路径都不算延期：
 *   · 'plan'：新的安排日晚于截止日（改日弹层、右键改日、批量挪到今天）
 *   · 'due'：截止日往后改或清空（详情「截止」行）
 *
 * 纪律：选了快捷原因可以不写正文；选「其他」或没选，说明必须写。
 * 取消 = 什么都不动；确定 = `items.delay` 一笔落库。 */
import { useEffect, useRef, useState } from 'react'
import type { Item } from '../types'
import { DELAY_REASONS, md } from '../lib/item'
import { addDays, parse, today } from '../lib/date'
import { pushEscape } from '../lib/esc-stack'
import { DatePicker } from './pickers'
import { Icon } from './icons'

/** 一次延期请求。队列化：「都挪到今天」里逾期的逐条过这个弹窗。 */
export interface DelayRequest {
  id: string
  trigger: 'plan' | 'due'
  /** trigger='plan'：用户想把安排日挪到的那天（新截止日的默认与下限） */
  plan?: string
  /** trigger='due'：用户已经选好的新截止日；null = 点的是「不设截止日」 */
  newDue?: string | null
}

const WEEK = '日一二三四五六'
const weekday = (d: string) => `周${WEEK[parse(d).getDay()]}`

export function DelayDialog({
  item, req, queueRest = 0, onCancel, onConfirm,
}: {
  item: Item
  req: DelayRequest
  /** 后面还排着几条（批量挪到今天）。>0 时在取消钮上点名。 */
  queueRest?: number
  onCancel: () => void
  onConfirm: (args: { toDue: string | null; reason: string | null; note: string }) => void
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [toDue, setToDue] = useState<string | null>(
    req.trigger === 'plan' ? (req.plan ?? null) : (req.newDue ?? null))
  const [picking, setPicking] = useState(false)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  /* 第 2 步要第 1 步过了才解锁：选「其他」或没选 → 必须写说明 */
  const ok = !!(reason && reason !== '其他') || note.trim().length > 0

  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null
    areaRef.current?.focus()
    return pushEscape(onCancel)
  }, [onCancel])
  useEffect(() => () => {
    const el = opener.current
    if (el && document.contains(el)) el.focus()
  }, [])

  const fromDue = item.dueAt!
  const t = today()

  /* 新截止日下限：plan 支路不能早于新安排日；due 支路必须比原截止晚。
   * 清空截止进来的 due 支路没有日子可选，第 2 步只亮「不设截止日」。 */
  const clearing = req.trigger === 'due' && req.newDue == null
  const min = req.trigger === 'plan' ? req.plan! : addDays(fromDue, 1)

  /* 快捷日期照渲染稿：明天 / 后天 / 下周一（相对今天）——
   * 够不到下限的挡掉；已选值不在快捷里就补一颗，别让人以为选择丢了 */
  const chips = (() => {
    const nextMon = addDays(t, ((8 - parse(t).getDay()) % 7) || 7)
    const base = [
      { d: addDays(t, 1), label: `明天 ${md(addDays(t, 1))}` },
      { d: addDays(t, 2), label: `后天 ${md(addDays(t, 2))}` },
      { d: nextMon, label: `下周一 ${md(nextMon)}` },
    ].filter(c => c.d >= min)
    if (toDue && !base.some(c => c.d === toDue)) {
      base.push({ d: toDue, label: `${weekday(toDue)} ${md(toDue)}` })
      base.sort((a, b) => a.d < b.d ? -1 : 1)
    }
    return base
  })()

  return (
    <div className="dim" onClick={onCancel}>
      <div className="dlg" role="alertdialog" aria-modal="true" aria-label="往后挪截止日"
        onClick={e => e.stopPropagation()}>
        <h3>往后挪截止日{queueRest > 0 && <small className="num">（还有 {queueRest} 条要写）</small>}</h3>
        <p className="sub">
          「{item.text.length > 24 ? `${item.text.slice(0, 24)}…` : item.text}」原定 {md(fromDue)} 截止。
          挪了就算一次延期，会写进延期记录。
        </p>

        <div className="fl"><b>1　为什么往后挪</b><span>先写原因，才能选日期</span></div>
        <div className="chs">
          {DELAY_REASONS.map(r => (
            <button key={r} type="button" className={`ch${reason === r ? ' on' : ''}`}
              aria-pressed={reason === r} onClick={() => setReason(v => v === r ? null : r)}>{r}</button>
          ))}
        </div>
        <textarea ref={areaRef} className="ta" value={note} maxLength={2000}
          placeholder={reason && reason !== '其他' ? '可以再补一句（可不写）' : '写一句为什么'}
          onChange={e => setNote(e.target.value)} />

        <div className={`fl${ok ? '' : ' dis'}`}><b>2　挪到哪天</b>
          {req.trigger === 'plan' && <span>截止日跟着挪到那天或更晚</span>}</div>
        <div className={`step2${ok ? '' : ' dis'}`} inert={!ok}>
          {clearing ? (
            <div className="dl-date num"><s>{md(fromDue)}</s> → 不设截止日</div>
          ) : (
            <>
              <div className="chs">
                {chips.map(c => (
                  <button key={c.d} type="button" className={`ch${toDue === c.d ? ' on' : ''}`}
                    disabled={!ok}
                    onClick={() => { setToDue(c.d); setPicking(false) }}>{c.label}</button>
                ))}
                <button type="button" className={`ch${picking ? ' on' : ''}`}
                  disabled={!ok}
                  onClick={() => setPicking(v => !v)}>
                  <Icon name="cal" size="xs" />选日期…
                </button>
              </div>
              {ok && picking && (
                <DatePicker
                  value={toDue ?? undefined}
                  min={min}
                  onPick={d => { setToDue(d); setPicking(false) }}
                />
              )}
            </>
          )}
        </div>

        <div className="acts">
          <button type="button" className="b ghost lg" onClick={onCancel}>
            取消{queueRest > 0 ? `（${queueRest + 1} 条都不挪）` : ''}
          </button>
          <button type="button" className="b pri lg" disabled={!ok}
            onClick={() => onConfirm({ toDue, reason, note: note.trim() })}>确定延期</button>
        </div>
      </div>
    </div>
  )
}
