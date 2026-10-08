/* 随手记小窗（P1 批次 7）
 *
 * 照 v3 `#capture/*`：顶栏（记到 工程/日常）→ 输入框 → 类型一栏 → 按键提示；
 * Enter 识别成草稿，确认后才保存；整个过程主窗口不出现（窗口归 main 的 capture-service 管）。
 *
 * 键盘规矩（任务单 §3.3）：
 *   · 输入框 Enter 识别、Shift+Enter 换行、输入法选字中的 Enter 不算；
 *   · Alt+1～3 选类型（待办 / 问题 / 记录），选过的识别不改（typeManual）；
 *   · Esc 分层（r1，按 01-随手记 已定规则第 5 条）：点开的选择器先收（共享 Esc 栈）；
 *     草稿阶段 Esc = 返回修改，回到输入框，草稿改过的内容留着；输入阶段 Esc 才收起，字留着；
 *   · 草稿阶段 Enter 保存（焦点在按钮上时让按钮自己处理）。
 *   · 2b：同一个输入框在「写／问」之间切换。普通 Tab 切换模式；组词时 Tab 和 Enter
 *     不切换、不提交；焦点在按钮上时 Tab 走正常焦点顺序。问模式不提供截图。
 *
 * 状态三处都在：React 里（窗口只是 hide，不销毁）、meta 里（防抖存，失焦立刻存；重启后恢复）。
 * 保存成功才清空。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createClient } from '@core/client.ts'
import { typesForSide } from '@core/domain/item-types.ts'
import type { AiSettingsView } from '@core/service/ai-gateway.ts'
import type { Item } from '@core/types.ts'
import { captureAiAvailable, useCaptureAi } from './ai'
import { AskPanel } from './ask/AskPanel'
import type { AskHandle } from './ask/useAsk'
import { captureShotAvailable, useCaptureShot } from './shot'
import { createIpcTransport, hasBridge, onCaptureShow, openCaptureItem, reportCaptureHeight } from '../lib/ipc-transport'
import { rpcErrorText } from '../lib/errors'
import logoUrl from '../assets/eclipse-ring-32.svg'
import { applyTheme, resolveTheme, useSystemDark, type ThemePref } from '../lib/theme'
import { loadUiPrefs } from '../lib/ui-prefs'
import { pushEscape } from '../lib/esc-stack'
import { isComposing } from '../lib/ime'
import { planLabel } from '../lib/item'
import { whenLabel } from '../lib/date'
import { DatePicker, DatePanel, remindLabel } from '../components/pickers'
import { reminderClock } from '../lib/date-model'
import { dayLabel, md, today } from '../lib/date'
import { Icon } from '../components/icons'
import { ISSUE_CATEGORIES, TYPE_LABEL, type CanonicalType, type ItemDomain } from '../types'
import {
  EMPTY_STATE, TYPE_ORDER, canSwitchToAsk, draftKey, editRow, fieldEnterAction, newBatchId, initialSide, recognize, restoreState, retype, serializeState,
  shotControl, stateForSide, tabSwitchesCaptureMode, toDraftInput, mergeDraftRows, uniqueReasons,
  type CaptureMode, type CaptureState, type DefaultSide, type DraftRow, type RowEdit, type RowField, type Side,
} from './logic'

/** 窗口四周的透明出血——与 main capture-service 的 CAPTURE_BLEED、capture.css 的 body margin 同步改 */
const BLEED = 24
/** 边打边存的防抖 */
const SAVE_DEBOUNCE_MS = 300
/** 「已记下 N 条」停留多久再收起（任务单 §3.3「约 1 秒」） */
const DONE_HOLD_MS = 1000

const SIDE_TEXT: Record<ItemDomain, string> = { work: '工程', daily: '日常' }



