import { useCallback, useEffect, useRef, useState } from 'react'
import type { CanonicalStatus, Item, IssueCategory, ItemDomain, Severity } from '../types'
import type { ItemPatch } from '@core/domain/item.ts'
import { businessDateTimeParts, reminderExpired } from '@core/domain/date.ts'
import { ISSUE_CATEGORIES, SEVERITY_LABEL, STATUS_LABEL, TYPE_LABEL, closable } from '../types'
import { DOMAIN_LABEL, delayOf, doneWord, md, repeatLabel, type DelayRecord } from '../lib/item'
import { addDays, dayLabel, stampLabel, today } from '../lib/date'
import { Icon, IconCheck } from './icons'
import { CompletionButton, type CompletionHandle } from './CompletionButton'
import { Popover, ConfirmDialog } from './Popover'
import { DatePanel, RepeatPicker, dueLabel } from './pickers'
import { PhotoThumb } from './PhotoImage'
import { isComposing } from '../lib/ime'

import { dateName, whenLabel } from '../lib/date'
import { changeClock, reminderClock, reminderException, dateDraft, dateEditContext, reminderParts, type DateDraft, type DateEditContext } from '../lib/date-model'
type PickerKind = 'due' | 'repeat' | 'plan'

/** 时间戳统一写成 `9/29 19:45`，跨年带年份（修复单 6-1） */
const stamp = (ms: number): string => {
  const p = businessDateTimeParts(ms)
  return stampLabel(p.date, p.hour, p.minute)
}

/**
 * 文本框的本地草稿 —— **不要逐键写库**。
 *
 * 原型里这两个 textarea 是 `onChange` 直接 `onPatch(...)`。假 API 下那是免费的；
 * 接真 RPC 之后，**每敲一个字** = 一次写库 ＋ 一条 edit_log ＋ 一次广播 ＋ 一次全量重拉。
 * （`docs/architecture/01-架构-进程分工与传输壳.md` §3.4 点名的地雷。）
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
 *
 * ## 失败草稿（R1）
 *
 * 提交是异步的，失败时外部值会被乐观回滚打回原样。
 * 若草稿只活在组件 state 里，回滚那一刻 `external` 一变、
 * 「跟随外部值」的 effect 就把用户敲的字盖掉了——输入直接丢。
 *
 * 所以多一层**会话级草稿存档**：`store` 按 `事项id:字段` 存着
 * 「提交过但没成功」的内容。提交失败→留在存档里，界面不回退；
 * 下次失焦提交成功、或用户按 Esc 明确放弃，才清掉。
 * 存档在 App 层、按 id 隔离——切条目、关详情、换页面都不会串也不会丢。
 *
 * ## 提交代次（B1）
 *
 * 同一个字段可以有几笔提交同时在路上（改完失焦、再改再失焦；或卸载时交出一笔、重开又交一笔）。
 * 所以存档只认**最新一笔**的结果：
 *   · 最新一笔成功才清档；旧的成功回来时，之后已经有新提交，不许动存档；
 *   · 最新一笔失败，确保它的内容留在存档里；
 *   · 有提交在路上时，「没改字的失焦」和 Esc 都不清档——显示值等于乐观值，
 *     不等于权威保存成功，那一笔还可能失败。
 * 代次账本挂在存档对象上（WeakMap），和存档同寿命，组件卸载再重开也认得出旧提交。
 */
export type DraftStore = Map<string, string>

type DraftLedger = { latest: number; inflight: number }
const LEDGERS = new WeakMap<DraftStore, Map<string, DraftLedger>>()
function ledgerOf(store: DraftStore, key: string): DraftLedger {
  let byKey = LEDGERS.get(store)
  if (!byKey) { byKey = new Map(); LEDGERS.set(store, byKey) }
  let l = byKey.get(key)
  if (!l) { l = { latest: 0, inflight: 0 }; byKey.set(key, l) }
  return l
}

