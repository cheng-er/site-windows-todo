/* 同步的界面接线
 *
 * 设置页只需要三件事：**当前配置 · 当前状态 · 两个按钮**。
 * 配置与「立即同步」都是 `local-only` 的 RPC（`core/src/rpc.ts` 里标的），
 * 所以这个模块只在桌面端有意义——阶段 4 的远程浏览器调不到，
 * 那正是设计意图：云盘凭据不该经远程改。
 */

import { useCallback, useEffect, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { ClientError } from '@core/client.ts'
import { rpcErrorText } from './errors'
import { syncStatusText } from '@core/sync/status-text.ts'
import type { ToastFn } from './assist'
import type { SyncSettingsView, SyncStatusView } from '../components/SettingsView'
export function syncRejectionReason(reason: string): string {
  const labels: Record<string,string> = { ISSUE_MUST_BE_WORK: '问题只能归工程', VERSION_COLLISION: '同一版本出现了不同值',
    TARGET_MISSING: '目标事项不存在', TARGET_DELETED: '目标事项已删除', TARGET_ARCHIVED: '目标事项已归档',
    TARGET_CLOSED: '目标事项已闭环', TYPE_NOT_SCHEDULABLE: '记录不能设置截止日或提醒', TYPE_CONFLICT: '事项类型冲突',
    INVALID_LEGACY_MY_DAY_DATE: '旧版「哪天做」日期无效，请修正' }
  return labels[reason] ?? reason
}

export function syncEvidence(evidence: string, field: string | null): string {
  const value = (entry: Record<string, unknown> | undefined): string | null => {
    if (!entry || typeof entry!=='object' || Array.isArray(entry)) return null
    const raw = Object.hasOwn(entry,'value') ? entry.value : entry[field === 'my_day' ? 'my_day_date' : field ?? '']
    return raw === undefined ? null : raw === null ? '已清空' : raw === 'work' ? '工程' : raw === 'daily' ? '日常' : String(raw)
  }
  try {
    const e = JSON.parse(evidence)
    return [[ '电脑上的值', value(e.local) ], [ '手机提交的值', value(e.incoming) ], [ '采用的值', value(e.adopted) ],
      [ '未采用的内容', value(e.event?.payload) ?? (Object.hasOwn(e,'field') ? value(e) : null) ], [ '迁移前的值', e.original_value ]]
      .filter(([,v]) => v !== null && v !== undefined).map(([label,v]) => `${label}：${v}`).join('；')
  } catch { return '证据无法读取，请保留数据并检查' }
}

/** 卡住面板上的积压文案。不可信时不许把「我不知道」显示成 0。 */
export function formatBacklog(stuck: { backlog: number; backlogTrusted?: boolean }): string {
  return stuck.backlogTrusted === false
    ? '后面还有多少条改动在等待，暂时算不准。'
    : `后面还有 ${stuck.backlog} 条改动等待发送。`
}

/** main 主动推的同步状态。与「缓存失效」广播分开——那是两件事。 */
function onSyncStatus(cb: (s: SyncStatusView) => void): () => void {
  const api = (window as { api?: { onSyncStatus?: (c: (s: SyncStatusView) => void) => () => void } }).api
  if (!api?.onSyncStatus) return () => {}
  return api.onSyncStatus(cb)
}

export type SyncAcknowledgeInput =
  | { kind: 'rejection' | 'conflict'; identity: string }
  | { all: true }

export interface SyncUi {
  settings: SyncSettingsView | null
  status: SyncStatusView | null
  configure: (patch: Record<string, unknown>) => void
  runNow: (dryRun: boolean) => void
  abandonPendingDelivery: () => void
  acknowledge: (input: SyncAcknowledgeInput) => Promise<void>
}

export function useSyncUi(client: AppClient, toast: ToastFn): SyncUi {
  const [settings, setSettings] = useState<SyncSettingsView | null>(null)
  const [status, setStatus] = useState<SyncStatusView | null>(null)

  const refresh = useCallback(() => {
    void client.request<SyncSettingsView>('sync.settings', {})
      .then(setSettings)
      /* 远程浏览器（阶段 4）调这个会拿到 FORBIDDEN —— 那是对的，
       * 界面上就不显示同步设置，不该弹错误吓人。 */
      .catch((e: unknown) => { if (!(e instanceof ClientError && e.code === 'FORBIDDEN')) setSettings(null) })
    void client.request<SyncStatusView>('sync.status', {}).then(setStatus).catch(() => {})
  }, [client])

  useEffect(() => { refresh() }, [refresh])
  useEffect(() => onSyncStatus(setStatus), [])

  const configure = useCallback((patch: Record<string, unknown>) => {
    void client.mutate<SyncSettingsView>('sync.configure', patch)
      .then(s => {
        setSettings(s)
        void client.request<SyncStatusView>('sync.status', {}).then(setStatus).catch(() => {})
      })
      .catch((e: unknown) => toast(rpcErrorText(e, '保存同步设置失败'), { tone: 'error' }))
  }, [client, toast])

  const runNow = useCallback((dryRun: boolean) => {
    void client.mutate<SyncStatusView>('sync.runNow', { dryRun })
      .then(s => {
        setStatus(s)
        // 检查连接的结果值得单独说一句：用户按它就是想知道配置对不对
        /* 只有 FAILURE 算检查失败（与托盘「同步失败」同一口径）；其余结局是中性结论 */
        if (dryRun) {
          const text = s.lastOutcome === 'SUCCESS' ? '检查完成' : syncStatusText(s) || '检查完成'
          if (s.lastOutcome === 'FAILURE') toast(text, { tone: 'error' })
          else toast(text)
        }
      })
      .catch((e: unknown) => toast(rpcErrorText(e, '同步失败'), { tone: 'error' }))
  }, [client, toast])

  /* 把「这条没采用 / 两端同时改过」标成已处理。失败必须抛出去，设置页才留得住那一行。 */
  const acknowledge = useCallback(async (input: SyncAcknowledgeInput) => {
    try {
      await client.mutate('sync.acknowledge', input)
    } catch (e: unknown) {
      toast(rpcErrorText(e, '没能标成已处理'), { tone: 'error' })
      throw e
    }
    try {
      setStatus(await client.request<SyncStatusView>('sync.status', {}))
    } catch { /* 主进程还会推一次状态 */ }
  }, [client, toast])

  /* 放弃待确认批次。**只有设置页那个按钮会调到这里**，
   * 且按钮自己已经弹过二次确认——这一层不再重复确认，只负责发请求与回报结果。 */
  const abandonPendingDelivery = useCallback(() => {
    void client.mutate<{
      abandoned: boolean; deliveryId: string | null; events: number
      reason?: 'running' | 'none'
    }>('sync.abandonPendingDelivery', {})
      .then(r => {
        /* 三种结果要分开说。**「同步正在跑」被主进程挡下时不能报成
         * 「没有待发批次」**——那句话是假的，而且会让人以为问题已经没了。
         * deliveryId 是内部编号，只进日志（A61）。 */
        toast(r.abandoned
          ? `已重新发送 ${r.events} 条改动。`
          : r.reason === 'running'
            ? '正在同步，请稍后再试。'
            : '当前没有待发送的改动')
        void client.request<SyncStatusView>('sync.status', {}).then(setStatus).catch(() => {})
      })
      .catch((e: unknown) => toast(rpcErrorText(e), { tone: 'error' }))
  }, [client, toast])

  return { settings, status, configure, runNow, abandonPendingDelivery, acknowledge }
}