export default function CaptureApp() {
  const client = useMemo(() => (hasBridge() ? createClient(createIpcTransport()) : null), [])
  const clientFor = useCallback((signal?: AbortSignal) => createClient(createIpcTransport(signal)), [])
  const [s, setS] = useState<CaptureState>(EMPTY_STATE)
  const [mode, setMode] = useState<CaptureMode>('write')
  const [askText, setAskText] = useState('')
  const [asking, setAsking] = useState(false)
  const askRef = useRef<AskHandle | null>(null)
  const modeRef = useRef<CaptureMode>('write')
  const [ready, setReady] = useState(false)
  /** 当前点开修改的那一格：哪一条、哪个字段 */
  const [editing, setEditing] = useState<{ row: number; field: RowField } | null>(null)
  /** 多条时点开修改的那一条 */
  const [expanded, setExpanded] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [focusSeq, setFocusSeq] = useState(0)
  const restoreInputFocus=useCallback(()=>setFocusSeq(n=>n+1),[])
  const [aiAvailable, setAiAvailable] = useState(false)
  const [shotAvailable, setShotAvailable] = useState(false)
  const [composing, setComposing] = useState(false)
  const [discarded, setDiscarded] = useState(false)
  const [ocrEditable, setOcrEditable] = useState(false)
  const ai = useCaptureAi(ready, aiAvailable, s, setS, composing)
  const shot = useCaptureShot(text => {
    ai.cancel(); setError(null); setDiscarded(false); setEditing(null); setExpanded(null)
    setOcrEditable(true)
    setS(cur => {
      const next = { ...cur, text: cur.text ? `${cur.text}\n${text}` : text, ai: undefined, edited: false }
      const rows = recognize(next.text, next, Date.now())
      return { ...next, rows, phase: rows.length ? 'draft' : 'input', rowsFor: draftKey(next), batchId: newBatchId() }
    })
  },restoreInputFocus)
  const shotRef = useRef(shot)
  useLayoutEffect(() => { shotRef.current = shot }, [shot])
  const [undoOp, setUndoOp] = useState<string | null>(null)
  const [undoMessage, setUndoMessage] = useState<string | null>(null)
  const [undoBusy, setUndoBusy] = useState(false)
  const doneTimer = useRef<number | null>(null)
  const undoHover = useRef(false)
  const undoFocus = useRef(false)
  const donePhase = useRef<'saved' | 'undoing' | 'result'>('saved')
  const confirmation = useRef<{ batchId: string; opId: string } | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  /* 事件回调里读最新状态用；提交后同步更新（渲染期间不碰 ref） */
  const stateRef = useRef(s)
  useLayoutEffect(() => { stateRef.current = s }, [s])

  /* ── 主题：跟主窗口偏好，每次弹出时读一次；「跟随系统」再随系统实时换 ── */
  const [themePref, setThemePref] = useState<ThemePref>('system')
  const systemDark = useSystemDark()
  useEffect(() => { applyTheme(resolveTheme(themePref, systemDark)) }, [themePref, systemDark])

  /** 读主窗口偏好 + 随手记设置：定主题，没手动选过边时按「默认记到」重算。 */
  const refreshContext = useCallback(async (): Promise<void> => {
    const [snap, settings, aiSettings] = await Promise.all([
      loadUiPrefs(),
      client?.request<{ defaultSide?: DefaultSide }>('capture.settings').catch(() => null) ?? null,
      client?.request<AiSettingsView>('ai.settings').catch(() => null) ?? null,
    ])
    setAiAvailable(captureAiAvailable(aiSettings))
    setShotAvailable(captureShotAvailable(aiSettings))
    if (snap.prefs.theme) setThemePref(snap.prefs.theme)
    const side = initialSide(settings?.defaultSide ?? 'follow', snap.prefs.domain)
    setS(cur => (cur.sideManual || cur.side === side ? cur : stateForSide(cur, side)))
  }, [client])

  /* ── 存盘：边打边存（防抖），失焦立刻存；内容没变不发 ── */
  const lastSaved = useRef<string | null>(null)
  const saveTimer = useRef<number | null>(null)
  /** 保存请求在路上：暂时不存暂存——暂存由保存事务在 main 里清，这边别和它抢（r2 F1） */
  const savingRef = useRef(false)
  const persistNow = useCallback((st: CaptureState): void => {
    if (saveTimer.current !== null) { window.clearTimeout(saveTimer.current); saveTimer.current = null }
    if (savingRef.current) return
    const raw = serializeState(st)
    if (raw === lastSaved.current || !client) return
    lastSaved.current = raw
    void client.request('capture.saveState', { state: raw }).catch(() => { lastSaved.current = null })
  }, [client])

  /* 首帧：拿上次没保存的字和草稿（重启后恢复），再读一次上下文 */
  useEffect(() => {
    let alive = true
    void (async () => {
      const raw = await client?.request<string | null>('capture.state').catch(() => null) ?? null
      const restored = restoreState(raw)
      if (!alive) return
      if (restored) {
        lastSaved.current = serializeState(restored)
        setS(restored)
      } else {
        lastSaved.current = serializeState(EMPTY_STATE)
      }
      await refreshContext()
      if (!alive) return
      setReady(true)
      setFocusSeq(n => n + 1)
    })()
    return () => { alive = false }
  }, [client, refreshContext])

  useEffect(() => {
    if (!ready) return
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => { saveTimer.current = null; persistNow(stateRef.current) }, SAVE_DEBOUNCE_MS)
  }, [s, ready, persistNow])

  useEffect(() => {
    const onBlur = (): void => { askRef.current?.cancel(); if (ready) persistNow(stateRef.current) }
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('blur', onBlur)
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    }
  }, [ready, persistNow])

  /* ── 每次被快捷键叫出来：重读主题/归属，焦点放进输入框 ── */
  useEffect(() => onCaptureShow(() => {
    void refreshContext().then(() => setFocusSeq(n => n + 1))
  }), [refreshContext])

  /* 截图恢复原生窗口后，和读回文字一样通过focusSeq定位原话末尾。 */
  useEffect(() => {
    let alive=true
    const off=window.api?.onCaptureShotFocus?.(()=>{
      if(alive&&!shotRef.current.reading&&inputRef.current?.isConnected)restoreInputFocus()
    })
    return ()=>{alive=false;off?.()}
  }, [restoreInputFocus])

  useEffect(() => {
    if (focusSeq === 0 || shotRef.current.reading) return
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
    if (window.api?.reportCaptureShotFocus) window.api.reportCaptureShotFocus({
      selectionStart: el.selectionStart, selectionEnd: el.selectionEnd,
      valueLength: el.value.length, activeElementIsInput: document.activeElement === el,
    })
  }, [focusSeq])

  /* ── 内容高度回报：量整张小窗 + 四周出血 ── */
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const report = (): void => { reportCaptureHeight(Math.ceil(el.getBoundingClientRect().height) + BLEED * 2) }
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /* ── 动作 ─────────────────────────────────────────────── */

  const hide = useCallback((): void => {
    askRef.current?.cancel()
    persistNow(stateRef.current)
    void client?.request('capture.hide').catch(() => { /* main 收不了也无害：失焦还会收 */ })
  }, [client, persistNow])
  const undoDone = useCallback(async (item: Item): Promise<void> => {
    await client?.mutate('items.toggleDone', { id: item.id })
  }, [client])
  const switchMode = (next: CaptureMode): void => {
    if (next === modeRef.current) return
    if (next === 'ask' && !canSwitchToAsk(shotRef.current.reading)) return
    if (modeRef.current === 'ask') askRef.current?.cancel()
    setMode(next)
    setFocusSeq(n => n + 1)
  }

  const setType = (type: CanonicalType): void => setS(cur => {
    if (!typesForSide(cur.side).includes(type)) return cur
    const next = { ...cur, type, typeManual: true, rows: cur.rows.map(r => retype(r, type, Date.now(), cur.side)) }
    return { ...next, rowsFor: cur.rowsFor === draftKey(cur) ? draftKey(next) : cur.rowsFor }
  })
  const setSide = (side: ItemDomain): void => {
    setEditing(null)
    setS(cur => stateForSide({ ...cur, sideManual: true }, side))
  }

  const doRecognize = (): void => {
    const cur = stateRef.current
    const key = draftKey(cur)
    /* 返回修改后原话、边、类型都没动：拿回原来的草稿，改过的字段还在 */
    const reuse = cur.rows.length > 0 && cur.rowsFor === key
    const rows = reuse ? cur.rows : recognize(cur.text, cur, Date.now())
    if (rows.length === 0) return
    setOcrEditable(false)
    setError(null)
    setEditing(null)
    setExpanded(null)
    setS({ ...cur, ...(!reuse ? { ai: undefined } : {}), phase: 'draft', rows, rowsFor: key, batchId: reuse && cur.batchId ? cur.batchId : newBatchId() })
  }

  /** 返回修改：回到输入框，草稿不丢（再按 Enter 时原话没变就原样拿回来） */
  const backToInput = (): void => {
    setEditing(null)
    setExpanded(null)
    setError(null)
    setS(cur => ({ ...cur, phase: 'input' }))
    setFocusSeq(n => n + 1)
  }

  const chosen = s.phase === 'draft' ? s.rows.filter(r => r.checked) : []

  const pauseDone = (): void => {
    if (doneTimer.current !== null) window.clearTimeout(doneTimer.current)
    doneTimer.current = null
  }
  const holdDone = (ms: number): void => {
    pauseDone()
    doneTimer.current = window.setTimeout(() => {
      doneTimer.current = null; setDone(null); setUndoOp(null)
      void client?.request('capture.hide').catch(() => {})
      void refreshContext()
    }, ms)
  }
  const resumeUndo = (): void => { if (donePhase.current === 'saved' && !undoHover.current && !undoFocus.current) holdDone(4000) }

  const save = async (): Promise<void> => {
    if (busy || savingRef.current || done !== null || !client) return
    const cur = stateRef.current
    const list = cur.rows.filter(r => r.checked)
    if (list.length === 0) return
    setBusy(true)
    setError(null)
    /* 保存期间不存暂存（挂着的防抖一并作废）：暂存归保存事务清 */
    if (saveTimer.current !== null) { window.clearTimeout(saveTimer.current); saveTimer.current = null }
    savingRef.current = true
    ai.cancel()
    if (cur.ai && confirmation.current?.batchId !== cur.batchId) confirmation.current = { batchId: cur.batchId, opId: crypto.randomUUID() }
    const envelope = cur.ai ? { opId: confirmation.current!.opId, provider: cur.ai.provider, model: cur.ai.model } : null
    try {
      /* 已保存过（同一批第二次）main 什么都不写、回 alreadySaved——一样当成功 */
      await client.mutate('items.createDrafts', {
        drafts: list.map(toDraftInput), ...(cur.batchId ? { batchId: cur.batchId } : {}),
        ...(envelope ? { __ai: envelope } : {}),
      })
    } catch (e) {
      savingRef.current = false
      /* 提交取消了防抖；失败后状态没变，effect 不会重跑，立即补存最新草稿（r3 F3）。 */
      persistNow(stateRef.current)
      setBusy(false)
      setError(`保存失败：${rpcErrorText(e).replace(/[。.!！]+$/, '')}。内容已保留，可以再试一次。`)
      return
    }
    /* 返工 r2（F1）：清空**不再等提示走完**。main 已在建事项的同一个事务里删了暂存；
     * 这边当场把字和草稿清掉，并把「上次存的」记成清空后的样子——此后失焦补存也只会存空白。
     * 「已记下」只负责显示。 */
    const cleared: CaptureState = { ...EMPTY_STATE, side: cur.sideManual ? EMPTY_STATE.side : cur.side }
    lastSaved.current = serializeState(cleared)
    savingRef.current = false
    setBusy(false)
    setEditing(null)
    setExpanded(null)
    setS(cleared)
    setDone(list.length)
    setUndoOp(envelope?.opId ?? null)
    setUndoMessage(null)
    confirmation.current = null
    undoHover.current = false; undoFocus.current = false; donePhase.current = 'saved'
    holdDone(envelope ? 4000 : DONE_HOLD_MS)
  }

  const undo = async (): Promise<void> => {
    if (!client || !undoOp || undoBusy) return
    donePhase.current = 'undoing'; pauseDone()
    setUndoBusy(true)
    try {
      const result = await client.mutate<{ undone: number; skipped: { itemId: string }[]; alreadyUndone?: boolean }>('ai.undo', { opId: undoOp })
      const skipped = new Set(result.skipped.map(r => r.itemId)).size
      setUndoMessage(result.alreadyUndone ? '已经撤销过了' : `已撤销 ${result.undone} 条${skipped ? `，${skipped} 条已经被改过，没动` : ''}`)
      if (result.undone > 0 || result.alreadyUndone) setUndoOp(null)
    } catch (e) { setUndoMessage(`撤销失败：${rpcErrorText(e, '出错了')}`) }
    finally { setUndoBusy(false); donePhase.current = 'result'; holdDone(1500) }
  }
  useEffect(() => () => { if (doneTimer.current !== null) window.clearTimeout(doneTimer.current) }, [])

  const edit = (i: number, e: RowEdit): void => {
    ai.markEdited(); setS(cur => ({ ...cur, rows: cur.rows.map((r, k) => (k === i ? editRow(r, e) : r)) }))
  }
  const changeType = (i: number, t: CanonicalType): void => {
    ai.markEdited(); setS(cur => ({ ...cur, rows: cur.rows.map((r, k) => (k === i ? retype(r, t, Date.now(), cur.side) : r)) }))
  }
  const merge = (earlier: number, later: number): void => {
    ai.markEdited(); setEditing(null); setExpanded(null); setS(cur => mergeDraftRows(cur, earlier, later))
  }
  const discard = (i: number): void => {
    if (s.rows.length > 1) { edit(i, { field: 'checked', value: false }); return }
    ai.cancel(); setEditing(null); setExpanded(null); setError(null); setDiscarded(true)
    const cleared = { ...stateRef.current, text: '', rows: [], rowsFor: '', batchId: '', phase: 'input' as const, ai: undefined, edited: false }
    setS(cleared); persistNow(cleared); setFocusSeq(n => n + 1)
  }
  const annotations = (i: number) => s.ai && <>
    <div className="qc-original">原文：{s.rows[i]!.original}</div>
    {s.ai.duplicates.filter(d => d.draftIndex === i).map((d, n) => <div className="qc-duplicate" key={n}>
      <Icon name="spark" size="xs" />
      {d.kind === 'batch' ? <>和「{s.rows[d.earlierIndex]!.title}」可能是一件事 · <button type="button" onClick={() => merge(d.earlierIndex, i)}>合并成一条</button></>
        : <>可能和已有的「{d.title}」是一件事 · <button type="button" disabled={!s.rows[i]!.checked} onClick={() => discard(i)}>这条不记了</button></>}
    </div>)}
  </>

  /* ── 键盘：窗口层统一接（Esc 栈在它之前拦下弹层的 Esc） ── */
  const actRef = useRef({ doRecognize, save, hide, setType, backToInput, done, switchMode })
  useLayoutEffect(() => { modeRef.current = mode })
  useLayoutEffect(() => { actRef.current = { doRecognize, save, hide, setType, backToInput, done, switchMode } })
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const cur = stateRef.current
      const a = actRef.current
      const target = e.target === inputRef.current ? 'field' as const
        : e.target instanceof HTMLElement && e.target.closest('button') ? 'button' as const : 'other' as const
      const keyInput = {
        key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
        composing: isComposing(e), target, reading: shotRef.current.reading,
      }
      if (tabSwitchesCaptureMode(keyInput)) {
        e.preventDefault()
        a.switchMode(modeRef.current === 'write' ? 'ask' : 'write')
        return
      }
      /* 输入法组词中的 Esc 是「取消组词」，不是收起。
       * 草稿阶段 Esc = 返回修改；输入阶段（和「已记下」那一下）才收起。
       * 问模式：正在想只取消问答；否则收起。问答面板会先拦下同一下。 */
      if (e.key === 'Escape') {
        if (isComposing(e)) return
        e.preventDefault()
        if (shotRef.current.busy) { shotRef.current.cancel(); return }
        if (modeRef.current === 'ask') {
          if (askRef.current?.thinking) askRef.current.cancel()
          else a.hide()
          return
        }
        if (cur.phase === 'draft' && a.done === null) a.backToInput()
        else a.hide()
        return
      }
      if (shotRef.current.reading) { if(e.key==='Enter'||e.altKey)e.preventDefault(); return }
      if (modeRef.current === 'ask') {
        if (fieldEnterAction({ ...keyInput, mode: 'ask' }) === 'ask') {
          e.preventDefault()
          void askRef.current?.run()
        }
        return
      }
      if (cur.phase === 'input') {
        if (e.altKey && /^Digit[123]$/.test(e.code)) {
          e.preventDefault()
          a.setType(TYPE_ORDER[Number(e.code.slice(5)) - 1]!)
          return
        }
        if (fieldEnterAction({ ...keyInput, mode: 'write' }) === 'recognize') {
          e.preventDefault()
          a.doRecognize()
        }
        return
      }
      if (e.key !== 'Enter' || e.shiftKey || isComposing(e)) return
      /* 焦点在按钮/勾选框/选择器的输入框上：让它自己处理（原生激活） */
      const t = e.target instanceof HTMLElement ? e.target : null
      if (t && (t.closest('button') || (t.tagName === 'INPUT' && !t.classList.contains('fg-title')) || t.closest('.fg-edit'))) return
      e.preventDefault()
      void a.save()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const inDraft = s.phase === 'draft'
  const multi = s.rows.length > 1

  return (
    <div className={mode === 'ask' ? 'qc mode-ask' : 'qc'} ref={rootRef} role="dialog" aria-label="随手记">
      <div className="qc-h">
        <img src={logoUrl} alt="" />
        <b>随手记</b>
        <span className="sg" role="tablist" aria-label="写或问">
          <button type="button" role="tab" aria-selected={mode === 'write'} className={mode === 'write' ? 'on' : ''}
            onClick={() => switchMode('write')}>写</button>
          <button type="button" role="tab" aria-selected={mode === 'ask'} className={mode === 'ask' ? 'on' : ''}
            disabled={shot.reading} onClick={() => switchMode('ask')}>问</button>
        </span>
        <span>· 记到</span>
        <span className="sg" role="group" aria-label="记到">
          {(['work', 'daily'] as ItemDomain[]).map(d => (
            <button key={d} type="button" aria-pressed={s.side === d} className={s.side === d ? 'on' : ''}
              disabled={shot.reading} onClick={() => setSide(d)}>{SIDE_TEXT[d]}</button>
          ))}
        </span>
        {s.side === 'all' && <span className="qc-auto">按内容判断</span>}
        <span className="r"><kbd>Esc</kbd>{shot.reading ? '取消' : mode === 'ask' ? (asking ? '取消' : '收起') : inDraft && done === null ? '返回修改' : '收起（保留内容）'}</span>
      </div>

      <textarea ref={inputRef} className="qc-in" aria-label={mode === 'ask' ? '问 AI' : '记一件事'}
        placeholder={mode === 'ask' ? '问点什么…' : '记一件事…'}
        rows={Math.min(6, Math.max(1, (mode === 'ask' ? askText : s.text).split('\n').length))}
        value={mode === 'ask' ? askText : s.text} readOnly={mode === 'write' && (shot.reading || (inDraft && !ocrEditable))}
        onCompositionStart={() => { if (modeRef.current !== 'write') return; ai.cancel(); setComposing(true) }}
        onCompositionEnd={() => setComposing(false)}
        onChange={e => {
          if (modeRef.current === 'ask') { askRef.current?.edit(e.target.value); return }
          if (shot.reading) return
          const v = e.target.value
          ai.cancel(); shot.clearNotice(); setDiscarded(false)
          setS(cur => cur.text === v ? cur : ({ ...cur, ...(ocrEditable ? { phase: 'input' as const } : {}), text: v, ai: undefined, edited: false, rows: [], rowsFor: '', batchId: '' }))
        }} />
      {discarded && <div className="qc-discarded" role="status">没记</div>}
      {shot.notice && <div className="qc-shot-notice" role="status">{shot.notice}</div>}

      {mode === 'write' && !inDraft && done === null && (
        <>
          <div className="qc-bar">
            {shotControl(mode, asking, shotAvailable) === 'shown' && <button type="button" className="qc-shot" aria-label="截图" title="框选屏幕一块区域，让 AI 读出文字"
              disabled={shot.busy || composing} onClick={() => { if (modeRef.current !== 'write' || askRef.current?.thinking) return; ai.cancel(); void shot.start() }}><Icon name="shot" size="s" /></button>}
            <span className="sg" role="group" aria-label="类型">
              {typesForSide(s.side).map(t => (
                <button key={t} type="button" aria-pressed={s.type === t} className={s.type === t ? 'on' : ''}
                  disabled={shot.reading} title={`Alt+${TYPE_ORDER.indexOf(t) + 1}`} onClick={() => setType(t)}>{TYPE_LABEL[t]}</button>
              ))}
            </span>
            <span className="grow" />
            <button type="button" className="send" aria-label="识别" title="识别（Enter）"
              disabled={shot.reading || !s.text.trim()} onClick={doRecognize}>
              <Icon name="chev" size="s" />
            </button>
          </div>
          <div className="qc-hint">
            {shot.reading ? <span><kbd>Esc</kbd>取消</span> : <>
            <span><kbd>Enter</kbd>识别</span>
            <span>{typesForSide(s.side).map((type, index) => <span key={type}>{index > 0 && ' / '}<kbd>Alt+{TYPE_ORDER.indexOf(type) + 1}</kbd></span>)} 切换类型</span>
            {shotControl(mode, asking, shotAvailable) === 'shown' && <span className="qc-shot-hint"><Icon name="shot" size="xs" />截图只读文字，不存附件</span>}
            </>}
          </div>
        </>
      )}

      {mode === 'write' && inDraft && done === null && (
        <div className="draft">
          <div className="draft-h">
            <Icon name={s.ai ? 'sparkF' : 'pencil'} className={s.ai ? 'spark-filled' : undefined} size="xs" />
            <span>{multi ? `识别出 ${s.rows.length} 条` : s.ai ? 'AI 识别结果' : '识别结果'}</span>
            {s.ai && <span className="qc-ai-label">AI 识别</span>}
            <span className="r" role={ai.status ? 'status' : undefined}>{ai.status || (multi ? '默认全部勾选，不要的取消勾选' : '不确定的地方已标黄，可以直接保存')}</span>
          </div>

          {!multi && s.rows[0] && (
            <>
            <RowFields row={s.rows[0]} side={s.side} index={0} editing={editing} setEditing={setEditing}
              edit={edit} changeType={changeType} />
            {annotations(0)}
            </>
          )}

          {multi && s.rows.map((r, i) => (
            <div className={`mr${r.checked ? '' : ' off'}`} key={i}>
              <button type="button" role="checkbox" aria-checked={r.checked} className={`bx${r.checked ? ' on' : ''}`}
                aria-label={`保存这一条：${r.title}`} onClick={() => edit(i, { field: 'checked', value: !r.checked })}>
                {r.checked && <Icon name="check" size="xs" />}
              </button>
              <div className="t">
                <button type="button" className="mr-title" aria-expanded={expanded === i}
                  aria-label={`改这一条：${r.title}`}
                  onClick={() => { setEditing(null); setExpanded(expanded === i ? null : i) }}>
                  <b>{r.title}</b>
                </button>
                {expanded === i
                  ? <RowFields row={r} side={s.side} index={i} editing={editing} setEditing={setEditing}
                      edit={edit} changeType={changeType} />
                  : <RowChips row={r} />}
                {annotations(i)}
              </div>
            </div>
          ))}

          {error && <div className="qc-err" role="alert">{error}</div>}
          {s.ai && <div className="qc-ai-source">AI 识别 · {s.ai.provider} · {s.ai.model}</div>}

          <div className="qc-foot">
            <span>{multi ? '回车保存勾选的' : '确认无误按回车保存'}</span>
            <span className="grow" />
            <button type="button" className="b ghost" aria-label="返回修改" onClick={backToInput}>返回修改<kbd>Esc</kbd></button>
            <button type="button" className="b pri" disabled={busy || chosen.length === 0}
              aria-label={multi ? `保存 ${chosen.length} 条` : '保存'} onClick={() => void save()}>
              {multi ? `保存 ${chosen.length} 条` : '保存'}<kbd>Enter</kbd>
            </button>
          </div>
        </div>
      )}

      {mode === 'write' && done !== null && (
        <div className="qc-done" role="status">
          <Icon name="check" size="s" /><span>{undoMessage ?? `已记下 ${done} 条`}</span>
          {undoOp && <button type="button" className="qc-undo" disabled={undoBusy} onClick={() => void undo()}
            onMouseEnter={() => { undoHover.current = true; if (donePhase.current === 'saved') pauseDone() }} onMouseLeave={() => { undoHover.current = false; resumeUndo() }}
            onFocus={() => { undoFocus.current = true; if (donePhase.current === 'saved') pauseDone() }} onBlur={() => { undoFocus.current = false; resumeUndo() }}>撤销</button>}
        </div>
      )}
      {client && <AskPanel clientFor={clientFor} side={s.side} visible={mode === 'ask'} hideInput
        onHandle={handle => { askRef.current = handle }}
        onText={setAskText} onThinking={setAsking} onOpenItem={openCaptureItem} onClose={hide}
        undoDone={undoDone} today={today()} onFocusField={() => setFocusSeq(n => n + 1)} />}
    </div>
  )
}