/** 先存档再提交；结果回来时只有最新一笔有权动存档。 */
function submitDraft(store: DraftStore, key: string, v: string, commit: (v: string) => Promise<boolean>): void {
  const l = ledgerOf(store, key)
  const gen = ++l.latest
  l.inflight++
  store.set(key, v)
  let result: Promise<boolean>
  try { result = Promise.resolve(commit(v)) } catch { result = Promise.resolve(false) }
  void result
    .then(ok => ok !== false, () => false)
    .then(ok => {
      l.inflight--
      if (gen !== l.latest) return
      if (ok) store.delete(key)
      else store.set(key, v)
    })
}

function useDraft(
  external: string, storeKey: string, store: DraftStore,
  commit: (v: string) => Promise<boolean>,
) {
  /* 初始值：存档里的失败草稿优先于外部值——这条上次没存进去。 */
  const [draft, setDraft] = useState(() => store.get(storeKey) ?? external)
  const editing = useRef(false)
  /* Esc 取消标记：先记在 ref 里，随后的 blur 读到它就知道「这次失焦不许提交」。 */
  const cancelled = useRef(false)
  /* 卸载兜底要拿到最后一帧的值——cleanup 闭包捕获的是注册那次 render 的
   * draft/external，不是卸载前的。ref 在 effect 里跟着 render 走才拿得到
   * 最新值（渲染期写 ref 会被 react-compiler lint 拦下）。 */
  const latest = useRef({ draft, external, commit })
  useEffect(() => { latest.current = { draft, external, commit } })

  /* 跟随外部值的两个前提：没在编辑 **且** 没有失败草稿在等重试。
   * 后者正是「回滚不吞字」的关键——存档里有稿时旧值不许盖上来。 */
  useEffect(() => {
    if (!editing.current && !store.has(storeKey)) setDraft(external)
  }, [external, store, storeKey])

  /* 详情整个被关掉（切页/清空选中）时 onBlur 不会跑。
   * 编辑中且有改动就交出去；**先存档再提交**——若失败，回滚带来的
   * external 变化会走上面那个 effect，那时存档里已有稿，不会被盖掉。 */
  useEffect(() => () => {
    const { draft: d, external: ext, commit: c } = latest.current
    const v = d.trim()
    if (cancelled.current || !editing.current || v === ext.trim()) return
    submitDraft(store, storeKey, v, c)
  }, [store, storeKey])

  /* Esc 取消：放弃这次编辑（连带放弃上次失败留下的草稿），**不提交**。
   * 取消只改本地状态；随后的 blur 走 cancelled 分支，不会误当成提交。
   * 已经交出去、还在路上的那一笔不属于「这次编辑」，它的存档不清。 */
  const cancel = () => {
    cancelled.current = true
    editing.current = false
    if (ledgerOf(store, storeKey).inflight === 0) store.delete(storeKey)
    setDraft(external)
  }

  return {
    value: draft,
    /** 存档里有失败草稿在等重试——给界面一个「未保存」标记用 */
    pending: store.has(storeKey),
    cancel,
    onFocus: () => { editing.current = true },
    onChange: (v: string) => setDraft(v),
    onBlur: () => {
      editing.current = false
      if (cancelled.current) { cancelled.current = false; setDraft(external); return }
      const v = draft.trim()
      // 没变就不写。不判这一条的话，点进点出都会产生一条 edit_log
      // 有提交在路上时，和乐观值相等不代表已保存——存档留给那一笔的结果处理
      if (v === external.trim()) {
        if (ledgerOf(store, storeKey).inflight === 0) { store.delete(storeKey); setDraft(external) }
        return
      }
      /* 先存档再提交：失败时存档留着，回滚的旧值盖不掉界面上的草稿；
       * 成功才清档，权威值随后经 external 回来（内容相同，无感）。 */
      submitDraft(store, storeKey, v, commit)
    },
  }
}

