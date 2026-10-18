/* 1.4.4 B5b：设置页里接 B5a 后端的三块界面。
 *
 *   · 常规 › 启动：开机自动启动（app.autostart.get/set）
 *   · 常规 › 关闭：点窗口的关闭按钮时 收进托盘 / 退出闪记（app.getUiState / app.setUiState 的 closeAction）
 *   · 桌面组件 › 外观：不透明度滑杆 + 「鼠标移上去时恢复不透明」（widget.configure 的 opacity / hoverOpaque）
 *
 * 规矩：
 *   · 开关显示以后端回读为准。写的过程中先显示请求值、禁用控件；成功后换成回读结果，
 *     失败就回到写之前的样子并说一句。不留「点了没反应」的假开关。
 *   · 没有本机通道（远程页）时只显示「只在这台电脑上可调」，不放控件。
 *   · 自启状态在设置页每次打开（本组件挂载）时现查——托盘那边改过，这里看到的就是新状态；
 *     设置开着时主窗口重新获焦也现查一次（去抖，不覆盖在途的 set）。
 *   · 读失败不猜默认值：关闭方式读不到时两项都不选、都不能点，给「重试」。 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { AppClient } from '@core/client.ts'
import type { AutostartView, WidgetSettingsView } from '@core/types.ts'
import type { UiPrefs } from '../lib/ui-prefs'
import { systemSettings } from '../lib/system-settings'
import { OPACITY_MAX, OPACITY_MIN, OPACITY_STEP, OPACITY_THROTTLE_MS, clampOpacityPct } from '../lib/widget-opacity'
import { Row, Toggle } from './settings-ui'

const LOCAL_ONLY = <span className="set-value set-muted">只在这台电脑上可调</span>

/** 方向稿 N02 原句。 */
export const AUTOSTART_HINT = '登录 Windows 后在托盘里静默启动，不弹窗口。'
export const AUTOSTART_PORTABLE_NOTE = '便携版：把程序文件夹移走或改名后，自启会指向旧位置而失效，需要回到这里重新打开一次。'
export const AUTOSTART_DEV_NOTE = '开发版不会登记开机自启；安装版和便携版可以在这里打开。'
export const AUTOSTART_STALE_FIX = '自启指向旧位置，点这里修复'
export const AUTOSTART_DISABLED_NOTE = '已在 Windows 设置里被关闭，在这里打开会重新启用'
export const AUTOSTART_READ_FAIL = '没能读取开机自启状态，请稍后重新打开设置。'
export const AUTOSTART_SAVE_FAIL = '开机自启没能修改，开关已恢复原状。'
export const AUTOSTART_MISMATCH = '没有改成功，开关显示的是 Windows 里的实际状态。'
/** 主窗口重新获焦后现查自启的去抖时长。 */
const AUTOSTART_REFRESH_MS = 300

/* ── 常规 ──────────────────────────────────────────────────── */

export function GeneralSection({ client }: { client: AppClient | null }) {
  return (
    <section className="set-group" id="set-general">
      <h2>常规</h2>
      <div className="set-card">
        <h3 className="set-sub">启动</h3>
        <AutostartRow client={client} />
        <h3 className="set-sub">关闭</h3>
        <CloseActionRow client={client} />
        <h3 className="set-sub">日期</h3>
        <DateTimezoneRow client={client} />
      </div>
    </section>
  )
}

type AutostartMsg = { kind: 'alert' | 'status'; text: string } | null

