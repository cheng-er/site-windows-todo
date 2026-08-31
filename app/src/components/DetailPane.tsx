import { useEffect, useRef, useState } from 'react'
import type { CanonicalStatus, Item, IssueCategory, Severity } from '../types'
import type { ItemPatch } from '@core/domain/item.ts'
import { formatBusinessDateTime } from '@core/domain/date.ts'
import { ISSUE_CATEGORIES, SEVERITY_LABEL, STATUS_LABEL, closable } from '../types'
import { isInMyDay, repeatLabel } from '../lib/item'
import { IconCheck } from './icons'
import { CompletionButton, type CompletionHandle } from './CompletionButton'
import { Popover, ConfirmDialog } from './Popover'
import { DatePicker, RepeatPicker, RemindPicker, dueLabel, remindLabel } from './pickers'
import { PhotoThumb } from './PhotoImage'

type PickerKind = 'due' | 'repeat' | 'remind'

const stamp = formatBusinessDateTime

/**
 * 文本框的本地草稿 —— **不要逐键写库**。
 *
 * 原型里这两个 textarea 是 `onChange` 直接 `onPatch(...)`。假 API 下那是免费的；
 * 接真 RPC 之后，**每敲一个字** = 一次写库 ＋ 一条 edit_log ＋ 一次广播 ＋ 一次全量重拉。
 * （`设计\01-架构` §3.4 点名的地雷。）
 *
 * 它还决定了另外两件事，不只是性能：
 *   · `items.patch` 要不要做幂等合并；
 *   · **`edit_log` 记的是「每一键」还是「每一次编辑」**——审计日志里
 *     一句话留三十条记录，那份日志就没法看了。
 *
 * 所以改成：本地即时回显，失焦（标题再加回车）时提交一次。
 *
 * 一个容易漏的细节：编辑期间外部数据可能变（广播回来、别的窗口改了）。
 * **正在编辑时不能拿外部值覆盖用户敲的字**，否则光标会跳、内容会被吞。
 * 所以只在「没在编辑」时才跟随外部值。
 */
function useDraft(external: string, commit: (v: string) => void) {
  const [draft, setDraft] = useState(external)
  const editing = useRef(false)

  useEffect(() => {
    if (!editing.current) setDraft(external)
  }, [external])

  return {
    value: draft,
    onFocus: () => { editing.current = true },
    onChange: (v: string) => setDraft(v),
    onBlur: () => {
      editing.current = false
      const v = draft.trim()
      // 没变就不写。不判这一条的话，点进点出都会产生一条 edit_log
      if (v !== external.trim()) commit(v)
      else setDraft(external)
    },
  }
}

