import { useState } from 'react'

/* 设置页。原型期这些开关只改本地 state，不落库——
 * 它在这一轮的作用是把「有哪些设置项、分几组、危险项怎么拦」定下来，
 * 而不是把功能做出来。落地时每一项接主进程。 */

function Row({
  label, hint, children, danger,
}: {
  label: string
  hint?: string
  children?: React.ReactNode
  danger?: boolean
}) {
  return (
    <div className={`set-row${danger ? ' danger' : ''}`}>
      <div className="set-text">
        <div className="set-label">{label}</div>
        {hint && <div className="set-hint">{hint}</div>}
      </div>
      <div className="set-control">{children}</div>
    </div>
  )
}

function Toggle({ on, onChange, label, disabled = false }: {
  on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean
}) {
  return (
    <button className={`toggle${on ? ' on' : ''}`} role="switch" aria-checked={on}
      aria-label={label} disabled={disabled} aria-disabled={disabled}
      style={disabled ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
      onClick={() => { if (!disabled) onChange(!on) }}>
      <span className="knob" />
    </button>
  )
}

export interface SyncSettingsView {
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
import type { RemoteStatusView } from '../lib/remote-ui'

/** 构建期由 vite 注入（见 vite.config.ts 的 define）。 */
declare const __APP_VERSION__: string
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '开发中'

export interface SyncStatusView {
  running: boolean
  lastSummary: string
  lastOutcome: string
  lastAtMs: number
  dryRunOnly?: boolean
  /** 待确认批次卡住了（R0-b）。`null` / 缺失 = 没卡。 */
  stuck?: { sinceMs: number; puts: number; backlog: number } | null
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
  theme, onTheme, sync, syncStatus, onSyncConfigure, onSyncNow, onExport,
  templates, onTemplateApply, onTemplateDelete, remote, onRemoteConfigure,
  backup, onBackup, onOpenBackupDirectory, onAbandonPendingDelivery,
}: {
  theme: 'light' | 'dark'
  onTheme: (t: 'light' | 'dark') => void
  sync: SyncSettingsView | null
  syncStatus: SyncStatusView | null
  onSyncConfigure: (patch: Record<string, unknown>) => void
  onSyncNow: (dryRun: boolean) => void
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
  /* 远程的开关与状态**全部来自 main**（`remote` 这个 prop），
   * 这里只留输入框的本地草稿。原型期那几个 useState 是假的，已经删掉——
   * 留着的话界面会显示一个和真实监听状态无关的开关。 */
  const [remotePwd, setRemotePwd] = useState('')
  const [remindOn, setRemindOn] = useState(true)
  const [autostart, setAutostart] = useState(true)
  const [tray, setTray] = useState(true)

  return (
    <main className="listpane setview">
      <div className="listpane-head">
        <div className="listpane-head-top">
          <div>
            <h1>设置</h1>
            <div className="sub">同步 · 模板 · 导出 · 远程访问已接主进程</div>
          </div>
        </div>
      </div>

      <div className="set-scroll">

        <section className="set-group">
          <h2>数据</h2>
          <Row label="数据目录" hint="库、附件、备份都在这里。移动位置后要在这里重设">
            <code className="path">{backup?.dataPath ?? '正在读取…'}</code>
          </Row>
          <Row label="数据库" hint="schema 1（新库）· 从旧 console.db 一次性导入">
            <span className="set-value num">{backup ? `${backup.itemCount} 条事项 · ${formatBytes(backup.dbSizeBytes)}` : '状态读取失败'}</span>
          </Row>
          <Row label="每日自动备份" hint="保留最近 14 份，迁移前额外存底档">
            <span className="set-value">
              {backup?.automatic.lastSuccessAtMs
                ? `最近成功 ${sinceText(backup.automatic.lastSuccessAtMs)}${backup.automatic.exists ? '' : ' · 文件缺失'}`
                : '尚无成功自动备份'}
            </span>
          </Row>
          <Row label="最近手动备份">
            <span className="set-value">
              {backup?.manual.lastSuccessAtMs
                ? `最近成功 ${sinceText(backup.manual.lastSuccessAtMs)}${backup.manual.exists ? '' : ' · 文件缺失'}`
                : '尚无成功手动备份'}
            </span>
          </Row>
          <Row label="立即备份">
            <button className="btn" disabled={!backup || backup.running} onClick={onBackup}>
              {backup?.running ? '备份中…' : '备份一次'}
            </button>
          </Row>
          <Row label="备份目录" hint="自动备份和手动备份分开保存；恢复覆盖不由本应用执行">
            <button className="btn" onClick={onOpenBackupDirectory}>打开备份目录</button>
          </Row>
          {backup?.lastError && (
            <Row label="最近备份错误" danger>
              <span className="set-value">{backup.lastError}</span>
            </Row>
          )}
          <Row label="导出" hint="CSV 给 Excel 做台账（带 BOM，中文不乱码）· Markdown 人可读留档 · JSON 原始数据">
            <span className="segment">
              <button className="btn" onClick={() => onExport('csv')}>CSV</button>
              <button className="btn" onClick={() => onExport('markdown')}>Markdown</button>
              <button className="btn" onClick={() => onExport('json')}>JSON</button>
            </span>
          </Row>
        </section>

        <section className="set-group">
          <h2>模板</h2>
          <Row label="固定检查清单"
            hint="在列表里多选几条 →「存为模板」。应用时按今天的业务日一键建出来">
            <span className="set-value">
              {templates.length === 0 ? '还没有模板' : `${templates.length} 个`}
            </span>
          </Row>
          {templates.map(t => (
            <Row key={t.id} label={t.name} hint={t.rows.map(r => r.text).join(' · ').slice(0, 60)}>
              <span style={{ display: 'flex', gap: 8 }}>
                <button className="btn" onClick={() => onTemplateApply(t.id)}>
                  建 {t.rows.length} 条
                </button>
                <button className="btn danger" onClick={() => onTemplateDelete(t.id)}>删除</button>
              </span>
            </Row>
          ))}
        </section>

        <section className="set-group">
          <h2>同步</h2>
          <Row label="与手机端同步" hint="事项池协议 1.1 · 123 云盘 WebDAV 的 上行.json / 下行.json">
            <Toggle on={syncOn} onChange={setSyncOn} label="与手机端同步" />
          </Row>
          <Row label="云盘地址">
            <input className="set-input" defaultValue={sync?.baseUrl ?? ''} disabled={!syncOn}
              onBlur={e => onSyncConfigure({ baseUrl: e.target.value })} />
          </Row>
          <Row label="目录">
            <input className="set-input" defaultValue={sync?.dir ?? ''} disabled={!syncOn}
              onBlur={e => onSyncConfigure({ dir: e.target.value })} />
          </Row>
          <Row label="账号">
            <input className="set-input" defaultValue={sync?.user ?? ''} placeholder="云盘账号"
              disabled={!syncOn} onBlur={e => onSyncConfigure({ user: e.target.value })} />
          </Row>
          <Row label="密码"
            hint={sync?.encryptionAvailable === false
              ? '⚠ 系统加密不可用，密码不会保存，每次启动需重输'
              : sync?.passwordUndecryptable
                ? '⚠ 存过密码但这台机器解不开了（换过用户／拷过库／系统密钥变了）—— 重新输一次即可'
                : '用 Windows DPAPI 加密后存放，不明文落库'}>
            <input className="set-input" type="password" value={pwd} disabled={!syncOn}
              placeholder={sync?.hasPassword ? '已保存（留空则不改）'
                : sync?.passwordUndecryptable ? '请重新输入（旧的解不开了）' : '云盘密码'}
              onChange={e => setPwd(e.target.value)}
              onBlur={() => { if (pwd) { onSyncConfigure({ password: pwd }); setPwd('') } }} />
          </Row>
          <Row label="只试跑，不写云盘"
            hint={lockReason === 'soak'
              ? '这是 --soak 导入的浸泡库，写云盘会与老版双发，写闸已锁死'
              : lockReason === 'no-cutover'
                ? '此库尚未导入老库，仍处于浸泡态；按《切换手册》B.2 导入后即可关闭写闸'
                : dryRunOnly
                  ? '⚠ 当前不会向云盘写入任何内容。并行期（老版仍在用）必须保持开启'
                  : '⚠ 已关闭 —— 本机会真的向云盘写 下行.json。确认老版本已停用再保持这个状态'}>
            {/* 钉死时禁用开关。**留着能点但点了没反应是最糟的**——
                用户会以为自己关掉了，然后去等一个永远不会发生的同步。 */}
            <Toggle on={dryRunOnly} disabled={locked}
              onChange={v => onSyncConfigure({ dryRunOnly: v })}
              label="只试跑，不写云盘" />
          </Row>
          <Row label="同步间隔" hint="分钟。0 = 只手动同步">
            <input className="set-input" type="number" min={0} max={1440} style={{ width: 80 }}
              defaultValue={sync?.intervalMinutes ?? 2} disabled={!syncOn}
              onBlur={e => onSyncConfigure({ intervalMinutes: Number(e.target.value) })} />
          </Row>
          <Row label="同步状态">
            <span className="set-value">
              {syncStatus?.running ? '同步中…' : (syncStatus?.lastSummary || '尚未同步')}
            </span>
          </Row>
          <Row label="立即同步"
            hint={dryRunOnly
              ? '写闸开着，两个按钮都只会试跑 —— 「同步一次」已禁用，免得以为写上去了'
              : '「试跑」只读云盘并算出本该发什么，不写云盘 —— 用来确认配置对不对'}>
            <span style={{ display: 'flex', gap: 8 }}>
              <button className="btn" disabled={!syncOn || syncStatus?.running === true}
                onClick={() => onSyncNow(true)}>试跑（不写）</button>
              {/* **写闸开着时禁用而不是让它悄悄降级成试跑。**
                  按下去看到「成功」却什么都没写上去，比按不动糟得多。 */}
              <button className="btn" disabled={!syncOn || dryRunOnly || syncStatus?.running === true}
                onClick={() => onSyncNow(false)}>同步一次</button>
            </span>
          </Row>

          {/* 待确认批次卡住时的处置入口。
              **没卡就禁用而不是隐藏**——隐藏会让人在真卡住时找不到它，
              而禁用态本身就是一句「现在没有卡住的批次」。 */}
          <Row label="待确认批次"
            hint={stuck
              ? `手机端已 ${Math.floor(stuck.sinceMs / 3_600_000)} 小时未确认，`
                + `${stuck.backlog} 条改动发不出去（同一份已重投 ${stuck.puts} 次）`
              : '当前没有卡住的批次'}>
            <button
              className="btn danger"
              disabled={!stuck || syncStatus?.running === true}
              onClick={() => {
                if (!stuck) return
                /* 二次确认必须把后果说出来。**不写「安全」「一键修复」**——
                   它确实有代价：手机可能重复收到这一批。 */
                const ok = window.confirm(
                  `将放弃当前待确认批次，并用新编号重新发送。\n\n`
                  + `手机端已 ${Math.floor(stuck.sinceMs / 3_600_000)} 小时没有确认，`
                  + `后面积压了 ${stuck.backlog} 条改动。\n\n`
                  + `如果手机其实已经收到过这一批，它会再收一次。\n`
                  + `事件不会丢失。要继续吗？`,
                )
                if (ok) onAbandonPendingDelivery?.()
              }}
            >放弃并重发</button>
          </Row>
        </section>

        <section className="set-group">
          <h2>远程访问</h2>
          <div className="set-callout">
            开启后，同一网络里别的设备用浏览器就能打开这台机器上的界面——
            <b>本机窗口和远程浏览器跑的是同一套界面、同一份数据</b>。
            走自签 HTTPS，浏览器第一次会报「不安全」，点继续即可；
            <b>之后再报警就说明证书变了</b>，那才是要留意的信号。
            云盘凭据、导出到磁盘、远程开关本身，远程一律调不到。
          </div>
          <Row label="启用远程访问" hint="默认关闭。没设口令开不了">
            <Toggle on={remote?.running ?? false}
              onChange={v => onRemoteConfigure({ enabled: v })}
              label="启用远程访问" />
          </Row>
          <Row label="访问口令"
            hint="与云盘口令是两个东西：这个存哈希（验完就丢），云盘那个要存可逆密文">
            <span style={{ display: 'flex', gap: 8 }}>
              <input className="set-input" type="password" value={remotePwd}
                onChange={e => setRemotePwd(e.target.value)} placeholder="输入新口令" />
              <button className="btn" disabled={remotePwd.length < 8}
                onClick={() => { onRemoteConfigure({ password: remotePwd }); setRemotePwd('') }}>
                {remotePwd.length < 8 ? '至少 8 位' : '设置'}
              </button>
            </span>
          </Row>
          <Row label="端口" hint="默认 8443。不用 443：那个在 Windows 上要管理员权限">
            <input className="set-input" type="number" min={1024} max={65535} style={{ width: 90 }}
              defaultValue={remote?.port ?? 8443}
              onBlur={e => onRemoteConfigure({ port: Number(e.target.value) })} />
          </Row>
          <Row label="访问地址">
            <span className="set-value">
              {remote?.running && remote.urls.length > 0
                ? remote.urls.map(u => <code className="path" key={u}>{u}</code>)
                : <span className="set-muted">
                    {remote?.lastError || '未开启 —— 没有监听任何端口'}
                  </span>}
            </span>
          </Row>
          {/* 下面三行是 §10.5.7 那条裁定：**开着的端口必须看得见状态**。
              它不为防攻击 —— 是为了三个月后你还知道它开着，
              而且它是共享 Wi-Fi 场景唯一实际的缓解手段。 */}
          {remote?.running && (
            <>
              <Row label="当前会话" hint="谁连着、什么时候连的">
                <span className="set-value">
                  {remote.sessions.length === 0
                    ? '无人连接'
                    : remote.sessions.map(x => `${x.peer}（${sinceText(x.sinceMs)}）`).join('、')}
                </span>
              </Row>
              <Row label="最近访问">
                <span className="set-value">
                  {remote.lastAccessMs ? sinceText(remote.lastAccessMs) : '还没有过'}
                  {remote.failedLogins > 0 && (
                    <b>　⚠ 最近 {remote.failedLogins} 次登录失败</b>
                  )}
                </span>
              </Row>
              <Row label="证书指纹" hint="想核对的可以对；不核对也行 —— 真正起作用的是「证书变了会重新报警」">
                <code className="path" style={{ fontSize: 11, wordBreak: 'break-all' }}>
                  {remote.fingerprint || '（未生成）'}
                </code>
              </Row>
            </>
          )}
        </section>

        <section className="set-group">
          <h2>提醒与系统</h2>
          <Row label="到期提醒" hint="弹 Windows 通知，点通知打开并定位到那一条。通知不带按钮">
            <Toggle on={remindOn} onChange={setRemindOn} label="到期提醒" />
          </Row>
          <Row label="开机自启">
            <Toggle on={autostart} onChange={setAutostart} label="开机自启" />
          </Row>
          <Row label="关闭时最小化到托盘" hint="关掉的话点 ✕ 就真的退出">
            <Toggle on={tray} onChange={setTray} label="最小化到托盘" />
          </Row>
        </section>

        <section className="set-group">
          <h2>外观</h2>
          <Row label="主题">
            <span className="segment">
              <button aria-pressed={theme === 'light'} onClick={() => onTheme('light')}>浅色</button>
              <button aria-pressed={theme === 'dark'} onClick={() => onTheme('dark')}>深色</button>
            </span>
          </Row>
        </section>

        <section className="set-group">
          <h2>关于</h2>
          {/* 版本号从 package.json 来，构建期注入 —— 手写的版本号一定会漂。 */}
          <Row label="版本"><span className="set-value num">{APP_VERSION}</span></Row>
          <Row label="事项池协议"><span className="set-value num">1.1 · 契约 v2</span></Row>
          <Row label="三类型 / 三状态" hint="CR-099 永久定版，不增减">
            <span className="set-value">问题 · 待办 · 记录 ／ 未处理 · 跟进中 · 已闭环</span>
          </Row>
        </section>

        <section className="set-group danger-group">
          <h2>危险操作</h2>
          <div className="set-callout warn">
            下面两项会动生产数据。<b>任何时刻只能有一个程序写这个库</b>——
            执行前确认旧版电脑端没有开着。
          </div>
          <Row label="从旧库重新导入" hint="会清空当前库后重建" danger>
            <span className="set-muted">尚未实现，请勿覆盖当前数据库</span>
          </Row>
          <Row label="从备份恢复" hint="选一份备份覆盖当前库" danger>
            <span className="set-muted">尚未实现；请退出应用后按文档手工恢复</span>
          </Row>
        </section>

      </div>
    </main>
  )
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