function AutostartRow({ client }: { client: AppClient | null }) {
  const api = useMemo(() => client ? systemSettings(client) : null, [client])
  const [view, setView] = useState<AutostartView | null>(null)
  const [readFailed, setReadFailed] = useState(false)
  /** 正在写：显示请求值，控件禁用。 */
  const [pending, setPending] = useState<boolean | null>(null)
  const [msg, setMsg] = useState<AutostartMsg>(null)
  const alive = useRef(true)
  /* 返工 r1 待定 5：读写版本号。每次 set 开始 +1；读取回包只在它发出之后没有开始过新的 set、
   * 且眼下没有 set 在途时才采用——获焦现查和 set 不会互相覆盖。 */
  const ver = useRef(0)
  const writing = useRef(false)

  const read = useCallback((): void => {
    if (!api) return
    const at = ver.current
    void api.getAutostart()
      .then(v => {
        if (!alive.current || at !== ver.current || writing.current) return
        setView(v)
        setReadFailed(false)
      })
      .catch(() => { if (alive.current && at === ver.current) setReadFailed(true) })
  }, [api])

  useEffect(() => {
    alive.current = true
    read()
    return () => { alive.current = false }
  }, [read])

  /* 设置页开着（本组件挂载）时，主窗口重新获得焦点或重新可见就现查一次——
   * 托盘那边改过、或在 Windows 设置里关掉过，回来就能看到。连续触发合并成一次。 */
  useEffect(() => {
    if (!api) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const kick = (): void => {
      if (document.visibilityState === 'hidden') return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; if (!writing.current) read() }, AUTOSTART_REFRESH_MS)
    }
    window.addEventListener('focus', kick)
    document.addEventListener('visibilitychange', kick)
    return () => {
      window.removeEventListener('focus', kick)
      document.removeEventListener('visibilitychange', kick)
      if (timer) clearTimeout(timer)
    }
  }, [api, read])

  const write = (on: boolean): void => {
    if (!api || !view || pending !== null) return
    const before = view
    ver.current++
    writing.current = true
    setPending(on)
    setMsg(null)
    void api.setAutostart(on)
      .then(next => {
        if (!alive.current) return
        setView(next)
        setReadFailed(false)
        if (next.on !== on) setMsg({ kind: 'status', text: AUTOSTART_MISMATCH })
      })
      .catch(() => {
        if (!alive.current) return
        setView(before)
        setMsg({ kind: 'alert', text: AUTOSTART_SAVE_FAIL })
      })
      .finally(() => {
        writing.current = false
        if (alive.current) setPending(null)
      })
  }

  if (!api) {
    return <Row label="开机自动启动" hint={AUTOSTART_HINT}>{LOCAL_ONLY}</Row>
  }

  const supported = view?.supported === true
  const shownOn = pending ?? (view?.on ?? false)
  const disabled = !view || !supported || pending !== null
  const note = (
    <>
      {readFailed && <span className="set-note" role="alert">{AUTOSTART_READ_FAIL}</span>}
      {view && !supported && <span className="set-note">{AUTOSTART_DEV_NOTE}</span>}
      {view && supported && view.state === 'stale' && pending === null && (
        <button type="button" className="set-link" onClick={() => write(true)}>{AUTOSTART_STALE_FIX}</button>
      )}
      {view && supported && view.state === 'disabledBySystem' && pending === null && (
        <span className="set-note">{AUTOSTART_DISABLED_NOTE}</span>
      )}
      {msg && <span className="set-note" role={msg.kind}>{msg.text}</span>}
      {/* 返工 r1 待定 1：只给便携版看 */}
      {view?.portable === true && <span className="set-note">{AUTOSTART_PORTABLE_NOTE}</span>}
    </>
  )
  return (
    <Row label="开机自动启动" hint={AUTOSTART_HINT} note={note}>
      <Toggle on={shownOn} disabled={disabled} onChange={write} label="开机自动启动" />
    </Row>
  )
}

type CloseAction = NonNullable<UiPrefs['closeAction']>
const CLOSE_OPTIONS: { v: CloseAction; label: string }[] = [
  { v: 'tray', label: '收进托盘' }, { v: 'quit', label: '退出闪记' },
]
export const CLOSE_SAVE_FAIL = '关闭方式没能保存，已恢复原来的选择。'
export const CLOSE_READ_FAIL = '没能读取关闭方式，暂时不能修改。'