export function DetailPane({
  item, onPatch, onToggle, onStatus, onToggleMyDay, onDelete, onOpenPhoto,
}: {
  item: Item | null
  onPatch: (patch: ItemPatch, label: string) => void
  onToggle: () => void
  onStatus: (s: CanonicalStatus) => void
  onToggleMyDay: () => void
  onDelete: () => void
  onOpenPhoto: (i: number) => void
}) {
  const [picker, setPicker] = useState<{ kind: PickerKind; rect: DOMRect } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const completionRef = useRef<CompletionHandle>(null)

  /* 两个文本框走本地草稿，失焦才提交。理由见 useDraft 的注释。
   * hooks 必须在任何 return 之前调 —— 下面有个 `if (!item) return`，
   * 所以这里用 `item?.` 兜住 null，不能挪到那之后。 */
  const title = useDraft(item?.text ?? '', v => onPatch({ text: v }, '修改标题'))
  const note = useDraft(item?.note ?? '', v => onPatch({ note: v }, '修改备注'))

  if (!item) {
    return (
      <section className="detailpane">
        <div className="detail-empty">
          选中一条事项查看详情
          <br /><span style={{ fontSize: 12 }}>三类共用同一套详情组件，只是槽位不同</span>
        </div>
      </section>
    )
  }

  const done = item.status === 'DONE'
  const isNote = !closable(item.type)
  const open = (kind: PickerKind) => (e: React.MouseEvent) =>
    setPicker({ kind, rect: e.currentTarget.getBoundingClientRect() })
  const close = () => setPicker(null)

  const setStep = (id: string, patch: { text?: string; done?: boolean }) =>
    onPatch({ steps: item.steps!.map(s => s.id === id ? { ...s, ...patch } : s) }, '修改步骤')

  const addStep = (text: string) => {
    const t = text.trim()
    if (!t) return
    onPatch({ steps: [...(item.steps ?? []), { id: `s${Date.now()}`, text: t, done: false }] }, '添加步骤')
  }

  return (
    <section className="detailpane" aria-label="详情">
      <div key={`detail-scroll-${item.id}`} className="detail-scroll motion-detail-enter">

        {/* ── 标题 + 步骤 ── */}
        <div className="card">
          <div className={`detail-title${done ? ' done' : ''}`}>
            {!isNote && (
              <CompletionButton key={item.id} ref={completionRef} done={done} onToggle={onToggle} />
            )}
            <textarea
              value={title.value}
              rows={Math.max(1, Math.ceil(title.value.length / 26))}
              onFocus={title.onFocus}
              onChange={e => title.onChange(e.target.value)}
              onBlur={title.onBlur}
              onKeyDown={e => {
                // 回车提交、Esc 放弃 —— 标题是单行语义，别让它变成多行编辑器
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur() }
                if (e.key === 'Escape') { title.onChange(item.text); e.currentTarget.blur() }
              }}
              aria-label="标题"
            />
          </div>

          {item.type === 'WORK_TASK' && (
            <>
              {(item.steps ?? []).map(s => (
                <div key={s.id} className={`step-row${s.done ? ' done' : ''}`}>
                  <button className={`step-box${s.done ? ' on' : ''}`}
                    onClick={() => setStep(s.id, { done: !s.done })}
                    aria-label={s.done ? '取消完成' : '完成这一步'}>
                    <IconCheck />
                  </button>
                  <span>{s.text}</span>
                </div>
              ))}
              <div className="step-row">
                <span className="step-box add" aria-hidden="true" />
                <input
                  placeholder="添加步骤"
                  onKeyDown={e => {
                    if (e.key === 'Enter') { addStep(e.currentTarget.value); e.currentTarget.value = '' }
                  }}
                  aria-label="添加步骤"
                />
              </div>
            </>
          )}
        </div>

        {/* ── 属性 ── */}
        <div className="card">
          {!isNote && (
            <div className="card-row">
              <span className="k">状态</span>
              <span className="v segment">
                {(['OPEN', 'FOLLOW_UP', 'DONE'] as CanonicalStatus[]).map(s => (
                  <button key={s} aria-pressed={item.status === s} onClick={() => { completionRef.current?.cancelPending(); onStatus(s) }}>
                    {STATUS_LABEL[s]}
                  </button>
                ))}
              </span>
            </div>
          )}

          {!isNote && (
            <button className="card-row" onClick={onToggleMyDay}>
              <span className="k">我的一天</span>
              <span className={`v${isInMyDay(item) ? '' : ' placeholder'}`}>
                {isInMyDay(item) ? '已加入 · 点此移出' : '加到我的一天'}
              </span>
            </button>
          )}

          {item.type === 'SITE_ISSUE' && (
            <>
              <div className="card-row">
                <span className="k">分类</span>
                <span className="v segment">
                  {ISSUE_CATEGORIES.map(c => (
                    <button key={c} aria-pressed={item.category === c}
                      onClick={() => onPatch({ category: c as IssueCategory }, '修改分类')}>{c}</button>
                  ))}
                </span>
              </div>
              <div className="card-row">
                <span className="k">严重度</span>
                <span className="v segment">
                  {(['high', 'mid', 'low'] as Severity[]).map(s => (
                    <button key={s} aria-pressed={item.severity === s}
                      onClick={() => onPatch({ severity: s }, '修改严重度')}>
                      <span className={`sev-dot ${s}`} style={{ display: 'inline-block', marginRight: 5 }} />
                      {SEVERITY_LABEL[s]}
                    </button>
                  ))}
                </span>
              </div>
            </>
          )}

          {!isNote && (
            <>
              <button className="card-row" onClick={open('due')}>
                <span className="k">截止</span>
                <span className={`v${item.dueAt ? '' : ' placeholder'}`}>{dueLabel(item.dueAt)}</span>
              </button>

              <button className="card-row" onClick={open('remind')}>
                <span className="k">提醒</span>
                <span className={`v${item.remindAt ? '' : ' placeholder'}`}>{remindLabel(item.remindAt)}</span>
              </button>

              <div className="card-row">
                <span className="k">优先级</span>
                <span className="v segment">
                  <button aria-pressed={item.priority !== 'high'}
                    onClick={() => onPatch({ priority: 'normal' }, '修改优先级')}>普通</button>
                  <button aria-pressed={item.priority === 'high'}
                    onClick={() => onPatch({ priority: 'high' }, '修改优先级')}>⚑ 高</button>
                </span>
              </div>
            </>
          )}

          {item.type === 'WORK_TASK' && (
            <button className="card-row" onClick={open('repeat')}>
              <span className="k">重复</span>
              <span className={`v${item.repeat ? '' : ' placeholder'}`}>
                {item.repeat ? repeatLabel(item.repeat) : '不重复'}
              </span>
            </button>
          )}

          {isNote && (
            <div className="card-row">
              <span className="k">日期</span>
              <span className="v num">{item.businessDate.replace(/-/g, '/')}</span>
            </div>
          )}

          <div className="card-row" style={{ alignItems: 'flex-start' }}>
            <span className="k" style={{ paddingTop: 6 }}>备注</span>
            <textarea className="note-area" value={note.value}
              placeholder="添加备注"
              onFocus={note.onFocus}
              onChange={e => note.onChange(e.target.value)}
              onBlur={note.onBlur} />
          </div>
        </div>

        {/* ── 照片 ── */}
        {item.photos.length > 0 && (
          <div className="card">
            <div className="card-row" style={{ borderBottom: 0, paddingBottom: 0 }}>
              <span className="k">照片</span>
              <span className="v num" style={{ color: 'var(--text-3)', fontSize: 'var(--fs-xs)' }}>
                {item.photos.length} 张
              </span>
            </div>
            <div className="photo-grid">
              {item.photos.map((refPath, i) => (
                <button key={i} className="thumb photo-thumb-button" aria-label={`查看第 ${i + 1} 张照片`}
                  onClick={() => onOpenPhoto(i)}>
                  <PhotoThumb key={`${item.id}:${refPath}:${i}`} itemId={item.id} refPath={refPath} index={i} alt={`第 ${i + 1} 张照片`} />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── 时间线 ── */}
        <div className="card">
          {[...item.timeline].reverse().slice(0, 6).map(t => (
            <div key={t.id} className="timeline-entry">
              <time>{stamp(t.atMs)}</time>
              <span>{t.content}</span>
            </div>
          ))}
        </div>
      </div>

      <div key={`detail-foot-${item.id}`} className="detail-foot motion-detail-enter motion-detail-foot">
        <span className="num">创建于 {stamp(item.createdAtMs)}</span>
        <button className="danger" onClick={() => setConfirming(true)} aria-label="删除">🗑 删除</button>
      </div>

      {picker?.kind === 'due' && (
        <Popover anchor={picker.rect} onClose={close}>
          <DatePicker
            value={item.dueAt}
            onPick={d => { onPatch({ dueAt: d }, '修改截止'); close() }}
            onClear={() => { onPatch({ dueAt: null }, '清除截止'); close() }}
          />
        </Popover>
      )}

      {picker?.kind === 'repeat' && (
        <Popover anchor={picker.rect} onClose={close}>
          <RepeatPicker
            value={item.repeat}
            onPick={r => { onPatch({ repeat: r }, '修改重复'); close() }}
          />
        </Popover>
      )}

      {picker?.kind === 'remind' && (
        <Popover anchor={picker.rect} onClose={close}>
          <RemindPicker
            value={item.remindAt}
            onPick={iso => { onPatch({ remindAt: iso }, '修改提醒'); close() }}
            onClear={() => { onPatch({ remindAt: null }, '清除提醒'); close() }}
          />
        </Popover>
      )}

      {confirming && (
        <ConfirmDialog
          title="删除这一条？"
          body="删除不可撤销，会同时从手机端移除。闭环则随时可以撤销——如果只是做完了，用圆圈就行。"
          onConfirm={() => { setConfirming(false); onDelete() }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  )
}
