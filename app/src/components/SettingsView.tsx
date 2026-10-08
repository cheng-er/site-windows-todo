import { syncStatusText } from '@core/sync/status-text.ts'
import { ConfirmDialog } from './Popover'
import { showDangerSettings } from '../lib/dev-flags'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Row, Toggle } from './settings-ui'
import logoUrl from '../assets/eclipse-ring-32.svg'

/* 设置页。
 *
 * ## 2026-08-25 的一次重排：31 项太多了
 *
 * 原来一屏平铺 31 行、8 个分组，里面混着三种性质完全不同的东西：
 *   · **真的能改的设置**（开关、间隔、主题）
 *   · **配一次就不用再看的**（云盘地址／账号／口令）
 *   · **根本不是设置、只是在显示状态**（数据目录、同步状态、版本号…）
 *
 * 三者长得一模一样，于是「哪些能点」要靠试。这次按性质分开：
 *   · 常用的留在外面
 *   · 一次性配置折进 `<Fold>`，平时只显示一行结论
 *   · 状态类全部收进「运行状态与诊断」，默认折起
 *   · 纯开发期的自我确认（事项池协议版本、三类型/三状态）**直接删掉**——
 *     它们对使用者没有任何操作价值，只是当初做完想给自己看一眼
 */

/**
 * 可折叠的一段。
 *
 * 用原生 `<details>` 而不是自己管 open 状态：键盘、读屏、右键「全部展开」
 * 都是浏览器自带的，自己实现一份只会少几样。
 * 折起来时内容仍在 DOM 里——这也让测试能照常断言文案，不必先展开。
 */
function Fold({ summary, children, open = false }: {
  summary: React.ReactNode
  children: React.ReactNode
  open?: boolean
}) {
  return (
    <details className="set-fold" open={open}>
      <summary className="set-fold-summary">{summary}</summary>
      {children}
    </details>
  )
}

export interface SyncSettingsView {
  forceLegacy11?: boolean
  enabled: boolean
  baseUrl: string
  dir: string
  user: string
  hasPassword: boolean
  intervalMinutes: number
  encryptionAvailable: boolean
  passwordUndecryptable: boolean
  dryRunOnly: boolean
  dryRunLocked: boolean
  /** 没锁 / 浸泡标记锁 / 尚未导入老库锁。本机 RPC，不是同步线格式。 */
  dryRunLockReason?: 'none' | 'soak' | 'no-cutover'
}

import type { Template } from '../types'
import type { ThemePref } from '../lib/theme'
import type { RemoteStatusView } from '../lib/remote-ui'
import type { ReminderSettingsView } from '../lib/queries'
import { formatBacklog, syncRejectionReason, syncEvidence, type SyncAcknowledgeInput } from '../lib/sync-ui'
import type { AppClient } from '@core/client.ts'
import { captureShortcutProblem } from '@core/types.ts'
import { comboFromKey } from '../capture/logic'
import { AiSection } from './AiSettings'

/** 构建期由 vite 注入（见 vite.config.ts 的 define）。 */
declare const __APP_VERSION__: string
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '开发中'

type AckKind = 'rejection' | 'conflict'

function ackKey(kind: AckKind, identity: string): string {
  return `${kind}\n${identity}`
}

function syncEntryLabel(row: { title?: string; item_id: string }): string {
  const title = row.title?.trim()
  return title ? title : row.item_id
}

function moveFocus(el: HTMLElement | null | undefined): void {
  el?.focus({ focusVisible: true } as FocusOptions)
}

export interface SyncStatusView {
  /** 同步已开启且配置齐全（主进程 isConfigured）。协商状态只在它为真时显示——
   *  没开/没配时会话根本不协商，显示「等待对端升级」就是误导。托盘用同一字段。 */
  syncConfigured?: boolean
  protocol?: { protocolState: string; pausedCount: number; forceLegacy11?: boolean;
    paused?: { deliveryId:string; reason:string; events:number }[];
    rejections: { identity?: string; item_id: string; title?: string; field: string | null; reason: string; evidence: string }[];
    conflicts: { identity?: string; item_id: string; title?: string; field: string; evidence: string }[] }
  running: boolean
  lastSummary: string
  lastOutcome: string
  lastAtMs: number
  gatedCount?: number
  dryRunOnly?: boolean
  /** 待确认批次卡住了（R0-b）。`null` / 缺失 = 没卡。 */
  stuck?: { sinceMs: number; puts: number; backlog: number; backlogTrusted?: boolean } | null
}

export interface BackupStatusView {
  dataPath: string
  itemCount: number
  dbSizeBytes: number
  running: boolean
  automatic: { lastSuccessAtMs: number | null; relativePath: string | null; exists: boolean }
  manual: { lastSuccessAtMs: number | null; relativePath: string | null; exists: boolean }
  lastError: string | null
}