function CloseActionRow({ client }: { client: AppClient | null }) {
  const api = useMemo(() => client ? systemSettings(client) : null, [client])
  const [value, setValue] = useState<CloseAction | null>(null)
  /** 读取状态。只有 ok 时 value 才是后端的真实选择；error 时两项都不选中、都不能点（返工 r1 I-1）。 */
  const [load, setLoad] = useState<'loading' | 'ok' | 'error'>('loading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)

  const read = useCallback((): void => {
    if (!api) return
    void api.getUiState()
      /* 读取成功、但偏好里从没存过 closeAction 时，才按默认（收进托盘）处理——与主进程一致 */
      .then(s => { if (alive.current) { setValue(s.prefs.closeAction ?? 'tray'); setLoad('ok') } })
      /* 读取失败不猜：后端可能存的是 quit，按 tray 显示会让人以为「已经是收进托盘」 */
      .catch(() => { if (alive.current) { setValue(null); setLoad('error') } })
  }, [api])

  useEffect(() => {
    alive.current = true
    read()
    return () => { alive.current = false }
  }, [read])
  const retry = (): void => { setLoad('loading'); read() }

  const choose = (next: CloseAction): void => {
    if (!api || load !== 'ok' || value === null || busy || next === value) return
    const before = value
    setValue(next)
    setBusy(true)
    setError(null)
    void api.setCloseAction(next)
      .then(prefs => { if (alive.current) setValue(prefs.closeAction ?? 'tray') })
      .catch(() => { if (alive.current) { setValue(before); setError(CLOSE_SAVE_FAIL) } })
      .finally(() => { if (alive.current) setBusy(false) })
  }

  const known = load === 'ok' && value !== null
  const note = load === 'error'
    ? (
      <>
        <span className="set-note" role="alert">{CLOSE_READ_FAIL}</span>
        <button type="button" className="set-link" onClick={retry}>重试</button>
      </>
    )
    : error ? <span className="set-note" role="alert">{error}</span> : undefined
  return (
    <Row label="点窗口的关闭按钮时" hint="收进托盘后，提醒和随手记照常可用。" note={note}>
      {!api ? LOCAL_ONLY : load === 'loading' ? <span className="set-value set-muted">正在读取…</span> : (
        <span className="segment" role="group" aria-label="点窗口的关闭按钮时">
          {CLOSE_OPTIONS.map(o => (
            <button type="button" key={o.v} aria-pressed={known && value === o.v}
              disabled={!known || (busy && value !== o.v)}
              onClick={() => choose(o.v)}>{o.label}</button>
          ))}
        </span>
      )}
    </Row>
  )
}

/* ── 桌面组件 › 外观 ─────────────────────────────────────────── */

type AppearanceView = Pick<WidgetSettingsView, 'opacity' | 'hoverOpaque'>
/** applied = 已采用；stale = 回包不比最后采用的更新；failed = 失败。
 *  三种结局都结束本次草稿，失败提示由 WidgetSection 走全局 onNotice。 */
export type WidgetWriteOutcome = 'applied' | 'stale' | 'failed'
export type WidgetWrite = (
  patch: { opacity?: number; hoverOpaque?: boolean; pinned?: boolean; open?: boolean },
  failText: string,
) => Promise<WidgetWriteOutcome>

const OPACITY_SAVE_FAIL = '不透明度没能保存'

/** WidgetSection 统一读写序号；这里只管拖动草稿和节流。 */
export function WidgetAppearance({ ready, view, write }: {
  /** 有本机通道且已读到视图 */
  ready: boolean
  view: AppearanceView | null
  write: WidgetWrite
}) {
  /** 拖动中的草稿：有值时显示它，不被迟到的回读拉回去。 */
  const [draft, setDraft] = useState<number | null>(null)
  const lastSent = useRef(0)
  const queued = useRef<number | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 最新一次不透明度写入的身份。更早写入迟到不能结束较新的草稿。 */
  const latestWrite = useRef<object | null>(null)
  const alive = useRef(true)
  /* write 是父组件每次渲染现写的，存 ref——卸载时用最新那个发尾值 */
  const writeRef = useRef(write)
  useEffect(() => { writeRef.current = write })

  /* 卸载（Esc、✕、点遮罩关设置）时：节流窗口里还排着的尾值当场发出，不丢最后一下（返工 r1 I-2）。
   * 卸载后本组件不再改自己的状态；尾值写失败由 WidgetSection 走全局提示。 */
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (timer.current) { clearTimeout(timer.current); timer.current = null }
      const tail = queued.current
      queued.current = null
      if (tail !== null) void writeRef.current({ opacity: tail / 100 }, OPACITY_SAVE_FAIL)
    }
  }, [])

  const saved = clampOpacityPct((view?.opacity ?? 1) * 100)
  const pct = draft ?? saved
  const hoverOpaque = view?.hoverOpaque ?? true

  const send = (value: number): void => {
    lastSent.current = Date.now()
    const identity = {}
    latestWrite.current = identity
    void writeRef.current({ opacity: value / 100 }, OPACITY_SAVE_FAIL).then(() => {
      if (!alive.current) return
      if (latestWrite.current === identity && queued.current === null && timer.current === null) setDraft(null)
    })
  }
  const flush = (): void => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null }
    const value = queued.current
    queued.current = null
    if (value !== null) send(value)
  }
  const push = (raw: number): void => {
    const value = clampOpacityPct(raw)
    setDraft(value)
    queued.current = value
    const wait = OPACITY_THROTTLE_MS - (Date.now() - lastSent.current)
    if (wait <= 0) flush()
    else if (timer.current === null) timer.current = setTimeout(flush, wait)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    const delta: Record<string, number> = {
      ArrowRight: OPACITY_STEP, ArrowUp: OPACITY_STEP, ArrowLeft: -OPACITY_STEP, ArrowDown: -OPACITY_STEP,
      PageUp: OPACITY_STEP * 2, PageDown: -OPACITY_STEP * 2,
    }
    let next: number | null = null
    if (e.key in delta) next = pct + delta[e.key]
    else if (e.key === 'Home') next = OPACITY_MIN
    else if (e.key === 'End') next = OPACITY_MAX
    if (next === null) return
    /* 自己算步进，不让浏览器的原生步进再走一次 */
    e.preventDefault()
    const value = clampOpacityPct(next)
    if (value !== pct) { push(value); flush() }
  }

  const setHover = (on: boolean): void => {
    void write({ hoverOpaque: on }, '桌面组件设置没能保存')
  }

  const fill = { '--pct': `${((pct - OPACITY_MIN) / (OPACITY_MAX - OPACITY_MIN)) * 100}%` } as CSSProperties
  return (
    <>
      <h3 className="set-sub">外观</h3>
      <Row label="不透明度" hint="只影响桌面组件窗口。">
        {ready ? (
          <span className="set-range">
            <span className="set-range-end" aria-hidden="true">{OPACITY_MIN}%</span>
            <input type="range" min={OPACITY_MIN} max={OPACITY_MAX} step={OPACITY_STEP} value={pct}
              aria-label="不透明度" aria-valuetext={`${pct}%`} style={fill}
              onChange={e => push(Number(e.target.value))}
              onKeyDown={onKeyDown}
              onPointerUp={flush} onBlur={flush} />
            <span className="set-range-val num" aria-hidden="true">{pct}%</span>
          </span>
        ) : LOCAL_ONLY}
      </Row>
      {ready && (
        <div className="set-row set-row-sub">
          <div className="set-text" />
          <label className="set-check">
            <input type="checkbox" checked={hoverOpaque} onChange={e => setHover(e.target.checked)} />
            鼠标移上去时恢复不透明
          </label>
        </div>
      )}
    </>
  )
}

