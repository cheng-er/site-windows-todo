import { ConfirmDialog } from './Popover'
import { useEffect, useState } from 'react'
import type { Template } from '../types'
import type { RemoteStatusView } from '../lib/remote-ui'
import type { ReminderSettingsView } from '../lib/queries'
import type { SyncAcknowledgeInput } from '../lib/sync-ui'
import type { AppClient } from '@core/client.ts'
import { GeneralSection } from './SettingsSystem'
import { SyncSection } from './settings/SyncSection'
import { BackupSection } from './settings/BackupSection'
import { TemplatesSection } from './settings/TemplatesSection'
import { RemindSection } from './settings/RemindSection'
import { RemoteSection } from './settings/RemoteSection'
import { StatusSection } from './settings/StatusSection'
import { AdvancedSection } from './settings/AdvancedSection'
import { CaptureSection } from './settings/CaptureSection'
import { WidgetSection } from './settings/WidgetSection'
import type {
  BackupStatusView, ExportOutcome, LatestCheckedView, SyncSettingsView, SyncStatusView,
} from './settings/shared'

/* 对外的界面形状仍从这里导出（App、测试的导入路径不变）；定义在 ./settings/shared。 */
export type {
  SyncSettingsView, SyncStatusView, BackupStatusView, CsvWarningView, ExportOutcome,
  LatestCheckedView, DataCheckView, RecheckView,
} from './settings/shared'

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
 *
 * ## 拆文件（整理批 T2-2）
 *
 * 各段搬进 ./settings/，每段一个文件；这里只做组装：props 透传、段顺序不变。
 * 跨段或必须留在顶层的状态留在这里：
 *   · 「重新发送」确认框——渲染在各段之前，按钮在同步段里；
 *   · 「最近一份检查通过的备份」的读取 effect 与刷新计数——留在顶层，effect 执行先后不变。
 */

