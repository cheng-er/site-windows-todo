import { useState } from 'react'
import { Row, Toggle } from '../settings-ui'
import type { RemoteStatusView } from '../../lib/remote-ui'
import { Fold } from './Fold'
import { sinceText } from './shared'

/** 远程访问（从 SettingsView 原样搬出）。 */
export function RemoteSection({ remote, onRemoteConfigure }: {
  remote: RemoteStatusView | null
  onRemoteConfigure: (patch: Record<string, unknown>) => void
}) {
  /* 远程的开关与状态**全部来自 main**（`remote` 这个 prop），
   * 这里只留输入框的本地草稿。 */
  const [remotePwd, setRemotePwd] = useState('')

  return (
        <section className="set-group" id="set-remote">
          <h2>远程访问</h2>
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
  )
}