function DateTimezoneRow({ client }: { client: AppClient | null }) {
  const api = useMemo(() => client ? systemSettings(client) : null, [client])
  const [value, setValue] = useState<UiPrefs['dateTimezone']>(undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  const read = useCallback(() => {
    if (!api) return
    void api.getUiState().then(s => { if (alive.current) setValue(s.prefs.dateTimezone ?? 'beijing') })
      .catch(() => { if (alive.current) setError('没能读取日期时区，请重试。') })
  }, [api])
  useEffect(() => { alive.current = true; read(); return () => { alive.current = false } }, [read])
  const choose = async (next: NonNullable<UiPrefs['dateTimezone']>) => {
    if (!api || !value || busy || next === value) return
    setBusy(true)
    setError('')
    try {
      const prefs = await api.setDateTimezone(next)
      if (alive.current) setValue(prefs.dateTimezone ?? 'beijing')
    } catch { if (alive.current) setError('日期时区没能保存，请重试。') }
    finally { if (alive.current) setBusy(false) }
  }
  return <Row label="日期按哪个时区算" hint="影响今天、逾期和提醒时间；只在本机保存，不同步。"
    note={error ? <><span role="alert">{error}</span>{!value && <button type="button" onClick={() => { setError(''); read() }}>重试</button>}</> : undefined}>
    {!api ? LOCAL_ONLY : <span className="segment" role="group" aria-label="日期按哪个时区算">
      {([{ v: 'beijing', label: '北京时间（UTC+8）' }, { v: 'local', label: '跟随本机' }] as const).map(o =>
        <button type="button" key={o.v} aria-pressed={value === o.v} disabled={!value || busy} onClick={() => { void choose(o.v) }}>{o.label}</button>)}
    </span>}
  </Row>
}