/* ── 一条草稿的逐行字段（一条时直接显示；多条时点开那一条显示） ── */

function RowFields({ row, side, index, editing, setEditing, edit, changeType }: {
  row: DraftRow
  side: Side
  index: number
  editing: { row: number; field: RowField } | null
  setEditing: (e: { row: number; field: RowField } | null) => void
  edit: (i: number, e: RowEdit) => void
  changeType: (i: number, t: CanonicalType) => void
}) {
  const open = (field: RowField): boolean => editing?.row === index && editing.field === field
  const toggle = (field: RowField) => () => setEditing(open(field) ? null : { row: index, field })
  const close = useCallback(() => setEditing(null), [setEditing])
  const isNote = row.type === 'WORK_NOTE'
  const dateReasons = uniqueReasons([row.why.plan, row.why.remind, row.why.due])

  const typeWhy = row.typeHint ?? (row.typeBy === 'user' ? '你选的' : row.typeBy === 'rule' ? '看内容像问题' : '默认；点一下可改')
  const domainWhy = row.why.domain ?? (row.domainBy === 'side' ? '按你当前所在的一边' : row.domainBy === 'rule' ? '按内容判断' : '')

  return (
    <div className="fg">
      <div className="fg-r" data-testid="row-title">
        <span className="k">标题</span>
        <span className="v">
          <input className="fg-title" aria-label="标题" value={row.title}
            onChange={e => edit(index, { field: 'title', value: e.target.value })} />
          {row.title !== row.original && <span className="why">由原话整理</span>}
        </span>
      </div>

      <Field testId="row-type" k="类型" text={TYPE_LABEL[row.type]} unsure={row.why.type} why={typeWhy} onClick={toggle('type')} open={open('type')} />
      {open('type') && (
        <Editor testId="edit-type" onClose={close}>
          <span className="sg">
            {typesForSide(side).map(t => (
              <button key={t} type="button" aria-pressed={row.type === t} className={row.type === t ? 'on' : ''}
                onClick={() => { if (t !== row.type) changeType(index, t); close() }}>{TYPE_LABEL[t]}</button>
            ))}
          </span>
        </Editor>
      )}

      {row.type === 'SITE_ISSUE' && (
        <>
          <Field testId="row-category" k="分类" text={row.category ?? '要选'} unsure={row.why.category}
            onClick={toggle('category')} open={open('category')} />
          {open('category') && (
            <Editor testId="edit-category" onClose={close}>
              <span className="sg">
                {ISSUE_CATEGORIES.map(c => (
                  <button key={c} type="button" aria-pressed={row.category === c} className={row.category === c ? 'on' : ''}
                    onClick={() => { edit(index, { field: 'category', value: c }); close() }}>{c}</button>
                ))}
              </span>
            </Editor>
          )}
        </>
      )}

      {row.domainLocked ? (
        <div className="fg-r" data-testid="row-domain">
          <span className="k">归属</span>
          <span className="v"><span className={row.why.domain ? 'uns' : ''}>{SIDE_TEXT[row.domain]}</span><span className={row.why.domain ? 'why a' : 'why'}>{row.why.domain ?? '问题一律归工程'}</span></span>
        </div>
      ) : (
        <>
          <Field testId="row-domain" k="归属" text={SIDE_TEXT[row.domain]}
            unsure={row.why.domain} why={row.why.domain ? undefined : domainWhy}
            onClick={toggle('domain')} open={open('domain')} />
          {open('domain') && (
            <Editor testId="edit-domain" onClose={close}>
              <span className="sg">
                {(['work', 'daily'] as ItemDomain[]).map(d => (
                  <button key={d} type="button" aria-pressed={row.domain === d} className={row.domain === d ? 'on' : ''}
                    onClick={() => { edit(index, { field: 'domain', value: d }); close() }}>{SIDE_TEXT[d]}</button>
                ))}
              </span>
            </Editor>
          )}
        </>
      )}

      {isNote ? (
        <>
          <Field testId="row-date" k="日期" text={planLabel(row.date) ?? row.date} unsure={row.why.date}
            onClick={toggle('date')} open={open('date')} />
          {open('date') && (
            <Editor testId="edit-date" onClose={close}>
              <DatePicker value={row.date} onPick={d => { edit(index, { field: 'date', value: d }); close() }} />
            </Editor>
          )}
        </>
      ) : (
        <>
          <div className="fg-r" data-testid="row-plan">
            <span className="k">哪天做</span><span className="v">
              <button type="button" className="fv when-value" aria-expanded={open('plan')} aria-haspopup="dialog" aria-label={`哪天做：${whenLabel(row.planDate)}，点开修改`} onClick={toggle('plan')}>
                <span className={row.why.plan ? 'uns' : ''}>{whenLabel(row.planDate)}</span>
                {row.remindAt && <span className={`date-part${row.why.remind ? ' uns' : ''}`}><Icon name="bell" size="xs" />{reminderClock(row.remindAt)}</span>}
                {row.dueAt && <span className={`date-part${row.why.due ? ' uns' : ''}${row.planDate && row.dueAt < row.planDate ? ' red' : ''}`}><Icon name="due" size="xs" />{md(row.dueAt)} 截止</span>}
              </button>
              {dateReasons && <span className="why a" title={dateReasons}>{dateReasons}</span>}
              {row.planDate && row.dueAt && row.dueAt < row.planDate && <span className="why r">截止早于哪天做</span>}
            </span>
          </div>
          {open('plan') && <Editor testId="edit-plan" onClose={close}>
            <DatePanel item={{ myDayDate: row.planDate, remindAt: row.remindAt, dueAt: row.dueAt }} onCancel={close}
              onCommit={draft => {
                edit(index, { field: 'plan', value: draft.planDate })
                edit(index, { field: 'remind', value: draft.remindAt })
                edit(index, { field: 'due', value: draft.dueAt })
                close()
              }} />
          </Editor>}
        </>
      )}
    </div>
  )
}

