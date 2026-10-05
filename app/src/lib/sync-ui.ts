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
import type { SyncSettingsView, SyncStatusView } from '../components/SettingsView'
export function syncRejectionReason(reason: string): string {
  const labels: Record<string,string> = { ISSUE_MUST_BE_WORK: '问题只能归工程', VERSION_COLLISION: '同一版本出现了不同值',
    TARGET_MISSING: '目标事项不存在', TARGET_DELETED: '目标事项已删除', TARGET_ARCHIVED: '目标事项已归档',
    TARGET_CLOSED: '目标事项已闭环', TYPE_NOT_SCHEDULABLE: '记录不能设置截止或提醒', TYPE_CONFLICT: '事项类型冲突',
    INVALID_LEGACY_MY_DAY_DATE: '旧安排日期无效，请修正' }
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
    return [[ '本机原值', value(e.local) ], [ '对端提交', value(e.incoming) ], [ '采用值', value(e.adopted) ],
      [ '被拒内容', value(e.event?.payload) ?? (Object.hasOwn(e,'field') ? value(e) : null) ], [ '迁移原值', e.original_value ]]
      .filter(([,v]) => v !== null && v !== undefined).map(([label,v]) => `${label}：${v}`).join('；')
  } catch { return '证据无法读取，请保留数据并检查' }
}

/** 卡住面板上的积压文案。不可信时不许把「我不知道」显示成 0。 */
export function formatBacklog(stuck: { backlog: number; backlogTrusted?: boolean }): string {
  return stuck.backlogTrusted === false
    ? '积压条数暂时算不准'
    : `${stuck.backlog} 条改动堆着发不出去`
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

export function useSyncUi(client: AppClient, toast: (m: string) => void): SyncUi {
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
      .catch((e: unknown) => toast(e instanceof ClientError ? e.message : '保存同步设置失败'))
  }, [client, toast])

  const runNow = useCallback((dryRun: boolean) => {
    void client.mutate<SyncStatusView>('sync.runNow', { dryRun })
      .then(s => {
        setStatus(s)
        // 试跑的结果值得单独说一句：用户按它就是想知道配置对不对
        if (dryRun) toast(s.lastSummary || '试跑完成')
      })
      .catch((e: unknown) => toast(e instanceof ClientError ? e.message : '同步失败'))
  }, [client, toast])

  /* 把「这条没采用 / 两端同时改过」标成已处理。失败必须抛出去，设置页才留得住那一行。 */
  const acknowledge = useCallback(async (input: SyncAcknowledgeInput) => {
    try {
      await client.mutate('sync.acknowledge', input)
    } catch (e: unknown) {
      toast(e instanceof ClientError ? e.message : '没能标成已处理')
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
         * 「没有待确认批次」**——那句话是假的，而且会让人以为问题已经没了。 */
        toast(r.abandoned
          ? `已放弃 ${r.deliveryId}，${r.events} 条事件将以新编号重发`
          : r.reason === 'running'
            ? '这一轮同步还没跑完，等它结束再试'
            : '当前没有待确认批次')
        void client.request<SyncStatusView>('sync.status', {}).then(setStatus).catch(() => {})
      })
      .catch((e: unknown) => toast(e instanceof ClientError ? e.message : '放弃待确认批次失败'))
  }, [client, toast])

  return { settings, status, configure, runNow, abandonPendingDelivery, acknowledge }
}