export function SettingsView({
  sync, syncStatus, onSyncConfigure, onSyncNow, onAcknowledge, onExport,
  templates, onTemplateApply, onTemplateDelete, remote, onRemoteConfigure,
  backup, onBackup, onOpenBackupDirectory, onAbandonPendingDelivery,
  reminder, onReminderConfigure,
  captureClient, aiClient, systemClient,
  dataClient, backupSectionOpen, onBackupStatusChanged, onNotice,
}: {
  sync: SyncSettingsView | null
  syncStatus: SyncStatusView | null
  onSyncConfigure: (patch: Record<string, unknown>) => void
  onSyncNow: (dryRun: boolean) => void
  onAcknowledge?: (input: SyncAcknowledgeInput) => Promise<void>
  onAbandonPendingDelivery?: () => void
  /** 导出三个格式。返回完整快照导出后需要展示的信息（CSV 超长清单）。
   *  返回值是 Promise 时界面会用它做防重复点击的忙态窗口。 */
  onExport: (format: 'csv' | 'markdown' | 'json') => Promise<ExportOutcome | null> | void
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
  /** 1.4.4 B5b：开机自启、关闭方式走的本机通道（app.autostart.* / app.getUiState / app.setUiState）。
   *  null/不传 = 远程页，「常规」只显示「只在这台电脑上可调」。 */
  systemClient?: AppClient | null
  /** 数据完整性通道（1.4.3 C 批：data.check / export.dataPackage / backup.recheck /
   *  backup.latestChecked，全部 local-only）。null/不传 = 远程页——入口整组不出现。 */
  dataClient?: AppClient | null
  /** 「备份与导出」分节当前是否打开；打开才重算「最近一份检查通过的备份」。 */
  backupSectionOpen?: boolean
  /** 核实完成等需要刷新 `backup.status` 时回调宿主。 */
  onBackupStatusChanged?: () => void
  /** 全局提示（宿主的 toast）。设置已经关掉后才落定的失败——例如关设置时补发的不透明度尾值——
   *  本节已经不在了，只能走这里告诉用户（1.4.4 B5b 返工 r1 I-2）。 */
  onNotice?: (text: string) => void
}) {
  const stuck = syncStatus?.stuck ?? null
  const [resendConfirm, setResendConfirm] = useState(false)
  const [latest, setLatest] = useState<{ loading: boolean; value: LatestCheckedView | null } | null>(null)
  const [integrityTick, setIntegrityTick] = useState(0)

  /* 「最近一份检查通过的备份」每次打开分节都真实重算摘要；
   * 备份完成（lastSuccessAtMs 变化）与核实完成（tick）也各取一次。不轮询。 */
  const lastAutoSuccessMs = backup?.automatic?.lastSuccessAtMs ?? null
  useEffect(() => {
    if (!dataClient || !backupSectionOpen) return
    let alive = true
    setLatest(v => ({ loading: true, value: v?.value ?? null }))
    void dataClient.request<LatestCheckedView | null>('backup.latestChecked', {})
      .then(v => { if (alive) setLatest({ loading: false, value: v }) })
      .catch(e => { console.warn('核对最近备份原始诊断：', e); if (alive) setLatest({ loading: false, value: null }) })
    return () => { alive = false }
  }, [dataClient, backupSectionOpen, lastAutoSuccessMs, integrityTick])

  const groups = (
    <>
      {resendConfirm && stuck && <ConfirmDialog title="重新发送这批改动？" confirmText="重新发送"
        body={`手机端已 ${Math.floor(stuck.sinceMs / 3_600_000)} 小时没有确认收到。重新发送后，如果手机其实已经收到，会再收到一次；改动不会丢失。${stuck.backlogTrusted === true && stuck.backlog > 0 ? `后面还有 ${stuck.backlog} 条改动在等待。` : ''}`}
        onCancel={() => setResendConfirm(false)} onConfirm={() => { setResendConfirm(false); onAbandonPendingDelivery?.() }} />}

        {/* 1.4.4 B5b：「启动 / 关闭」两组接手 B1 临时挪进来的两句说明（托盘、开机自启），照方向稿 N02。 */}
        <GeneralSection client={systemClient ?? null} />

        {/* ── 同步：最常动的一组，放最前 ────────────────────── */}
        <SyncSection sync={sync} syncStatus={syncStatus} onSyncConfigure={onSyncConfigure} onSyncNow={onSyncNow}
          onAcknowledge={onAcknowledge} onResend={() => setResendConfirm(true)} />

        {/* ── 备份与数据 ──────────────────────────────────── */}
        <BackupSection backup={backup} onBackup={onBackup} onOpenBackupDirectory={onOpenBackupDirectory}
          onExport={onExport} dataClient={dataClient} onBackupStatusChanged={onBackupStatusChanged}
          latest={latest} onRechecked={() => setIntegrityTick(n => n + 1)} />

        {/* ── 模板 ────────────────────────────────────────── */}
        <TemplatesSection templates={templates} onTemplateApply={onTemplateApply} onTemplateDelete={onTemplateDelete} />

        {/* ── 提醒（批次 6）：真设置，存 meta、只在本机、不同步。
             * reminder 为 null（远程页/还没拉回来）时整节禁用——
             * 不留「点了没反应」的假开关。 ── */}
        <RemindSection reminder={reminder} onReminderConfigure={onReminderConfigure} />

        {/* ── 远程访问 ────────────────────────────────────── */}
        <RemoteSection remote={remote} onRemoteConfigure={onRemoteConfigure} />

        {/* ── 运行状态与诊断：v4 最上方放版本，诊断默认展开 ───── */}
        <StatusSection syncStatus={syncStatus} backup={backup} dataClient={dataClient} />

        {/* ── 高级（1.4.4 B5b）：AI、同步协议细节，开发期另有危险操作 ── */}
        <AdvancedSection aiClient={aiClient} sync={sync} syncStatus={syncStatus} onSyncConfigure={onSyncConfigure} />

        <CaptureSection client={captureClient ?? null} />
        <WidgetSection client={captureClient ?? null} onNotice={onNotice} />
    </>
  )
  return groups
}