export function SettingsView({
  theme, onTheme, sync, syncStatus, onSyncConfigure, onSyncNow, onAcknowledge, onExport,
  templates, onTemplateApply, onTemplateDelete, remote, onRemoteConfigure,
  backup, onBackup, onOpenBackupDirectory, onAbandonPendingDelivery,
  reminder, onReminderConfigure,
  captureClient, aiClient,
}: {
  theme: ThemePref
  onTheme: (t: ThemePref) => void
  sync: SyncSettingsView | null
  syncStatus: SyncStatusView | null
  onSyncConfigure: (patch: Record<string, unknown>) => void
  onSyncNow: (dryRun: boolean) => void
  onAcknowledge?: (input: SyncAcknowledgeInput) => Promise<void>
  onAbandonPendingDelivery?: () => void
  onExport: (format: 'csv' | 'markdown' | 'json') => void
  templates: Template[]
  onTemplateApply: (id: string) => void
  onTemplateDelete: (id: string) => void
  remote: RemoteStatusView | null
  onRemoteConfigure: (patch: Record<string, unknown>) => void
  backup?: BackupStatusView | null
  onBackup?: () => void
  onOpenBackupDirectory?: () => void
  /** 提醒设置（批次 6）。null = 还没拉回来 / 不是本机窗口（远程页没有提醒）。 */
  reminder?: ReminderSettingsView | null
  onReminderConfigure?: (patch: Record<string, unknown>) => void
  /** 随手记设置（批次 7）走的本机通道。null/不传 = 远程页，整节只读说明。 */
  captureClient?: AppClient | null
  /** AI 设置（P2 线 A）走的本机通道。null/不传 = 远程页，整节只读说明。 */
  aiClient?: AppClient | null
}) {
  const syncOn = sync?.enabled ?? false
  /* 默认按「闸是关着的」渲染：设置还没拉回来的那一帧，
     宁可显示得更保守，也不要闪一下「会写云盘」。 */
  const dryRunOnly = sync?.dryRunOnly ?? true
  const locked = sync?.dryRunLocked ?? false
  const lockReason = sync?.dryRunLockReason ?? (locked ? 'soak' : 'none')
  const stuck = syncStatus?.stuck ?? null
  const [resendConfirm, setResendConfirm] = useState(false)
  const setSyncOn = (v: boolean): void => onSyncConfigure({ enabled: v })
  const [pwd, setPwd] = useState('')
  /* 远程的开关与状态**全部来自 main**（`remote` 这个 prop），
   * 这里只留输入框的本地草稿。 */
  const [remotePwd, setRemotePwd] = useState('')
  /* 「稍后」预设的编辑区：平时只显示一排小标，点「改」展开。
   * 编辑结果整组提交——预设之间的顺序就是数字键位，不能单条乱换。 */
  const [editSnooze, setEditSnooze] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set())
  const [ackEpoch, setAckEpoch] = useState(0)
  const focusKey = useRef<string | null>(null)
  const ackBusy = useRef(false)
  const syncNowRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (ackEpoch === 0) return
    const key = focusKey.current
    focusKey.current = null
    if (!key || key === 'sync-now') {
      moveFocus(syncNowRef.current)
      return
    }
    moveFocus(document.querySelector<HTMLButtonElement>(`[data-ack-key="${CSS.escape(key)}"]`) ?? syncNowRef.current)
  }, [ackEpoch])

  const commitSnooze = (i: number, patch: { minutes?: number; hour?: number; minute?: number }): void => {
    if (!reminder) return
    onReminderConfigure?.({ snooze: reminder.snooze.map((o, k) => (k === i ? { ...o, ...patch } : o)) })
  }
  const commitSnoozeTime = (i: number, v: string): void => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(v)
    if (m) commitSnooze(i, { hour: Number(m[1]), minute: Number(m[2]) })
  }

  const acknowledge = (input: SyncAcknowledgeInput, nextKey: string | null, dismiss: () => void): void => {
    if (!onAcknowledge || ackBusy.current) return
    ackBusy.current = true
    void onAcknowledge(input).then(() => {
      focusKey.current = nextKey ?? 'sync-now'
      dismiss()
      setAckEpoch(n => n + 1)
    }, () => {
      /* 失败留在原行。toast 由 useSyncUi 弹出。 */
    }).finally(() => { ackBusy.current = false })
  }

  const protocolRows = syncStatus?.protocol
  const shown = !protocolRows ? [] : [
    ...protocolRows.rejections.filter(r => !r.identity || !dismissed.has(ackKey('rejection', r.identity))).map(r => ({
      kind: 'rejection' as const,
      identity: r.identity,
      label: syncEntryLabel(r),
      danger: true,
      hint: [`${syncEntryLabel(r)}：${syncRejectionReason(r.reason)}`, syncEvidence(r.evidence, r.field)].filter(Boolean).join('；'),
    })),
    ...protocolRows.conflicts.filter(r => !r.identity || !dismissed.has(ackKey('conflict', r.identity))).map(r => ({
      kind: 'conflict' as const,
      identity: r.identity,
      label: syncEntryLabel(r),
      danger: false,
      hint: [`${syncEntryLabel(r)}，原值已保留`, syncEvidence(r.evidence, r.field)].filter(Boolean).join('；'),
    })),
  ]

  /** 云盘那一行的结论。折叠起来时只显示这句。 */
  const cloudSummary = !syncOn
    ? '同步未开启'
    : sync?.hasPassword
      ? `已配置 · ${sync.user || '未填账号'}`
      : '云盘账号未填写完整'

  const groups = (
    <>
      {resendConfirm && stuck && <ConfirmDialog title="重新发送这批改动？" confirmText="重新发送"
        body={`手机端已 ${Math.floor(stuck.sinceMs / 3_600_000)} 小时没有确认收到。重新发送后，如果手机其实已经收到，会再收到一次；改动不会丢失。${stuck.backlogTrusted === true && stuck.backlog > 0 ? `后面还有 ${stuck.backlog} 条改动在等待。` : ''}`}
        onCancel={() => setResendConfirm(false)} onConfirm={() => { setResendConfirm(false); onAbandonPendingDelivery?.() }} />}

        <section className="set-group" id="set-general">
          <h2>常规</h2>
          <h3 className="set-sub">外观</h3>
          <div className="set-card">
          <Row label="主题" hint="纸色、暖墨，或跟随 Windows 外观">
            <span className="segment" role="group" aria-label="主题">
              <button aria-pressed={theme === 'light'} onClick={() => onTheme('light')}>纸色</button>
              <button aria-pressed={theme === 'dark'} onClick={() => onTheme('dark')}>暖墨</button>
              <button aria-pressed={theme === 'system'} onClick={() => onTheme('system')}>跟随系统</button>
            </span>
          </Row>
          </div>
        </section>

        {/* ── 同步：最常动的一组，放最前 ────────────────────── */}
        <section className="set-group" id="set-sync">
          <h2>与手机同步</h2>
          <div className="set-card">
          <Row label="与手机同步" hint="通过 123 云盘与手机交换改动">
            <Toggle on={syncOn} onChange={setSyncOn} label="与手机同步" />
          </Row>

          <Row label="多久同步一次" hint="分钟。填 0 就只在你按按钮时同步">
            <input className="set-input" type="number" min={0} max={1440}
              defaultValue={sync?.intervalMinutes ?? 2} disabled={!syncOn}
              onBlur={e => onSyncConfigure({ intervalMinutes: Number(e.target.value) })} />
          </Row>

          {/* 云盘那四项配一次就不用再看，折起来。 */}
          <Fold summary={<>云盘账号设置　<span className="set-muted">{cloudSummary}</span></>}>
            <Row label="云盘地址">
              <input className="set-input" defaultValue={sync?.baseUrl ?? ''} disabled={!syncOn}
                onBlur={e => onSyncConfigure({ baseUrl: e.target.value })} />
            </Row>
            <Row label="云盘上的文件夹">
              <input className="set-input" defaultValue={sync?.dir ?? ''} disabled={!syncOn}
                onBlur={e => onSyncConfigure({ dir: e.target.value })} />
            </Row>
            <Row label="账号">
              <input className="set-input" defaultValue={sync?.user ?? ''} placeholder="云盘账号"
                disabled={!syncOn} onBlur={e => onSyncConfigure({ user: e.target.value })} />
            </Row>
            <Row label="密码" danger={sync?.encryptionAvailable === false || sync?.passwordUndecryptable === true}
              hint={sync?.encryptionAvailable === false
                ? '这台电脑无法加密保存密码，每次启动都需要重新输入。'
                : sync?.passwordUndecryptable
                  ? '已保存的密码无法读取（可能更换过 Windows 用户或复制过数据），请重新输入。'
                  : '加密后存在这台电脑上，不会明文写进数据库'}>
              <input className="set-input" type="password" value={pwd} disabled={!syncOn}
                placeholder={sync?.hasPassword ? '已保存，留空则不修改'
                  : sync?.passwordUndecryptable ? '原密码无法读取，请重新输入' : '云盘密码'}
                onChange={e => setPwd(e.target.value)}
                onBlur={() => { if (pwd) { onSyncConfigure({ password: pwd }); setPwd('') } }} />
            </Row>
          </Fold>

          {/* 原来叫「只试跑，不写云盘」——那是实现者的说法。
              使用者要知道的只有一件事：改动会不会真的发到手机上。 */}
          <Row label="暂不向手机发送改动" danger={lockReason !== null || dryRunOnly}
            hint={lockReason === 'soak'
              ? '当前数据仅用于验证，已禁止向手机发送改动。'
              : lockReason === 'no-cutover'
                ? '尚未导入旧版数据。现在只检查连接，不会把改动发到手机。导入后才能关闭此开关。'
                : dryRunOnly
                  ? '打开时，这台电脑上的改动不会发到手机。旧版电脑端仍在使用时请保持打开。'
                  : '已关闭，改动会发到手机。请确认旧版电脑端已停用。'}>
            {/* 锁死时禁用。**留着能点但点了没反应是最糟的**——
                用户会以为自己关掉了，然后去等一个永远不会发生的同步。 */}
            <Toggle on={dryRunOnly} disabled={locked}
              onChange={v => onSyncConfigure({ dryRunOnly: v })}
              label="暂不向手机发送改动" />
          </Row>

          {syncStatus?.protocol && <>
            {/* 协商状态与协议版本挪进「运行状态 › 出问题时看这里」（T7）；
                同步页只留异常提示：暂缓/暂停的改动、没采用、冲突、卡住。 */}
            {!!syncStatus.gatedCount && <Row label="暂缓发送的改动" hint="手机端暂时无法接收，条件满足后自动发送。">
              <span className="set-value">{syncStatus.gatedCount} 条</span>
            </Row>}
            {syncStatus.protocol.paused?.map(p => <Row key={p.deliveryId} label="暂停的改动"
              hint={p.reason === 'FORCED_LEGACY_1_1' ? '兼容模式已打开，关闭后自动恢复'
                : p.reason === 'LOCAL_CAPABILITY_CHANGED' ? '电脑端同步设置有变化，正在重新连接'
                  : p.reason === 'USER_ABANDONED_DELIVERY' ? '已手动暂停，正在重新连接'
                    : '手机端版本有变化，正在重新连接'}><span className="set-value">{p.events} 条未发送</span></Row>)}
            {shown.length >= 2 && (
              <Row label="未处理的提示">
                <button className="btn" onClick={() => {
                  const keys = shown.flatMap(row => row.identity ? [ackKey(row.kind, row.identity)] : [])
                  acknowledge({ all: true }, null, () => setDismissed(prev => {
                    const next = new Set(prev)
                    for (const key of keys) next.add(key)
                    return next
                  }))
                }}>全部知道了</button>
              </Row>
            )}
            {shown.map((row, index) => {
              const key = row.identity ? ackKey(row.kind, row.identity) : `${row.kind}-${index}`
              const next = shown.slice(index + 1).find(item => item.identity)
              const nextKey = next?.identity ? ackKey(next.kind, next.identity) : null
              return (
                <Row key={key} label={row.kind === 'rejection' ? '这条没采用' : '两端同时改过'} danger={row.danger} hint={row.hint}>
                  <button className="btn" aria-label={`知道了：${row.label}`} data-ack-key={row.identity ? key : undefined}
                    onClick={() => {
                      if (!row.identity) return
                      acknowledge({ kind: row.kind, identity: row.identity }, nextKey, () => setDismissed(prev => new Set(prev).add(key)))
                    }}>知道了</button>
                </Row>
              )
            })}
          </>}

          <Row label="现在同步一次" labelRef={syncNowRef}
            hint={dryRunOnly
              ? '上方开关打开时只能检查连接，「立即同步」不可用。'
              : '「检查连接」只读不写，用来确认账号和云盘配置可用'}>
            <span className="set-actions">
              <button className="btn" disabled={!syncOn || syncStatus?.running === true}
                onClick={() => onSyncNow(true)}>检查连接</button>
              {/* **写闸开着时禁用而不是让它悄悄降级成试跑。**
                  按下去看到「成功」却什么都没写上去，比按不动糟得多。 */}
              <button className="btn" disabled={!syncOn || dryRunOnly || syncStatus?.running === true}
                onClick={() => onSyncNow(false)}>立即同步</button>
            </span>
          </Row>

          {/* 卡住的处置入口。
              **改成只在卡住时出现**（原先是常驻＋禁用）。
              原来的理由是「隐藏会让人真卡住时找不到」，但那条常驻的禁用行
              在 99% 的日子里都是噪声，而真卡住时托盘和同步状态都会同时报——
              找不到的风险其实由那两处兜住了。 */}
          {stuck && (
            <Row label="有改动未送达" danger
              hint={`手机端已 ${Math.floor(stuck.sinceMs / 3_600_000)} 小时没有确认，已重发 ${stuck.puts} 次；`
                + formatBacklog(stuck)}>
              <button
                className="btn danger"
                disabled={syncStatus?.running === true}
                onClick={() => setResendConfirm(true)}
              >重新发送</button>
            </Row>
          )}
          </div>
        </section>

        {/* ── 备份与导出 ──────────────────────────────────── */}
        <section className="set-group" id="set-backup">
          <h2>备份与导出</h2>
          <div className="set-card">
          <Row label="立即备份" hint="每天也会自动备一份，保留最近 14 份">
            <button className="btn" disabled={!backup || backup.running} onClick={onBackup}>
              {backup?.running ? '正在备份…' : '备份一次'}
            </button>
          </Row>
          <Row label="备份放在哪" hint="自动备份和手动备份分开保存。需要恢复时，请先退出闪记，再用备份文件替换数据文件。">
            <button className="btn" onClick={onOpenBackupDirectory}>打开备份目录</button>
          </Row>
          <Row label="导出" hint="CSV 给 Excel 做台账 · Markdown 给人看 · JSON 是事项快照（不含历史和同步记录，完整备份请用「备份」）">
            {/* 三个并排按钮（打磨 S6）：原来塞在分段控件里，看起来像一个没选中的单选 */}
            <span className="set-actions">
              <button className="b" onClick={() => onExport('csv')}>CSV</button>
              <button className="b" onClick={() => onExport('markdown')}>Markdown</button>
              <button className="b" onClick={() => onExport('json')}>JSON</button>
            </span>
          </Row>
          </div>
        </section>

        {/* ── 模板 ────────────────────────────────────────── */}
        <section className="set-group" id="set-templates">
          <h2>模板</h2>
          <div className="set-card">
          <Row label="已存的模板"
            hint="在列表中多选几条后点「存为模板」，之后可按今天的日期一次建好。">
            <span className="set-value">
              {templates.length === 0 ? '还没有模板' : `${templates.length} 个`}
            </span>
          </Row>
          {templates.map(t => (
            <Row key={t.id} label={t.name} hint={t.rows.map(r => r.text).join(' · ').slice(0, 60)}>
              <span className="set-actions">
                <button className="btn" onClick={() => onTemplateApply(t.id)}>
                  建 {t.rows.length} 条
                </button>
                <button className="btn danger" onClick={() => onTemplateDelete(t.id)}>删除</button>
              </span>
            </Row>
          ))}
          </div>
        </section>

        {/* ── 提醒（批次 6）：真设置，存 meta、只在本机、不同步。
             * reminder 为 null（远程页/还没拉回来）时整节禁用——
             * 不留「点了没反应」的假开关。 ── */}
        <section className="set-group" id="set-remind">
          <h2>提醒与系统</h2>
          <div className="set-callout">
            以下设置只对这台电脑生效。手机端的提醒需要在手机上单独设置。
          </div>
          <div className="set-card">
          <Row label="没理会时再响"
            hint="提醒卡片弹出后没理会，就隔一会儿再弹一次；弹满次数还没理会就标「提醒没回应」，托盘上挂小点">
            {reminder ? (
              <span className="set-inline">
                每
                <input className="set-input" type="number" min={1} max={1440}
                  defaultValue={reminder.renotifyEveryMin} key={`e${reminder.renotifyEveryMin}`}
                  onBlur={e => onReminderConfigure?.({ renotifyEveryMin: Number(e.target.value) })} />
                分钟，最多
                <input className="set-input" type="number" min={1} max={10}
                  defaultValue={reminder.renotifyMax} key={`m${reminder.renotifyMax}`}
                  onBlur={e => onReminderConfigure?.({ renotifyMax: Number(e.target.value) })} />
                次
              </span>
            ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          <Row label="「稍后」选项" hint="提醒卡片上按 1～5 选；改完立即生效">
            {reminder ? (
              <span className="set-actions">
                <span className="set-chips">
                  {reminder.snoozeLabels.map((l, i) => (
                    <span className="ch" key={`${i}:${l}`}><kbd>{i + 1}</kbd>{l}</span>
                  ))}
                </span>
                <button className="btn" onClick={() => setEditSnooze(v => !v)}>
                  {editSnooze ? '收起' : '改'}
                </button>
              </span>
            ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          {editSnooze && reminder && (
            <div className="set-edit">
              {reminder.snooze.map((o, i) => (
                <div className="snz" key={i}>
                  <kbd>{i + 1}</kbd>
                  {o.kind === 'minutes' ? (
                    <>再过
                      <input className="set-input" type="number" min={1} max={43200}
                        defaultValue={o.minutes} key={`${i}-m${o.minutes}`}
                        onBlur={e => commitSnooze(i, { minutes: Number(e.target.value) })} />
                      分钟</>
                  ) : (
                    <>{o.kind === 'todayAt' ? '今天' : '明天'}
                      <input className="set-input" type="time"
                        defaultValue={`${String(o.hour ?? 0).padStart(2, '0')}:${String(o.minute ?? 0).padStart(2, '0')}`}
                        key={`${i}-t${o.hour}:${o.minute}`}
                        onBlur={e => commitSnoozeTime(i, e.target.value)} /></>
                  )}
                  <span className="set-muted">卡片上显示「{reminder.snoozeLabels[i]}」</span>
                </div>
              ))}
            </div>
          )}
          <Row label="早上汇总" hint="每天到点弹一条汇总卡：今天的事、今天的提醒、之前没做完的">
            {reminder ? (
              <>
                <input className="set-input" type="time"
                  defaultValue={reminder.morningAt} key={`a${reminder.morningAt}`}
                  onBlur={e => { if (e.target.value) onReminderConfigure?.({ morningAt: e.target.value }) }} />
                <Toggle on={reminder.morningOn} label="早上汇总"
                  onChange={v => onReminderConfigure?.({ morningOn: v })} />
              </>
            ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          <Row label="系统通知" hint="弹提醒卡片的同时发一条 Windows 通知；点通知会把卡片叫到最前。关了它只弹卡片">
            {reminder
              ? <Toggle on={reminder.osNotify} label="系统通知"
                  onChange={v => onReminderConfigure?.({ osNotify: v })} />
              : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          <Row label="点 ✕ 会收进托盘，从托盘菜单退出" />
          <Row label="开机自动启动：请在 Windows 设置 › 启动应用里设置" />
          </div>
        </section>

        {/* ── 远程访问 ────────────────────────────────────── */}
        <section className="set-group" id="set-remote">
          <h2>用手机浏览器打开</h2>
          <div className="set-card">
          <Row label="允许其他设备访问" hint="同一个 Wi-Fi 下，别的设备用浏览器就能打开这台电脑上的界面。默认关闭">
            <Toggle on={remote?.running ?? false}
              onChange={v => onRemoteConfigure({ enabled: v })}
              label="允许其他设备访问" />
          </Row>

          <Fold summary={<>访问设置与状态　<span className="set-muted">
            {remote?.running ? `开着 · ${remote.sessions.length} 个设备连着` : '远程访问未开启'}
          </span></>}>
            <div className="set-callout">
              使用加密连接。首次打开时浏览器会提示「不安全」，选择继续即可；
              如果之后再次出现此提示，说明证书已变化，请先确认原因。
              云盘账号、导出和此开关无法通过远程修改。
            </div>
            <Row label="访问口令" hint="和云盘密码是两回事，这个只用来验证访问者">
              <span className="set-actions">
                <input className="set-input" type="password" value={remotePwd}
                  onChange={e => setRemotePwd(e.target.value)} placeholder="输入新口令" />
                <button className="btn" disabled={remotePwd.length < 8}
                  onClick={() => { onRemoteConfigure({ password: remotePwd }); setRemotePwd('') }}>
                  {remotePwd.length < 8 ? '至少 8 位' : '设置'}
                </button>
              </span>
            </Row>
            <Row label="端口" hint="默认 8443">
              <input className="set-input port" type="number" min={1024} max={65535}
                defaultValue={remote?.port ?? 8443}
                onBlur={e => onRemoteConfigure({ port: Number(e.target.value) })} />
            </Row>
            <Row label="用这个地址打开">
              <span className="set-value">
                {remote?.running && remote.urls.length > 0
                  ? remote.urls.map(u => <code className="path" key={u}>{u}</code>)
                  : <span className="set-muted">
                      {remote?.lastError ? '远程访问未能开启，请重试。' : '远程访问未开启'}
                    </span>}
              </span>
            </Row>
            {/* §10.5.7 的裁定：**开着的端口必须看得见状态**。
                不为防攻击 —— 是为了三个月后你还知道它开着。 */}
            {remote?.running && (
              <>
                <Row label="现在谁连着">
                  <span className="set-value">
                    {remote.sessions.length === 0
                      ? '无人连接'
                      : remote.sessions.map(x => `${x.peer}（${sinceText(x.sinceMs)}）`).join('、')}
                  </span>
                </Row>
                <Row label="最近一次访问" danger={remote.failedLogins > 0}>
                  <span className="set-value">
                    {remote.lastAccessMs ? sinceText(remote.lastAccessMs) : '还没有过'}
                    {remote.failedLogins > 0 && (
                      <b>　最近 {remote.failedLogins} 次登录失败</b>
                    )}
                  </span>
                </Row>
                <Row label="证书指纹" hint="可用于核对所连接的是不是这台电脑。">
                  <code className="path wrap">
                    {remote.fingerprint || '（未生成）'}
                  </code>
                </Row>
              </>
            )}
          </Fold>
          </div>
        </section>

        {/* ── 运行状态与诊断：v4 最上方放版本，诊断默认展开 ───── */}
        <section className="set-group" id="set-status">
          <h2>运行状态</h2>
          <div className="about-id">
            <img src={logoUrl} width={44} height={44} alt="" />
            {/* 版本号从 package.json 来，构建期注入，全页只显示这一处（m10） */}
            <div><b>闪记</b><span className="num">版本 {APP_VERSION}</span></div>
          </div>
          <div className="set-card">
          <Fold open summary={<>出问题时看这里　<span className="set-muted">
            {syncStatus?.running ? '正在同步…' : (syncStatusText(syncStatus) || '尚未同步')}
          </span></>}>
            <Row label="上次同步">
              <span className="set-value">
                {syncStatus?.running ? '正在同步…' : (syncStatusText(syncStatus) || '尚未同步')}
              </span>
            </Row>
            {!stuck && (
              <Row label="有没有改动卡住">
                <span className="set-value">当前没有卡住的批次</span>
              </Row>
            )}
            <Row label="数据存在哪">
              <code className="path">{backup?.dataPath ?? '正在读取…'}</code>
            </Row>
            <Row label="本地数据">
              <span className="set-value num">
                {backup ? `${backup.itemCount} 条事项 · ${formatBytes(backup.dbSizeBytes)}` : '状态读取失败'}
              </span>
            </Row>
            <Row label="上次自动备份">
              <span className="set-value">
                {backup?.automatic.lastSuccessAtMs
                  ? `${sinceText(backup.automatic.lastSuccessAtMs)}${backup.automatic.exists ? '' : ' · 文件缺失'}`
                  : '尚无成功自动备份'}
              </span>
            </Row>
            <Row label="上次手动备份">
              <span className="set-value">
                {backup?.manual.lastSuccessAtMs
                  ? `${sinceText(backup.manual.lastSuccessAtMs)}${backup.manual.exists ? '' : ' · 文件缺失'}`
                  : '尚无成功手动备份'}
              </span>
            </Row>
            {backup?.lastError && (
              <Row label="最近备份错误" danger>
                <span className="set-value">{'备份没有完成，请重试。'}</span>
              </Row>
            )}
          </Fold>
          {/* T7：协议开关和状态单独收进「了解更多」，默认收起；
              同步页只留异常提示。写入、同步中禁用的行为不变。 */}
          <Fold summary={<>了解更多　<span className="set-muted">同步协议与连接细节</span></>}>
            {/* 协商状态只在同步开着且配置齐全时才有意义；没开/没配时整行不显示。 */}
            {syncStatus?.protocol && !!syncStatus.syncConfigured && (
              <Row label="手机端连接"
                hint={syncStatus.protocol.pausedCount ? `${syncStatus.protocol.pausedCount} 批改动已暂停发送` : undefined}>
                <span className="set-value">{syncStatus.protocol.pausedCount ? '已暂停发送'
                  : (syncStatus.protocol.forceLegacy11 ?? sync?.forceLegacy11) ? '兼容模式'
                  : syncStatus.protocol.protocolState === 'ACTIVE' ? '正常'
                  : syncStatus.protocol.protocolState === 'INACTIVE' ? '等待手机端升级'
                  : '正在连接手机端'}</span>
              </Row>
            )}
            <Row label="兼容旧版手机端"
              hint="手机端未升级时打开。打开后，归属和「哪天做」只保存在电脑上，部分改动暂停发送，关闭后自动恢复。">
              <Toggle on={sync?.forceLegacy11 ?? false} disabled={!sync || syncStatus?.running === true}
                onChange={v => onSyncConfigure({ forceLegacy11: v })} label="兼容旧版手机端" />
            </Row>
          </Fold>
          </div>
        </section>

        {/* ── 危险操作 ────────────────────────────────────── */}
        {showDangerSettings() && <section className="set-group danger-group" id="set-danger">
          <h2>危险操作</h2>
          <div className="set-callout warn">
            下面两项会动生产数据。<b>任何时刻只能有一个程序写这个库</b>——
            执行前确认旧版电脑端没有开着。
          </div>
          <div className="set-card">
          <Row label="从旧库重新导入" hint="会清空当前库后重建" danger>
            <span className="set-muted">开发占位，请勿覆盖当前数据库</span>
          </Row>
          <Row label="从备份恢复" hint="选一份备份覆盖当前库" danger>
            <span className="set-muted">开发占位；请退出应用后按文档手工恢复</span>
          </Row>
          </div>
        </section>}

        <CaptureSection client={captureClient ?? null} />
        <WidgetSection client={captureClient ?? null} />
        <AiSection client={aiClient ?? null} />
    </>
  )
  return groups
}

/** 「3 分钟前」这种。设置页里只要个量级，不需要精确到秒。 */
function sinceText(ms: number): string {
  const d = Date.now() - ms
  if (d < 60_000) return '刚刚'
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`
  if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`
  return `${Math.floor(d / 86400_000)} 天前`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/* ── 随手记（P1 批次 7）──────────────────────────────────────────
 * 照 v3 `#set/general` 的「随手记」两行：唤起快捷键（显示 + 重新录制）、默认记到。
 * 设置存在 main 的 meta 里，只在本机、不同步；读写走 capture.settings / capture.configure /
 * capture.record（全是 local-only），做法同提醒一节。
 *
 * 录制：
 *   · 格式规矩只有一处——core 的 captureShortcutProblem（main 注册前也用它）；
 *   · 合格就立刻交给 main 试注册：成功就换，失败当场提示「X 已被别的软件占用，换一个」，
 *     旧的原样生效、继续录制；Esc 取消；
 *   · 被别的软件用系统热键拿走的组合，按下那一下根本到不了页面，main 也就没机会试注册：
 *       - 松开能收到的，松开时补认一次（keydown 已经认过的不重复发）；
 *       - 按下、松开都收不到的（实机：Ctrl+Alt+Space），页面只看得见修饰键起落——
 *         这时当场提示「只收到了 Ctrl+Alt…多半已被别的软件占用，换一个」。 */

/** 快捷键录制：试注册→成功换/失败报，全按 captureShortcutProblem 的规矩走。
 *  随手记和桌面组件共用这一个——方法名是唯一的区别。 */
function useShortcutRecorder<V extends { accelerator: string | null; status: string }>(
  client: AppClient | null,
  method: 'capture.record' | 'widget.record',
  apply: (v: V) => void,
) {
  const [recording, setRecording] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const seenDown = useRef(new Set<string>())
  const busy = useRef(false)
  /* apply 是调用处现写的 lambda，存 ref——不让它进 effect 依赖里反复拆装监听 */
  const applyRef = useRef(apply)
  useEffect(() => { applyRef.current = apply })

  useEffect(() => {
    if (!recording || !client) return
    const attempt = (combo: string): void => {
      const why = captureShortcutProblem(combo)
      if (why) { setMsg({ ok: false, text: why }); return }
      if (busy.current) return
      busy.current = true
      void client.mutate<{ ok: boolean; message?: string; settings: V }>(
        method, { accelerator: combo })
        .then(r => {
          applyRef.current(r.settings)
          if (r.ok) {
            setRecording(false)
            setMsg({ ok: true, text: `已换成 ${combo}，立即生效` })
          } else {
            setMsg({ ok: false, text: `${combo} 没注册上，换一个` })
          }
        })
        .catch(() => setMsg({ ok: false, text: '没录上，再试一次' }))
        .finally(() => { busy.current = false })
    }
    /* 这一轮（从第一个修饰键按下到全部松开）见过哪些修饰键、有没有见到普通键 */
    let mods = new Set<string>()
    let sawKey = false
    const onDown = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') { setRecording(false); setMsg(null); return }
      const mod = MOD_OF[e.key]
      if (mod) { mods.add(mod); return }
      sawKey = true
      const combo = comboFromKey(e)
      if (!combo) return
      seenDown.current.add(e.code)
      attempt(combo)
    }
    const onUp = (e: KeyboardEvent): void => {
      if (e.code && seenDown.current.has(e.code)) { seenDown.current.delete(e.code); return }
      const combo = comboFromKey(e)
      if (combo) {
        sawKey = true
        e.preventDefault()
        attempt(combo)
        return
      }
      /* 修饰键全松开了、整轮一个普通键都没见到：按下和松开都被别的软件的系统热键吞了
       * （这类组合根本到不了页面，main 也就没机会试注册）——当场说一声 */
      if (MOD_OF[e.key] && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const seen = CAPTURE_MOD_ORDER.filter(m => mods.has(m))
        if (!sawKey && (mods.has('Ctrl') || mods.has('Alt'))) {
          setMsg({ ok: false, text: `只检测到 ${seen.join('+')}。这个组合可能已被其他软件占用，请换一个。` })
        }
        mods = new Set()
        sawKey = false
      }
    }
    seenDown.current.clear()
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
    }
  }, [recording, client, method])

  return {
    recording,
    toggle: () => { setMsg(null); setRecording(r => !r) },
    msg,
    /* 非录制的写失败也走这条 callout（默认记到/组件设置没落库——r2-N3 恢复提示） */
    fail: (text: string) => { setMsg({ ok: false, text }) },
  }
}

/** 录制行内 UI：kbd 显示当前键 + 重新录制按钮 + 消息。两节共用。
 *  msg 摆在 Row 外面（set-callout 本来就是整行 callout），不在 value 区里挤。 */
function ShortcutRow({ view, recording, onToggle }: {
  view: { accelerator: string | null } | null
  recording: boolean
  onToggle: () => void
}) {
  return view ? (
    <>
      {recording && <span className="set-value">请按下新的组合键…（Esc 取消）</span>}
      {view.accelerator && (
        <span className="set-chips" aria-label={`当前快捷键 ${view.accelerator}`}>
          <span className="ch">{view.accelerator.split('+').map(k => <kbd key={k}>{k}</kbd>)}</span>
        </span>
      )}
      <button className="btn" onClick={onToggle}>
        {recording ? '取消' : '重新录制'}
      </button>
    </>
  ) : <span className="set-value set-muted">只在这台电脑上可调</span>
}

function ShortcutMsg({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null
  return <div className={`set-callout${msg.ok ? '' : ' err'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>
}

interface CaptureSettingsView {
  accelerator: string | null
  status: 'ok' | 'all-taken' | 'taken'
  defaultSide: 'follow' | 'work' | 'daily'
}

/** 修饰键：KeyboardEvent.key → 组合键写法里的名字 */
const MOD_OF: Record<string, string> = { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift' }
const CAPTURE_MOD_ORDER = ['Ctrl', 'Alt', 'Shift']

const CAPTURE_SIDES: { v: CaptureSettingsView['defaultSide']; label: string }[] = [
  { v: 'follow', label: '跟着主窗口' }, { v: 'work', label: '工程' }, { v: 'daily', label: '日常' },
]

function CaptureSection({ client }: { client: AppClient | null }) {
  const [view, setView] = useState<CaptureSettingsView | null>(null)
  const rec = useShortcutRecorder<CaptureSettingsView>(client, 'capture.record', v => setView(v))

  useEffect(() => {
    if (!client) return
    let alive = true
    void client.request<CaptureSettingsView>('capture.settings')
      .then(v => { if (alive) setView(v) })
      .catch(() => { /* 拿不到就显示「只在这台电脑上可调」 */ })
    return () => { alive = false }
  }, [client])

  const configure = (defaultSide: CaptureSettingsView['defaultSide']): void => {
    if (!client) return
    void client.mutate<CaptureSettingsView>('capture.configure', { defaultSide })
      .then(setView)
      .catch(() => rec.fail('默认记到没能保存'))
  }

  const hint = view?.status === 'all-taken'
    ? '默认快捷键都被占用了，请录一个'
    : view?.status === 'taken' && view.accelerator
      ? `${view.accelerator} 这次没注册上（可能被别的软件占用），请重录一个`
      : '在任何软件里按下，弹出随手记小窗'

  return (
    <section className="set-group" id="set-capture">
      <h2>随手记</h2>
      <div className="set-card">
      <Row label="唤起快捷键" hint={hint}>
        <ShortcutRow view={view} recording={rec.recording} onToggle={rec.toggle} />
      </Row>
      <ShortcutMsg msg={rec.msg} />
      <Row label="默认记到" hint="跟着主窗口当前所在的一边；问题一律归工程">
        {client && view ? (
          <span className="segment" role="group" aria-label="默认记到">
            {CAPTURE_SIDES.map(o => (
              <button key={o.v} aria-pressed={view.defaultSide === o.v} onClick={() => configure(o.v)}>{o.label}</button>
            ))}
          </span>
        ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
      </Row>
      </div>
    </section>
  )
}

/* ── 桌面组件（P4）─────────────────────────────────────────────
 * 照随手记那节的写法：唤起快捷键（显示 + 重新录制）、显示/隐藏、置顶。
 * 偏好存在 main 的 meta（widget_prefs / widget_shortcut），只在本机、不同步；
 * 读写走 widget.settings / widget.configure / widget.record（全是 local-only）。 */

interface WidgetSettingsViewLite {
  accelerator: string | null
  status: 'ok' | 'all-taken' | 'taken'
  view: 'quad' | 'month'
  domain: 'work' | 'daily' | 'all'
  pinned: boolean
  open: boolean
  theme: string
}

function WidgetSection({ client }: { client: AppClient | null }) {
  const [view, setView] = useState<WidgetSettingsViewLite | null>(null)
  const rec = useShortcutRecorder<WidgetSettingsViewLite>(client, 'widget.record', v => setView(v))

  useEffect(() => {
    if (!client) return
    let alive = true
    const load = (): void => {
      void client.request<WidgetSettingsViewLite>('widget.settings')
        .then(v => { if (alive) setView(v) })
        .catch(() => { /* 拿不到就显示「只在这台电脑上可调」 */ })
    }
    load()
    /* 组件被托盘/快捷键/✕ 开合、图钉切置顶，主进程都会广播 change——
     * 订阅它重读 widget.settings，开关才跟得上实际状态（r2-I6）。卸载退订。 */
    const off = client.subscribe(load)
    return () => { alive = false; off() }
  }, [client])

  const configure = (patch: { pinned?: boolean; open?: boolean }): void => {
    if (!client) return
    void client.mutate<WidgetSettingsViewLite>('widget.configure', patch)
      .then(setView)
      .catch(() => rec.fail('桌面组件设置没能保存'))
  }

  const hint = view?.status === 'all-taken'
    ? '默认快捷键被占用了，请录一个'
    : view?.status === 'taken' && view.accelerator
      ? `${view.accelerator} 这次没注册上（可能被别的软件占用），请重录一个`
      : '在任何软件里按下，开合桌面组件'

  return (
    <section className="set-group" id="set-widget">
      <h2>桌面组件</h2>
      <div className="set-card">
      <Row label="开合快捷键" hint={hint}>
        <ShortcutRow view={view} recording={rec.recording} onToggle={rec.toggle} />
      </Row>
      <ShortcutMsg msg={rec.msg} />
      <Row label="显示桌面组件" hint="四象限/月历小窗；关掉了托盘菜单也能再叫出来">
        {client && view ? (
          <Toggle on={view.open} onChange={on => configure({ open: on })} label="显示桌面组件" />
        ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
      </Row>
      <Row label="总在最前" hint="置顶时盖在别的窗口上面；组件上的图钉是同一个开关">
        {client && view ? (
          <Toggle on={view.pinned} onChange={on => configure({ pinned: on })} label="总在最前" />
        ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
      </Row>
      </div>
    </section>
  )
}