export function DetailPane({
  item, onPatch, onToggle, onStatus, onPlanDate, onDateCommit, onDateWarning, onDateEditing, onDomain, onDelay, onDelete, onOpenPhoto, onClose, drafts, delays = [],
  unanswered = false,
}: {
  item: Item | null
  onPatch: (patch: ItemPatch, label: string) => Promise<boolean>
  onToggle: () => void
  onStatus: (s: CanonicalStatus) => void
  /** 改安排日；null = 不安排 */
  onDateCommit?: (draft: DateDraft, original: DateEditContext) => Promise<boolean>
  onDateWarning?: (message: string) => void
  onDateEditing?: (id: string | null) => void
  onPlanDate: (d: string | null) => void
  onDomain: (d: ItemDomain) => void
  /** 截止日往后改或清空 → 走延期弹窗（§3.5）。不传 = 本地不拦（远程页没有延期记录）。 */
  onDelay?: (newDue: string | null) => void
  onDelete: () => void
  onOpenPhoto: (i: number) => void
  onClose: () => void
  /** 失败草稿存档（会话级，按 `id:字段` 隔离）。归 App 持有——
   *  关掉详情、切条目都不该把它弄丢。 */
  drafts: DraftStore
  /** 这条的延期记录（新→旧序），来自 `items.delays` */
  delays?: { atMs: number; rec: DelayRecord }[]
  /** 「提醒没回应」标记（批次 6）：提醒行尾挂琥珀小字 */
  unanswered?: boolean
}) {
  /* 无选中时整块不渲染——M1 之后详情栏跟随选中态，不再常驻占位。 */
  if (!item) return null

  return (
    <section className="detailpane" aria-label="详情">
      {/* 顶条不参与 remount：类型标签 + 关闭按钮是稳定的，不该跟着切换动一次。 */}
      <div className="detail-head">
        {/* 面包屑（v4 §5.5：这条带子本身就是拖动区）：<b>归属</b> › 类型 */}
        <span className="crumb"><b>{DOMAIN_LABEL[item.domain ?? 'work']}</b><Icon name="chev" size="xs" />{TYPE_LABEL[item.type]}</span>
        <button className="ib detail-close" onClick={onClose} aria-label="关闭详情" title="关闭详情（Esc）"><Icon name="panelR" size="s" /></button>
      </div>
      {/* key=item.id：换一条就重挂整棵子树——
          草稿、弹层、确认框全部按条目归零，物理上杜绝「上一条的草稿写进这一条」。 */}
      <DetailItem
        key={item.id}
        item={item}
        onPatch={onPatch}
        onToggle={onToggle}
        onStatus={onStatus}
        onPlanDate={onPlanDate}
        onDateCommit={onDateCommit}
        onDateWarning={onDateWarning}
        onDateEditing={onDateEditing}
        onDomain={onDomain}
        onDelay={onDelay}
        onDelete={onDelete}
        onOpenPhoto={onOpenPhoto}
        drafts={drafts}
        delays={delays}
        unanswered={unanswered}
      />
    </section>
  )
}

/** 延期记录的时间尾巴：`今天 17:40 写的`。 */
function delayWhen(atMs: number): string {
  const p = businessDateTimeParts(atMs)
  const hm = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
  const t = today()
  const day = p.date === t ? '今天' : p.date === addDays(t, -1) ? '昨天' : md(p.date)
  return `${day} ${hm} 写的`
}

/** 操作记录里 delay 条目的人话——content 是结构化 JSON，不原样摆。 */
function timelineText(action: string, content: string): string {
  if (action === 'note') {
    if (/^安排日改为 \d{4}-\d{2}-\d{2}$/.test(content)) return content.replace(/^安排日改为 /, '哪天做改为 ')
    if (content === '改为不安排') return '取消哪天做'
  }
  if (action !== 'delay') return content
  const r = delayOf(content)
  if (!r) return '延期'
  return `延期：截止日 ${md(r.fromDue)} → ${r.toDue ? md(r.toDue) : '不设截止日'}`
}

