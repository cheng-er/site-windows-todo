import { useState } from 'react'
import { Row } from '../settings-ui'
import { rpcErrorText, recheckReasonText, dataPackageErrorText } from '../../lib/errors'
import type { AppClient } from '@core/client.ts'
import { Fold } from './Fold'
import { sinceText, type BackupStatusView, type CsvWarningView, type ExportOutcome, type LatestCheckedView, type RecheckView } from './shared'

/** 备份与数据（从 SettingsView 原样搬出）。
 *  「最近一份检查通过的备份」的读取 effect 与它的刷新计数留在 SettingsView 顶层——
 *  effect 的执行先后不随拆文件改变；本段只显示 latest，核实完成后经 onRechecked 让顶层重取。 */
export function BackupSection({
  backup, onBackup, onOpenBackupDirectory, onExport, dataClient, onBackupStatusChanged, latest, onRechecked,
}: {
  backup?: BackupStatusView | null
  onBackup?: () => void
  onOpenBackupDirectory?: () => void
  onExport: (format: 'csv' | 'markdown' | 'json') => Promise<ExportOutcome | null> | void
  dataClient?: AppClient | null
  onBackupStatusChanged?: () => void
  /** SettingsView 顶层读到的「最近一份检查通过的备份」 */
  latest: { loading: boolean; value: LatestCheckedView | null } | null
  /** 核实完成：顶层的刷新计数 +1，重取 latest */
  onRechecked: () => void
}) {
  /* ── 1.4.3 C 批第二段-b：数据完整性入口的本地状态 ─────────────
   * 四条都是 local-only，经 `dataClient` 走；远程页没这个 prop，整组不渲染。 */
  const [exportBusy, setExportBusy] = useState(false)
  const [csvNotice, setCsvNotice] = useState<{ saved: boolean; warnings: CsvWarningView[] } | null>(null)
  const [pkg, setPkg] = useState<{ busy: boolean; msg: { ok: boolean; text: string } | null }>({ busy: false, msg: null })
  const [recheck, setRecheck] = useState<{ busy: boolean; result: RecheckView | null; errorText: string | null }>({ busy: false, result: null, errorText: null })

  /* 导出：忙态窗口盖住整次往返，防重复点击（变异点②）。 */
  const runExport = (format: 'csv' | 'markdown' | 'json'): void => {
    if (exportBusy) return
    setExportBusy(true)
    void Promise.resolve(onExport(format))
      .then(outcome => setCsvNotice(outcome?.warnings?.length ? { saved: outcome.saved === true, warnings: outcome.warnings } : null))
      .catch(() => { /* 错误已在 queries 层 toast；这里只负责解锁 */ })
      .finally(() => setExportBusy(false))
  }

  const runPackage = (): void => {
    if (!dataClient || pkg.busy) return
    setPkg({ busy: true, msg: null })
    void dataClient.request<{ saved: boolean; path?: string; error?: string }>('export.dataPackage', {})
      .then(r => setPkg({ busy: false, msg: r.saved
        ? { ok: true, text: `本次快照已导出：${r.path}。只反映开始那一刻已保存的数据` }
        : r.error ? { ok: false, text: dataPackageErrorText(r.error) } : { ok: false, text: '已取消导出' } }))
      .catch(e => {
        console.warn('完整数据包导出原始诊断：', e)
        setPkg({ busy: false, msg: { ok: false, text: rpcErrorText(e, '导出完整数据包失败') } })
      })
  }

  /* 重新核实有独立忙态：本地点击 pending + status 的 rechecking，二者都算「正在核实」；
   * running 只管备份本身，核实期间「备份一次」不被禁用。 */
  const recheckBusy = recheck.busy || backup?.rechecking === true
  const runRecheck = (): void => {
    if (!dataClient || recheckBusy) return
    setRecheck({ busy: true, result: null, errorText: null })
    void dataClient.mutate<RecheckView>('backup.recheck', {})
      .then(r => {
        setRecheck({ busy: false, result: r, errorText: null })
        onRechecked()
        onBackupStatusChanged?.()
      })
      .catch(e => {
        console.warn('重新核实原始诊断：', e)
        setRecheck({ busy: false, result: null, errorText: rpcErrorText(e, '核实没有完成，请重试。') })
      })
  }

  return (
        <section className="set-group" id="set-backup">
          <h2>备份与数据</h2>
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
              <button className="b" disabled={exportBusy} onClick={() => runExport('csv')}>CSV</button>
              <button className="b" disabled={exportBusy} onClick={() => runExport('markdown')}>Markdown</button>
              <button className="b" disabled={exportBusy} onClick={() => runExport('json')}>JSON</button>
            </span>
          </Row>
          {/* CSV 超长：逐项点名（标题、ID、列），建议换 JSON 或完整数据包看全文。
              「导出已完成」只在调用方明确说 saved=true 时才写——取消/未确认的保存不许冒充完成（N01）。 */}
          {csvNotice && (
            <div className="set-callout warn" role="status">
              {csvNotice.saved ? '导出已完成，但以下事项的单元格超过 Excel 的 32,767 字符上限：' : '以下事项的单元格超过 Excel 的 32,767 字符上限：'}
              {csvNotice.warnings.map((w, i) => (
                <div key={`${w.itemId}:${w.columnIndex}:${i}`}>「{w.title}」（{w.itemId}）的「{w.column}」列</div>
              ))}
              请用 JSON 或完整数据包查看全文。
            </div>
          )}
          {dataClient && (
            <>
              <Row label="完整数据包" hint="整库快照、照片、AI 记忆与数据字典打成一个 .zip，可用于整包迁移或存档">
                <button className="btn" disabled={pkg.busy} onClick={runPackage}>
                  {pkg.busy ? '正在导出…' : '导出完整数据包…'}
                </button>
              </Row>
              {pkg.msg && (
                <div className={`set-callout${pkg.msg.ok ? '' : ' err'}`} role={pkg.msg.ok ? 'status' : 'alert'}>{pkg.msg.text}</div>
              )}
              <Row label="最近一份检查通过的备份" hint="每次打开此页都重新核对文件内容">
                <span className="set-value">
                  {!latest || latest.loading
                    ? '正在核对…'
                    : latest.value
                      ? `${sinceText(latest.value.lastSuccessAtMs)}${latest.value.recheckedAtMs ? ` · 重新核实于 ${sinceText(latest.value.recheckedAtMs)}` : ''}`
                      : backup?.rotationPaused === true
                        ? '暂无可核实的好备份，历史备份仍保留，已暂停轮换删除'
                        : '暂无'}
                </span>
              </Row>
              {/* 轮换暂停以 status 的信任状态为准——不从核实结果倒推（第二段-a r6）。 */}
              {backup?.rotationPaused === true && (
                <Row label="备份轮换已暂停" danger hint={backup.rotationPausedReason ?? undefined}>
                  <button className="btn" disabled={recheckBusy} onClick={runRecheck}>
                    {recheckBusy ? '正在核实…' : '重新核实备份'}
                  </button>
                </Row>
              )}
              {recheck.errorText && <div className="set-callout err" role="alert">{recheck.errorText}</div>}
              {recheck.result && (
                <div className="set-callout" role="status">
                  {recheck.result.ok
                    ? `本次核实完成：共 ${recheck.result.total} 份自动备份，通过 ${recheck.result.passed} 份。`
                    : (recheck.result.error ?? '本次核实没有完成，请重试。')}
                  {recheck.result.ok && recheck.result.recordsWritten && '已恢复轮换删除。'}
                  {/* N02：是否「暂不删除」只看 status 实际 rotationPaused——recordsWritten=false
                      只是这次没写记录，不能倒推暂停（报告时 status 可能已恢复）。 */}
                  {recheck.result.ok && !recheck.result.recordsWritten && (backup?.rotationPaused === true ? '全部备份已保留，暂不自动删除旧备份。' : '全部备份已保留。')}
                  {(recheck.result.orderUncertainReasons ?? []).map((r, i) => <div key={`u${i}`}>{recheckReasonText(r)}</div>)}
                  {(recheck.result.failed ?? []).map(f => <div key={f.fileName}>{f.fileName}：{recheckReasonText(f.reason)}（文件仍保留）</div>)}
                </div>
              )}
              {(backup?.legacyFiles?.length ?? 0) > 0 && (
                <Row label="升级前的旧备份">
                  <span className="set-value">升级前的旧备份不会自动删除，可在备份目录里手动清理。</span>
                </Row>
              )}
              <Fold summary="怎样从备份恢复">
                <div className="set-callout">
                  从托盘退出程序，把当前 data.db 和同名 -wal、-shm 一起移走保留。<br />
                  把备份库复制为 data.db，并恢复照片和记忆；完整数据包可解出 data.db、「照片」和「记忆」目录。<br />
                  启动后先关闭同步，核对数据无误再打开；首次核对可临时断网。<br />
                  v3 不能就地降回 v2，恢复点之后的修改不会保留。<br />
                  跨 Windows 用户要重新填同步凭据。
                </div>
                <Row label="备份放在哪">
                  <button className="btn" onClick={onOpenBackupDirectory}>打开备份目录</button>
                </Row>
              </Fold>
            </>
          )}
          </div>
        </section>
  )
}
