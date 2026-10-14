import { showDangerSettings } from '../../lib/dev-flags'
import { Row, Toggle } from '../settings-ui'
import type { AppClient } from '@core/client.ts'
import { AiSection } from '../AiSettings'
import { Fold } from './Fold'
import type { SyncSettingsView, SyncStatusView } from './shared'

/** 高级（1.4.4 B5b）：AI、同步协议细节，开发期另有危险操作（从 SettingsView 原样搬出）。 */
export function AdvancedSection({ aiClient, sync, syncStatus, onSyncConfigure }: {
  aiClient?: AppClient | null
  sync: SyncSettingsView | null
  syncStatus: SyncStatusView | null
  onSyncConfigure: (patch: Record<string, unknown>) => void
}) {
  return (
        <section className="set-group" id="set-advanced">
          <h2>高级</h2>
          <div className="set-card">
          <AiSection client={aiClient ?? null} />
          <div className="set-part" id="set-protocol">
          <h3 className="set-sub">同步协议</h3>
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
          {showDangerSettings() && <div className="set-part danger-group" id="set-danger">
          <h3 className="set-sub">危险操作</h3>
          <div className="set-callout warn">
            下面两项会动生产数据。<b>任何时刻只能有一个程序写这个库</b>——
            执行前确认旧版电脑端没有开着。
          </div>
          <Row label="从旧库重新导入" hint="会清空当前库后重建" danger>
            <span className="set-muted">开发占位，请勿覆盖当前数据库</span>
          </Row>
          <Row label="从备份恢复" hint="选一份备份覆盖当前库" danger>
            <span className="set-muted">开发占位；请退出应用后按文档手工恢复</span>
          </Row>
          </div>}
          </div>
        </section>
  )
}