/** 一行：左边字段名，右边是可点开的值。拿不准的值用 --unsure 底色，旁边小字写原因。 */
function Field({ testId, k, text, unsure, why, icon, onClick, open }: {
  testId: string
  k: string
  text: string
  /** 拿不准的原因；有 = 标黄 */
  unsure?: string
  /** 不是拿不准、只是说明的小字 */
  why?: string
  icon?: 'bell'
  onClick: () => void
  open: boolean
}) {
  return (
    <div className="fg-r" data-testid={testId}>
      <span className="k">{k}</span>
      <span className="v">
        <button type="button" className="fv" aria-expanded={open} aria-label={`${k}：${text}，点开修改`} onClick={onClick}>
          <span className={unsure ? 'uns' : ''}>{icon && <Icon name={icon} size="xs" />}{text}</span>
        </button>
        {unsure && <span className="why a" title={uniqueReasons([unsure])}>{uniqueReasons([unsure])}</span>}
        {!unsure && why && <span className="why" title={why}>{why}</span>}
      </span>
    </div>
  )
}

/** 点开的那一格：就地展开（小窗高度随内容长），Esc 先收它；焦点收进来、收起后还回去。 */
function Editor({ testId, onClose, children }: { testId: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(document.activeElement as HTMLElement | null)
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.querySelector<HTMLElement>('button, input')?.focus()
    return () => {
      const el = opener.current
      if (el && document.contains(el)) el.focus()
    }
  }, [])
  useEffect(() => pushEscape(onClose), [onClose])
  return <div className="fg-edit" data-testid={testId} ref={ref}>{children}</div>
}

