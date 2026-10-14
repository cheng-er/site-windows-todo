import { useCallback, useEffect, useRef, useState } from 'react'
import { Row, Toggle } from '../settings-ui'
import type { AppClient } from '@core/client.ts'
import type { WidgetSettingsView } from '@core/types.ts'
import { WidgetAppearance, type WidgetWrite, type WidgetWriteOutcome } from '../SettingsSystem'
import { useShortcutRecorder } from './useShortcutRecorder'
import { ShortcutMsg, ShortcutRow } from './ShortcutRow'


/* ── 桌面组件（P4；1.4.4 B5b 照方向稿 N03 重排）────────────────
 * 显示/置顶 → 外观（不透明度、鼠标移上去时恢复不透明）→ 快捷键（开合桌面组件）。
 * 偏好存在 main 的 meta（widget_prefs / widget_shortcut），只在本机、不同步；
 * 读写走 widget.settings / widget.configure / widget.record（全是 local-only）。 */

type WidgetSettingsViewLite = WidgetSettingsView & {
  view: 'quad' | 'month'
  domain: 'work' | 'daily' | 'all'
  pinned: boolean
  open: boolean
}

export function WidgetSection({ client, onNotice }: { client: AppClient | null; onNotice?: (text: string) => void }) {
  const [view, setView] = useState<WidgetSettingsViewLite | null>(null)
  const alive = useRef(true)
  /* 返工 r3：同一 renderer 发往主进程的 widget 请求按发送顺序同步取快照。
   * settings/configure/record 共用递增序号；只采用比最后已采用回包更新的快照。
   * 主进程链路核实见交付说明；IPC 的 await 在同步 dispatch 之后，不交错读写。 */
  const sequence = useRef(0)
  const lastApplied = useRef(0)
  const nextSequence = useCallback((): number => ++sequence.current, [])
  const accept = useCallback((ticket: number, v: WidgetSettingsViewLite): WidgetWriteOutcome => {
    if (!alive.current || !(ticket > lastApplied.current)) return 'stale'
    lastApplied.current = ticket
    setView(prev => (prev ? { ...prev, ...v } : v))
    return 'applied'
  }, [])

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback((): void => {
    if (!client) return
    const ticket = nextSequence()
    void client.request<WidgetSettingsViewLite>('widget.settings')
      .then(v => { accept(ticket, v) })
      .catch(() => { /* 读失败保留最后确认过的视图，不提示、不重试。 */ })
  }, [client, nextSequence, accept])

  /* onNotice 每次渲染可能更新，迟到的失败用最新回调。 */
  const noticeRef = useRef(onNotice)
  useEffect(() => { noticeRef.current = onNotice })
  const rec = useShortcutRecorder<WidgetSettingsViewLite>(client, 'widget.record',
    (v, ticket) => { if (ticket !== undefined) accept(ticket, v) }, nextSequence,
    () => { noticeRef.current?.('没录上，再试一次') })

  useEffect(() => {
    if (!client) return
    load()
    /* 组件被托盘/快捷键/✕ 开合、图钉切置顶，主进程都会广播 change——
     * 订阅它重读 widget.settings，开关才跟得上实际状态（r2-I6）。卸载退订。 */
    return client.subscribe(load)
  }, [client, load])

  /** 所有 configure 共用序号和采用规则；写失败统一走全局提示，不补偿读取。 */
  const write = useCallback<WidgetWrite>((patch, failText) => {
    if (!client) return Promise.resolve<WidgetWriteOutcome>('failed')
    const ticket = nextSequence()
    return client.mutate<WidgetSettingsViewLite>('widget.configure', patch).then(
      (v): WidgetWriteOutcome => accept(ticket, v),
      (): WidgetWriteOutcome => {
        noticeRef.current?.(failText)
        return 'failed'
      })
  }, [client, nextSequence, accept])

  const configure = (patch: { pinned?: boolean; open?: boolean }): void => {
    void write(patch, '桌面组件设置没能保存')
  }

  /* 快捷键正常时不配说明（照稿）；被占用/没注册上才说。 */
  const hint = view?.status === 'all-taken'
    ? '默认快捷键被占用了，请录一个'
    : view?.status === 'taken' && view.accelerator
      ? `${view.accelerator} 这次没注册上（可能被别的软件占用），请重录一个`
      : undefined

  return (
    <section className="set-group" id="set-widget">
      <h2>桌面组件</h2>
      <div className="set-card">
      <Row label="显示桌面组件" hint="在桌面上显示四象限或月历。">
        {client && view ? (
          <Toggle on={view.open} onChange={on => configure({ open: on })} label="显示桌面组件" />
        ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
      </Row>
      <Row label="总在最前">
        {client && view ? (
          <Toggle on={view.pinned} onChange={on => configure({ pinned: on })} label="总在最前" />
        ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
      </Row>
      <WidgetAppearance ready={client !== null && view !== null} view={view} write={write} />
      <h3 className="set-sub">快捷键</h3>
      <Row label="开合桌面组件" hint={hint}>
        <ShortcutRow view={view} recording={rec.recording} onToggle={rec.toggle} />
      </Row>
      <ShortcutMsg msg={rec.msg} />
      </div>
    </section>
  )
}
