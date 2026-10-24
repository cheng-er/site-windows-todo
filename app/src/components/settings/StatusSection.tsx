import { useState } from 'react'
import { syncStatusText } from '@core/sync/status-text.ts'
import { Row } from '../settings-ui'
import { rpcErrorText, backupMessageText } from '../../lib/errors'
import type { AppClient } from '@core/client.ts'
import logoUrl from '../../assets/check-ring-32.svg'
import { Fold } from './Fold'
import { ThirdPartyNotices } from './ThirdPartyNotices'
import { dataWarningField, dataWarningLabel, formatBytes, sinceText, type BackupStatusView, type DataCheckView, type SyncStatusView } from './shared'

/** 构建期由 vite 注入（见 vite.config.ts 的 define）。 */
declare const __APP_VERSION__: string
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '开发中'

/** 运行状态与诊断：v4 最上方放版本，诊断默认展开（从 SettingsView 原样搬出）。 */
export function StatusSection({ syncStatus, backup, dataClient }: {
  syncStatus: SyncStatusView | null
  backup?: BackupStatusView | null
  dataClient?: AppClient | null
}) {
  const stuck = syncStatus?.stuck ?? null
  const [dataCheck, setDataCheck] = useState<{ busy: boolean; result: DataCheckView | null; errorText: string | null } | null>(null)
  const [noticesOpen, setNoticesOpen] = useState(false)

  const runDataCheck = (): void => {
    if (!dataClient || dataCheck?.busy) return
    setDataCheck({ busy: true, result: null, errorText: null })
    void dataClient.request<DataCheckView>('data.check', {})
      .then(r => setDataCheck({ busy: false, result: r, errorText: null }))
      .catch(e => {
        console.warn('数据检查原始诊断：', e)
        setDataCheck({ busy: false, result: null, errorText: rpcErrorText(e, '检查没有完成，请重试。') })
      })
  }

  return (
        <section className="set-group" id="set-status">
          <h2>运行状态</h2>
          <div className="about-id">
            <img src={logoUrl} width={44} height={44} alt="" />
            {/* 版本号从 package.json 来，构建期注入，全页只显示这一处（m10） */}
            <div><b>闪记</b><span className="num">版本 {APP_VERSION}</span></div>
            <button type="button" className="b about-notices" onClick={() => setNoticesOpen(true)}>第三方声明</button>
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
            {/* S4 三态：失败只说「没有完成」；已生成但留尾巴说「备份已完成」＋逐条警告；
                两条都不在才是干净的成功。判断只看字段，不解析文案。 */}
            {backup?.lastError && (
              <Row label="最近备份错误" danger>
                <span className="set-value">{'备份没有完成，请重试。'}</span>
              </Row>
            )}
            {backup && !backup.lastError && (backup.warnings?.length ?? 0) > 0 && (
              <Row label="上次备份">
                <span className="set-value">备份已完成</span>
              </Row>
            )}
            {/* N03：最近一次尝试的时间与结果单独上屏，不靠文案猜状态。 */}
            {backup?.lastAttempt && (
              <Row label="上次备份尝试">
                <span className="set-value">
                  {`${sinceText(backup.lastAttempt.atMs)} · ${backup.lastAttempt.kind === 'automatic' ? '自动' : '手动'}备份，${backup.lastAttempt.ok ? '已完成' : '没有完成'}`}
                </span>
              </Row>
            )}
            {/* I02：警告只显示分类后的固定中文句；裸字符串也先过分类器，原始异常不上屏。 */}
            {backup?.warnings?.map((w, i) => (
              <Row key={`bw${i}`} label="备份提醒">
                <span className="set-value">{backupMessageText(w)}</span>
              </Row>
            ))}
            {/* N03：持续历史警告独立成行，不混进「本次」警告里。 */}
            {backup?.historyWarning && (
              <Row label="备份历史" danger>
                <span className="set-value">{backup.historyWarning.message}</span>
              </Row>
            )}
            {/* 检查数据（1.4.3 C 批）：只读，不在启动时自动跑。 */}
            {dataClient && (
              <Row label="检查数据" hint="只读检查当前数据文件，不改动任何内容">
                <button className="btn" disabled={dataCheck?.busy === true} onClick={runDataCheck}>
                  {dataCheck?.busy ? '正在检查…' : '检查数据'}
                </button>
              </Row>
            )}
            {dataCheck?.errorText && (
              <Row label="本次检查" danger><span className="set-value">{dataCheck.errorText}</span></Row>
            )}
            {dataCheck?.result?.ok === true && (
              <Row label="本次检查">
                <span className="set-value">本次检查没有发现问题。只反映开始那一刻已保存的数据。</span>
              </Row>
            )}
            {dataCheck?.result?.ok === false && (
              <>
                <Row label="本次检查" danger>
                  <span className="set-value">
                    共 {dataCheck.result.totalIssues} 处问题{dataCheck.result.issues.length < dataCheck.result.totalIssues ? `，列出前 ${dataCheck.result.issues.length} 条` : ''}。只反映开始那一刻已保存的数据。
                  </span>
                </Row>
                {dataCheck.result.issues.map((issue, i) => (
                  <Row key={`di${i}`} label={issue.itemId ?? issue.rowId ?? issue.table}>
                    <span className="set-value">{issue.field}：{issue.value}（{issue.reason}）</span>
                  </Row>
                ))}
              </>
            )}
            {dataCheck?.result && (dataCheck.result.totalWarnings ?? dataCheck.result.warnings?.length ?? 0) > 0 && (
              <>
                <Row label="检查提示">
                  <span className="set-value">共 {dataCheck.result.totalWarnings ?? dataCheck.result.warnings?.length} 条提示{(dataCheck.result.warnings?.length ?? 0) < (dataCheck.result.totalWarnings ?? 0) ? `，列出前 ${dataCheck.result.warnings?.length ?? 0} 条` : ''}。提示供你核对，不影响检查结果。</span>
                </Row>
                {dataCheck.result.warnings?.map((warning, i) => (
                  <Row key={`dw${i}`} label={dataWarningLabel(warning)}>
                    <span className="set-value">提示 · {dataWarningField(warning)}：{warning.value}（{warning.reason}）</span>
                  </Row>
                ))}
              </>
            )}
          </Fold>
          </div>
          {noticesOpen && <ThirdPartyNotices onClose={() => setNoticesOpen(false)} />}
        </section>
  )
}