/** 多条时每条下面的小标：类型、归属、日期；拿不准的标黄，原因写在下面一行。 */
function RowChips({ row }: { row: DraftRow }) {
  const reasons = uniqueReasons([row.typeHint, ...Object.values(row.why)])
  const chips: { key: string; text: string; uns?: boolean; red?: boolean; icon?: 'due' | 'bell' | 'sun' }[] = [
    { key: 'ty', text: TYPE_LABEL[row.type] + (row.type === 'SITE_ISSUE' && row.category ? ` · ${row.category}` : ''), uns: !!row.why.category || !!row.why.type },
    { key: 'dm', text: SIDE_TEXT[row.domain], uns: !!row.why.domain },
  ]
  if (row.type === 'WORK_NOTE') chips.push({ key: 'dt', text: `日期 ${planLabel(row.date) ?? row.date}`, uns: !!row.why.date })
  else {
    if (row.remindAt) chips.push({ key: 'when', text: remindLabel(row.remindAt).replace(/ 0(\d):/, ' $1:'), icon: 'bell', uns: !!row.why.plan || !!row.why.remind })
    else if (row.planDate) chips.push({ key: 'when', text: dayLabel(row.planDate), icon: 'sun', uns: !!row.why.plan })
    if (row.dueAt) chips.push({ key: 'due', text: `${md(row.dueAt)} 截止${row.planDate && row.dueAt < row.planDate ? ' · 早于哪天做' : ''}`, icon: 'due', uns: !!row.why.due, red: !!row.planDate && row.dueAt < row.planDate })

  }
  return (
    <>
      <div className="mt">
        {chips.map(c => <span key={c.key} className={`c${c.uns ? ' uns' : ''}${c.red ? ' red' : ''}`}>{c.icon && <Icon name={c.icon} size="xs" />}{c.text}</span>)}
      </div>
      {reasons && <div className="mr-why" title={reasons}>{reasons}</div>}
    </>
  )
}

