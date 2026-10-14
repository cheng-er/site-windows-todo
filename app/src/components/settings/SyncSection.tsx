import { useLayoutEffect, useRef, useState } from 'react'
import { Row, Toggle } from '../settings-ui'
import { formatBacklog, syncRejectionReason, syncEvidence, type SyncAcknowledgeInput } from '../../lib/sync-ui'
import { Fold } from './Fold'
import { ackKey, moveFocus, syncEntryLabel, type SyncSettingsView, type SyncStatusView } from './shared'

/** 同步：最常动的一组，放最前（从 SettingsView 原样搬出）。
 *  「重新发送」的确认框渲染在各段之前，归 SettingsView 顶层管；本段只发起。 */
export function SyncSection({ sync, syncStatus, onSyncConfigure, onSyncNow, onAcknowledge, onResend }: {
  sync: SyncSettingsView | null
  syncStatus: SyncStatusView | null
  onSyncConfigure: (patch: Record<string, unknown>) => void
  onSyncNow: (dryRun: boolean) => void
  onAcknowledge?: (input: SyncAcknowledgeInput) => Promise<void>
  /** 点「重新发送」：打开 SettingsView 顶层的确认框 */
  onResend: () => void
}) {
  const syncOn = sync?.enabled ?? false
  /* 默认按「闸是关着的」渲染：设置还没拉回来的那一帧，
     宁可显示得更保守，也不要闪一下「会写云盘」。 */
  const dryRunOnly = sync?.dryRunOnly ?? true
  const locked = sync?.dryRunLocked ?? false
  const lockReason = sync?.dryRunLockReason ?? (locked ? 'soak' : 'none')
  const stuck = syncStatus?.stuck ?? null
  const setSyncOn = (v: boolean): void => onSyncConfigure({ enabled: v })
  const [pwd, setPwd] = useState('')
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

  return (
        <section className="set-group" id="set-sync">
          <h2>同步</h2>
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
                onClick={() => onResend()}
              >重新发送</button>
            </Row>
          )}
          </div>
        </section>
  )
}