/** 详情主体：标题、细线属性行、无框小节、底栏。 */
function DetailItem({
  item, onPatch, onToggle, onStatus, onDateCommit, onDateWarning, onDateEditing, onDomain, onDelete, onOpenPhoto, drafts, delays,
  unanswered = false,
}: {
  item: Item
  onPatch: (patch: ItemPatch, label: string) => Promise<boolean>
  onToggle: () => void
  onStatus: (s: CanonicalStatus) => void
  onPlanDate: (d: string | null) => void
  onDateCommit?: (draft: DateDraft, original: DateEditContext) => Promise<boolean>
  onDateWarning?: (message: string) => void
  onDateEditing?: (id: string | null) => void
  onDomain: (d: ItemDomain) => void
  onDelay?: (newDue: string | null) => void
  onDelete: () => void
  onOpenPhoto: (i: number) => void
  drafts: DraftStore
  delays: { atMs: number; rec: DelayRecord }[]
  /** 「提醒没回应」标记（批次 6）：提醒行尾挂琥珀小字 */
  unanswered?: boolean
}) {
  const [picker, setPicker] = useState<{ kind: PickerKind; anchor: HTMLElement } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const completionRef = useRef<CompletionHandle>(null)

  /* 两个文本框走本地草稿，失焦（或整个详情卸载）才提交。理由见 useDraft 的注释。
   * 存档键 `id:字段`：A 的失败草稿绝不会写进 B，关详情再开还能找到。 */
  const title = useDraft(item.text, `${item.id}:text`, drafts,
    v => onPatch({ text: v }, '修改标题'))
  const note = useDraft(item.note ?? '', `${item.id}:note`, drafts,
    v => onPatch({ note: v }, '修改备注'))

  const done = item.status === 'DONE'
  const isNote = !closable(item.type)
  const open = (kind: PickerKind) => (e: React.MouseEvent) => {
    onDateEditing?.(kind === 'repeat' ? null : item.id)
    setPicker({ kind, anchor: e.currentTarget as HTMLElement })
  }
  const close = useCallback(() => { setPicker(null); onDateEditing?.(null) }, [onDateEditing])
  useEffect(() => () => onDateEditing?.(null), [onDateEditing])
  const exception = reminderException(dateDraft(item))
  const rp = reminderParts(item.remindAt)
  const earlier = !!item.dueAt && !!item.myDayDate && item.dueAt < item.myDayDate
  const commit = useCallback(async (draft: DateDraft, original: DateEditContext) => {
    if (!onDateCommit) throw new Error('日期提交未接入')
    const ok = await onDateCommit(draft, original)
    if (ok) close()
    return ok
  }, [onDateCommit, close])
  const alignException = useCallback(() => {
    if (!exception || !rp) return
    const draft = dateDraft(item)
    const edit = dateEditContext(item)
    edit.edited.add(exception === 'no-plan' ? 'planDate' : 'remindAt')
    if (exception === 'no-plan') {
      void commit({ ...draft, planDate: rp.date, preserveReminder: false }, edit)
      return
    }
    const aligned = changeClock(draft, reminderClock(item.remindAt))
    if (reminderExpired(aligned.remindAt, Date.now())) {
      onDateWarning?.('这个钟点已经过了，请在日期面板里改钟点或选不提醒')
      return
    }
    void commit(aligned, edit)
  }, [exception, rp, item, onDateWarning, commit])

  const setStep = (id: string, patch: { text?: string; done?: boolean }) =>
    onPatch({ steps: item.steps!.map(s => s.id === id ? { ...s, ...patch } : s) }, '修改步骤')

  const addStep = (text: string) => {
    const t = text.trim()
    if (!t) return
    onPatch({ steps: [...(item.steps ?? []), { id: `s${Date.now()}`, text: t, done: false }] }, '添加步骤')
  }

  /* 记录没有待办属性；其余事项保留原有的优先级、重复和日期操作。 */
  const hasMore = !isNote || item.type === 'WORK_TASK'

  return (
    <>
      <div className="detail-scroll motion-detail-enter">

        {/* ── 标题与主操作 ── */}
        <div className="detail-hero">
          <div className={`detail-title${done ? ' done' : ''}`}>
            {!isNote && (
              <CompletionButton ref={completionRef} done={done} onToggle={onToggle} word={doneWord(item.type)} />
            )}
            <textarea
              value={title.value}
              rows={1}
              onFocus={title.onFocus}
              onChange={e => title.onChange(e.target.value)}
              onBlur={title.onBlur}
              onKeyDown={e => {
                // 回车提交、Esc 放弃 —— 标题是单行语义，别让它变成多行编辑器。
                // **组词中的 Enter 是选字键**（isComposing），不许拿去提交。
                // stopPropagation：这个 Esc 已经被「放弃编辑」消费了，
                // 不能再冒到 App 去把关详情也顺手做了。
                if (e.key === 'Enter' && !e.shiftKey && !isComposing(e)) { e.preventDefault(); e.currentTarget.blur() }
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); title.cancel(); e.currentTarget.blur() }
              }}
              aria-label="标题"
            />
          </div>
        </div>
        {/* ── 属性：原有字段与操作均保留，按 v3 细线分行 ── */}
        <div className="props">
          {/* 归属：问题锁死在工程——`items.setDomain` 在 domain 层就拒掉，
              界面上不给假入口，旁边写明为什么 */}
          {item.type === 'SITE_ISSUE' ? (
            <div className="pr">
              <Icon name="layout" size="s" /><span className="k">归属</span>
              <span className="v">工程<span className="hint"> · 问题一律归工程</span></span>
            </div>
          ) : (
            <div className="pr">
              <Icon name="layout" size="s" /><span className="k">归属</span>
              <span className="v segment">
                {(['work', 'daily'] as ItemDomain[]).map(d => (
                  <button key={d} aria-pressed={(item.domain ?? 'work') === d}
                    onClick={() => onDomain(d)}>{DOMAIN_LABEL[d]}</button>
                ))}
              </span>
            </div>
          )}

          {!isNote && (
            <div className="pr">
              <Icon name="check" size="s" /><span className="k">状态</span>
              <span className="v segment">
                {(['OPEN', 'FOLLOW_UP', 'DONE'] as CanonicalStatus[]).map(s => (
                  <button key={s} aria-pressed={item.status === s} onClick={() => { completionRef.current?.cancelPending(); onStatus(s) }}>
                    {s === 'DONE' ? `已${doneWord(item.type)}` : STATUS_LABEL[s]}
                  </button>
                ))}
              </span>
            </div>
          )}

          {item.type === 'SITE_ISSUE' && (
            <>
              <div className="pr">
                <Icon name="all" size="s" /><span className="k">分类</span>
                <span className="v segment">
                  {ISSUE_CATEGORIES.map(c => (
                    <button key={c} aria-pressed={item.category === c}
                      onClick={() => onPatch({ category: c as IssueCategory }, '修改分类')}>{c}</button>
                  ))}
                </span>
              </div>
              <div className="pr">
                <Icon name="warn" size="s" /><span className="k" title="仅保存在电脑端">严重度</span>
                <span className="v segment">
                  {(['high', 'mid', 'low'] as Severity[]).map(s => (
                    <button key={s} aria-pressed={item.severity === s}
                      onClick={() => onPatch({ severity: s }, '修改严重度')}>
                      <span className={`sev-dot ${s}`} />
                      {SEVERITY_LABEL[s]}
                    </button>
                  ))}
                </span>
              </div>
            </>
          )}

          {!isNote && (
            <>
              <div className="prg">
                <button className={`pr${picker?.kind === 'plan' ? ' open' : ''}`} onClick={open('plan')}
                  aria-haspopup="dialog" aria-expanded={picker?.kind === 'plan'}
                  aria-label={`哪天做：${item.myDayDate ? `${item.myDayDate === today() ? '今天 ' : item.myDayDate === addDays(today(), 1) ? '明天 ' : ''}${dateName(item.myDayDate)}` : '以后再说'}${item.remindAt && !exception ? `，${reminderClock(item.remindAt)} 提醒` : ''}，点开修改`}>
                  <Icon name="sun" size="s" /><span className="k">哪天做</span>
                  <span className={`v${item.myDayDate ? '' : ' placeholder'}`}>{whenLabel(item.myDayDate)}
                    {item.remindAt && !exception && <span className="pr-rem"><Icon name="bell" size="xs" />{reminderClock(item.remindAt)}</span>}
                    {unanswered && <span className="mark-unans">提醒没回应</span>}
                  </span>
                </button>
                {exception && rp && <div className="pr-x" role="status"><Icon name="bell" size="xs" /><span>
                  {exception === 'off-plan' ? `提醒在 ${dayLabel(rp.date)} ${reminderClock(item.remindAt)}，不在这天。` : `有提醒：${dayLabel(rp.date)} ${reminderClock(item.remindAt)}，还没定哪天做。`}
                </span><button type="button" className="b sm" onClick={alignException}>{exception === 'off-plan' ? '对齐到这天' : `就定在 ${md(rp.date)}`}</button></div>}
              </div>
              {item.dueAt && <button className={`pr${picker?.kind === 'due' ? ' open' : ''}`} onClick={open('due')} aria-haspopup="dialog" aria-expanded={picker?.kind === 'due'}>
                <Icon name="due" size="s" /><span className="k">截止日</span>
                <span className={`v${earlier || item.dueAt <= today() ? ' red' : ''}`}>{dueLabel(item.dueAt)}{earlier && <span className="date-earlier">早于哪天做</span>}</span>
              </button>}
            </>
          )}

          {isNote && (
            <div className="pr">
              <Icon name="cal" size="s" /><span className="k">记录日期</span>
              <span className="v num">{dayLabel(item.businessDate)}</span>
            </div>
          )}
          {/* ── 其余属性原样保留 ── */}
          {hasMore && (
            <>
            {!isNote && (
              <div className="pr">
                <Icon name="flag" size="s" /><span className="k">优先级</span>
                <span className="v segment">
                  <button aria-pressed={item.priority !== 'high'}
                    onClick={() => onPatch({ priority: 'normal' }, '修改优先级')}>普通</button>
                  <button aria-pressed={item.priority === 'high'}
                    onClick={() => onPatch({ priority: 'high' }, '修改优先级')}><Icon name="flagF" size="xs" />高</button>
                </span>
              </div>
            )}

            {item.type === 'WORK_TASK' && (
              <button className="pr" onClick={open('repeat')}>
                <Icon name="repeat" size="s" /><span className="k">重复</span>
                <span className={`v${item.repeat ? '' : ' placeholder'}`}>
                  {item.repeat ? repeatLabel(item.repeat) : '不重复'}
                </span>
              </button>
            )}

            </>
          )}
        </div>

        <section className="dsec">
          <h4>备注{note.pending && <span className="draft-pending">未保存</span>}</h4>
          <textarea className="note-area" value={note.value}
            placeholder="添加备注"
            onFocus={note.onFocus}
            onChange={e => note.onChange(e.target.value)}
            /* Esc：放弃这次编辑并停在这一层——不穿透去关详情 */
            onKeyDown={e => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); note.cancel(); e.currentTarget.blur() }
            }}
            onBlur={note.onBlur} />
        </section>

        {item.type === 'WORK_TASK' && (
          <section className="dsec">
            <h4>步骤<small className="num">{(item.steps ?? []).filter(s => s.done).length}/{item.steps?.length ?? 0}</small></h4>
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
              <span className="step-add" aria-hidden="true"><Icon name="plus" size="xs" /></span>
              <input
                placeholder="添加步骤"
                onKeyDown={e => {
                  // 组词中的 Enter 是选字，不是「添加步骤」
                  if (e.key === 'Enter' && !isComposing(e)) { addStep(e.currentTarget.value); e.currentTarget.value = '' }
                }}
                aria-label="添加步骤"
              />
            </div>
          </section>
        )}

        {item.photos.length > 0 && (
          <section className="dsec">
            <h4>照片<small className="num">{item.photos.length} 张</small></h4>
            <div className="photo-grid">
              {item.photos.map((refPath, i) => (
                <button key={i} className="thumb photo-thumb-button" aria-label={`查看第 ${i + 1} 张照片`}
                  onClick={() => onOpenPhoto(i)}>
                  <PhotoThumb key={`${item.id}:${refPath}:${i}`} itemId={item.id} refPath={refPath} index={i} alt={`第 ${i + 1} 张照片`} />
                </button>
              ))}
            </div>
          </section>
        )}

        {/* ── 延期记录（§3.5）：延期说明只在这台电脑上，手机只看到新截止日。 ── */}
        {!isNote && delays.length > 0 && (
          <section className="dsec">
            <h4>延期记录<small className="num">{delays.length} 次</small></h4>
            {delays.map(d => (
              <div className="dly" key={d.atMs}>
                <b>截止日 {md(d.rec.fromDue)} → {d.rec.toDue ? md(d.rec.toDue) : '不设截止日'}</b>
                <span>{d.rec.reason}{d.rec.reason && d.rec.note ? '：' : ''}{d.rec.note}</span>
                <span />
                <span className="dly-at num">{delayWhen(d.atMs)}</span>
              </div>
            ))}
          </section>
        )}

        {/* ── 操作记录：默认收拢，审计信息不该日常占位。
             原生 details/summary 自带键盘开关与展开态，不必再造一套。
             m13：没有记录的详情不摆空标题。 ── */}
        {item.timeline.length > 0 && (
          <details className="dsec detail-log">
            <summary>操作记录</summary>
            {[...item.timeline].reverse().slice(0, 6).map(t => (
              <div key={t.id} className="timeline-entry">
                <time>{stamp(t.atMs)}</time>
                <span>{timelineText(t.action, t.content)}</span>
              </div>
            ))}
          </details>
        )}
      </div>

      <div className="detail-foot">
        <span className="detail-meta num">
          {isNote && <span>记录日期 {dayLabel(item.businessDate)}</span>}
          {!isNote && <span>创建于 {stamp(item.createdAtMs)}</span>}
        </span>
        {(title.pending || note.pending) && <span className="draft-pending">有未保存的修改</span>}
        {/* v3 .dp-foot：红色文字按钮（修复单 1-4、14-4） */}
        <button className="b ghost warn" onClick={() => setConfirming(true)} aria-label="删除"><Icon name="trash" size="xs" />删除</button>
      </div>

      {(picker?.kind === 'due' || picker?.kind === 'plan') && (
        <Popover anchor={picker.anchor} width={288} className="dp-pop" onClose={close} onOutside={false}>
          <DatePanel key={item.id} item={item} initialMode={picker.kind} onCommit={commit} onCancel={close} />
        </Popover>
      )}

      {picker?.kind === 'repeat' && (
        <Popover anchor={picker.anchor} onClose={close}>
          <RepeatPicker
            value={item.repeat}
            onPick={r => { onPatch({ repeat: r }, '修改重复'); close() }}
          />
        </Popover>
      )}

      {confirming && (
        <ConfirmDialog
          title="删除这一条？"
          body="删除后无法撤销，手机端也会同步删除。如果只是做完了，标记完成即可，之后随时可以撤销。"
          onConfirm={() => { setConfirming(false); onDelete() }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  )
}
