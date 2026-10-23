import { useCallback, useEffect, useRef, useState } from 'react'
import type { CanonicalStatus, Item, IssueCategory, ItemDomain, Severity } from '../types'
import type { ItemPatch } from '@core/domain/item.ts'
import { businessDateTimeParts, reminderExpired } from '../lib/business-date'
import { ISSUE_CATEGORIES, SEVERITY_LABEL, STATUS_LABEL, TYPE_LABEL, closable } from '../types'
import { DOMAIN_LABEL, delayOf, doneWord, md, repeatLabel, type DelayRecord } from '../lib/item'
import { addDays, dayLabel, stampLabel, today } from '../lib/date'
import { Icon } from './icons'
import { Steps } from './Steps'
import { CompletionButton, type CompletionHandle } from './CompletionButton'
import { Popover, ConfirmDialog } from './Popover'
import { DatePanel, RepeatPicker, dueLabel } from './pickers'
import { ProjectPicker } from '../projects/ProjectPicker'
import { ItemNoteLinks } from '../notes/split'
import { useProjectsData } from '../projects/queries'
import { PhotoThumb } from './PhotoImage'
import { isComposing } from '../lib/ime'

import { dateName, whenLabel } from '../lib/date'
import { changeClock, reminderClock, reminderException, dateDraft, dateEditContext, reminderParts, type DateDraft, type DateEditContext } from '../lib/date-model'
type PickerKind = 'due' | 'repeat' | 'plan' | ChoiceKind
/** 点值弹出的单选属性（1.4.4 B4：替代原来摊开的五组分段控件） */
type ChoiceKind = 'status' | 'category' | 'severity' | 'priority' | 'domain'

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
  item, onPatch, onToggle, onStatus, onPlanDate, onDateCommit, onDateWarning, onDateEditing, onDomain, onDelay, onDelete, onOpenPhoto, onClose, onMenu, menuOpen = false, drafts, delays = [],
  unanswered = false,
}: {
  item: Item | null
  onPatch: (patch: ItemPatch, label: string, options?: { acceptNoChange?: boolean }) => Promise<boolean>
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
  /** 复用 App 的行菜单动作及 Esc 栈，不在详情另建业务动作。 */
  onMenu?: (anchor: HTMLButtonElement) => void
  menuOpen?: boolean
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
      {/* 顶条不参与 remount：面包屑与操作按钮不随条目切换重挂。 */}
      <div className="detail-head">
        {/* 收起按钮放到详情头最左，换成「收起面板」图标——不再是第二个 ×，也不和系统最小化 / 关闭挤在一起 */}
        <button type="button" className="ib detail-close" onClick={onClose} aria-label="收起详情" title="收起详情（Esc）"><Icon name="panelR" size="s" /></button>
        <span className="crumb">{DOMAIN_LABEL[item.domain ?? 'work']} · {TYPE_LABEL[item.type]}</span>
        <div className="detail-head-actions">
          {onMenu && <button type="button" className="ib detail-more" onClick={e => onMenu(e.currentTarget)}
            aria-label="详情更多操作" title="更多操作" aria-haspopup="menu" aria-expanded={menuOpen}><Icon name="more" size="s" /></button>}
        </div>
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
  onPatch: (patch: ItemPatch, label: string, options?: { acceptNoChange?: boolean }) => Promise<boolean>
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
    onDateEditing?.(kind === 'plan' || kind === 'due' ? item.id : null)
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
        {!isNote && <Steps steps={item.steps} onPatch={onPatch} owner={drafts} itemId={item.id} />}
        {/* ── 属性（1.4.4 B4，N01/N09）：「标签 + 值」两列，不画分隔线；
             点值弹出选择，不再摊开分段控件。提醒和例外是「哪天做」下面的一行小字。 ── */}
        <div className={`props${isNote ? '' : ' after-steps'}`}>
          {!isNote && (
            <PropRow label="状态" value={statusText(item)} kind="status" picker={picker} onOpen={open} />
          )}

          {item.type === 'SITE_ISSUE' && (
            <>
              <PropRow label="分类" value={item.category ?? '未分类'} mute={!item.category} kind="category" picker={picker} onOpen={open} />
              <PropRow label="严重度" title="仅保存在电脑端" kind="severity" picker={picker} onOpen={open}
                value={item.severity ? SEVERITY_LABEL[item.severity] : '未设'} mute={!item.severity}
                lead={item.severity ? <span className={`sev-dot ${item.severity}`} /> : undefined} />
            </>
          )}

          {!isNote && (
            <div className="pr">
              <span className="k">哪天做</span>
              <div className="pv">
                <button type="button" className={`pv-b${item.myDayDate ? '' : ' mute'}${picker?.kind === 'plan' ? ' open' : ''}`} onClick={open('plan')}
                  aria-haspopup="dialog" aria-expanded={picker?.kind === 'plan'}
                  aria-label={`哪天做：${item.myDayDate ? `${item.myDayDate === today() ? '今天 ' : item.myDayDate === addDays(today(), 1) ? '明天 ' : ''}${dateName(item.myDayDate)}` : '以后再说'}${item.remindAt && !exception ? `，${reminderClock(item.remindAt)} 提醒` : ''}，点开修改`}>
                  {whenLabel(item.myDayDate)}
                </button>
                {((item.remindAt && !exception) || unanswered) && (
                  <small className="pr-sub">
                    {item.remindAt && !exception && <><span className="pr-rem">{reminderClock(item.remindAt)}</span> 提醒</>}
                    {item.remindAt && !exception && unanswered && '，'}
                    {unanswered && <span className="mark-unans">提醒没回应</span>}
                  </small>
                )}
                {exception && rp && (
                  <small className="pr-x" role="status">
                    {exception === 'off-plan' ? `提醒在 ${dayLabel(rp.date)} ${reminderClock(item.remindAt)}，不在这天。` : `有提醒：${dayLabel(rp.date)} ${reminderClock(item.remindAt)}，还没定哪天做。`}
                    <button type="button" className="pr-act" onClick={alignException}>{exception === 'off-plan' ? '对齐到这天' : `就定在 ${md(rp.date)}`}</button>
                  </small>
                )}
              </div>
            </div>
          )}

          {!isNote && (
            <div className="pr">
              <span className="k">截止日</span>
              <div className="pv">
                <button type="button" className={`pv-b${item.dueAt ? '' : ' mute'}${item.dueAt && item.dueAt < today() ? ' red' : ''}${picker?.kind === 'due' ? ' open' : ''}`}
                  onClick={open('due')} aria-haspopup="dialog" aria-expanded={picker?.kind === 'due'}
                  aria-label={`截止日：${item.dueAt ? dueLabel(item.dueAt) : '未设'}，点开修改`}>
                  {item.dueAt ? dueLabel(item.dueAt) : '添加截止日'}
                </button>
                {earlier && <small className="date-earlier">早于哪天做</small>}
              </div>
            </div>
          )}

          {isNote && (
            <div className="pr">
              <span className="k">记录日期</span>
              <div className="pv"><span className="pv-t num">{dayLabel(item.businessDate)}</span></div>
            </div>
          )}

          {!isNote && (
            <PropRow label="优先级" value={item.priority === 'high' ? '高' : '普通'} kind="priority" picker={picker} onOpen={open} />
          )}

          {item.type === 'WORK_TASK' && (
            <PropRow label="重复" value={item.repeat ? repeatLabel(item.repeat) : '不重复'} mute={!item.repeat} kind="repeat" picker={picker} onOpen={open} />
          )}

          <ProjectField itemId={item.id} />
          {/* 归属：问题锁死在工程——`items.setDomain` 在 domain 层就拒掉，
              界面上不给假入口，旁边写明为什么 */}
          {item.type === 'SITE_ISSUE' ? (
            <div className="pr">
              <span className="k">归属</span>
              <div className="pv"><span className="pv-t">工程</span><small>问题一律归工程</small></div>
            </div>
          ) : (
            <PropRow label="归属" value={DOMAIN_LABEL[item.domain ?? 'work']} kind="domain" picker={picker} onOpen={open} />
          )}
        </div>

        {/* 1.7：来自哪篇笔记、相关笔记（W3-拆出与关联填充；未接入时不渲染） */}
        <ItemNoteLinks itemId={item.id} />

        {item.photos.length > 0 && (
          <section className="dsec">
            <h4>照片<small className="num">· {item.photos.length}</small></h4>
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
        {/* 1.4.4 B4（N01/N09 .dfoot）：灰色垃圾桶图标，悬停才显出赭红；确认框里的删除才是红底 */}
        <button type="button" className="ib detail-del" onClick={() => setConfirming(true)} aria-label="删除" title="删除"><Icon name="trash" size="s" /></button>
      </div>

      {(picker?.kind === 'due' || picker?.kind === 'plan') && (
        <Popover anchor={picker.anchor} width={288} className="dp-pop" onClose={close} onOutside={false}>
          <DatePanel key={item.id} item={item} initialMode={picker.kind} onCommit={commit} onCancel={close} />
        </Popover>
      )}

      {picker?.kind === 'repeat' && (
        <Popover anchor={picker.anchor} onClose={close} width={224} className="prop-pop">
          <RepeatPicker
            value={item.repeat}
            onPick={r => { onPatch({ repeat: r }, '修改重复'); close() }}
          />
        </Popover>
      )}

      {picker && isChoice(picker.kind) && (
        <Popover anchor={picker.anchor} onClose={close} width={200} className="prop-pop">
          {picker.kind === 'status' && (
            <ChoiceList label="状态" value={item.status} onPick={s => { close(); completionRef.current?.cancelPending(); onStatus(s) }}
              options={(['OPEN', 'FOLLOW_UP', 'DONE'] as CanonicalStatus[]).map(s => ({ value: s, label: s === 'DONE' ? `已${doneWord(item.type)}` : STATUS_LABEL[s] }))} />
          )}
          {picker.kind === 'category' && (
            <ChoiceList label="分类" value={item.category} onPick={c => { close(); void onPatch({ category: c as IssueCategory }, '修改分类') }}
              options={ISSUE_CATEGORIES.map(c => ({ value: c, label: c }))} />
          )}
          {picker.kind === 'severity' && (
            <ChoiceList label="严重度" value={item.severity} onPick={s => { close(); void onPatch({ severity: s }, '修改严重度') }}
              options={(['high', 'mid', 'low'] as Severity[]).map(s => ({ value: s, label: SEVERITY_LABEL[s], lead: <span className={`sev-dot ${s}`} /> }))} />
          )}
          {picker.kind === 'priority' && (
            <ChoiceList label="优先级" value={item.priority === 'high' ? 'high' : 'normal'} onPick={p => { close(); void onPatch({ priority: p }, '修改优先级') }}
              options={[{ value: 'normal' as const, label: '普通' }, { value: 'high' as const, label: '高' }]} />
          )}
          {picker.kind === 'domain' && (
            <ChoiceList label="归属" value={item.domain ?? 'work'} onPick={d => { close(); onDomain(d) }}
              options={(['work', 'daily'] as ItemDomain[]).map(d => ({ value: d, label: DOMAIN_LABEL[d] }))} />
          )}
        </Popover>
      )}

      {confirming && (
        <ConfirmDialog
          title="删除这一条？"
          body="删除后无法撤销，手机端也会同步删除。"
          onConfirm={() => { setConfirming(false); onDelete() }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  )
}

function ProjectField({ itemId }: { itemId: string }) {
  const projects = useProjectsData()
  return projects?.enabled ? <div className="pr"><span className="k">工程</span><ProjectPicker itemId={itemId} /></div> : null
}

const CHOICE_KINDS: readonly PickerKind[] = ['status', 'category', 'severity', 'priority', 'domain']
const isChoice = (kind: PickerKind): kind is ChoiceKind => CHOICE_KINDS.includes(kind)

function statusText(item: Item): string {
  return item.status === 'DONE' ? `已${doneWord(item.type)}` : STATUS_LABEL[item.status as CanonicalStatus] ?? item.status
}

/** 一行属性：左标签、右边是可点的值（点开弹出选择）。 */
function PropRow({ label, value, kind, picker, onOpen, mute = false, lead, title }: {
  label: string
  value: string
  kind: PickerKind
  picker: { kind: PickerKind } | null
  onOpen: (kind: PickerKind) => (e: React.MouseEvent) => void
  mute?: boolean
  lead?: React.ReactNode
  title?: string
}) {
  const on = picker?.kind === kind
  return (
    <div className="pr">
      <span className="k" title={title}>{label}</span>
      <div className="pv">
        <button type="button" className={`pv-b${mute ? ' mute' : ''}${on ? ' open' : ''}`} onClick={onOpen(kind)}
          aria-haspopup="dialog" aria-expanded={on} aria-label={`${label}：${value}，点开修改`}>
          {lead}{value}
        </button>
      </div>
    </div>
  )
}

/** 属性值的单选列表：当前值打勾、打开时焦点落在当前值上，↑↓ 在选项间移动。 */
function ChoiceList<T extends string>({ label, value, options, onPick }: {
  label: string
  value: T | undefined
  options: { value: T; label: string; lead?: React.ReactNode }[]
  onPick: (v: T) => void
}) {
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    e.preventDefault()
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1
      : (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }
  const hasValue = options.some(o => o.value === value)
  return (
    <div className="picker-list choice-list" role="group" aria-label={`${label}选项`} onKeyDown={move}>
      {options.map((o, i) => {
        const on = o.value === value
        return (
          <button type="button" key={o.value} aria-pressed={on} data-autofocus={on || (!hasValue && i === 0) ? '' : undefined}
            onClick={() => onPick(o.value)}>
            <span>{o.lead}{o.label}</span>
            {on && <Icon name="check" size="xs" className="tick" />}
          </button>
        )
      })}
    </div>
  )
}
