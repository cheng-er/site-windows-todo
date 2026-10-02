/* 同步配置 —— 云盘凭据的存放
 *
 * **密码不明文落库。** 用 Electron 的 `safeStorage`，Windows 上走 DPAPI，
 * 密文只有当前 Windows 用户能解。
 *
 * 为什么值得多这一步：`data.db` 会被备份、会被拷到别的机器排查问题、
 * 阶段 6 还要拿它做副本对拍。一个明文的云盘密码躺在里面，
 * 每一次拷贝都是一次泄露。加密之后拷走的是一坨解不开的字节。
 *
 * **这个文件必须在 main**：`safeStorage` 是 Electron API，
 * 放进 core 会破坏「core 脱得开 Electron」那条边界
 * （`build/check-boundaries.mjs` 会拦）。
 */

import { safeStorage } from 'electron'
import type { Db } from '@core/db.ts'
import { RpcError } from '@core/errors.ts'
import { forceLegacy } from '@core/sync/v2-protocol.ts'
import { configureForceLegacy } from '@core/sync/v2-storage.ts'
import {
  lockedDryRunOnly,
  META_SOAK_IMPORT_AT_MS,
  type WriteGateLock,
} from '@core/sync/write-gate.ts'

export interface SyncSettings {
  forceLegacy11: boolean
  enabled: boolean
  baseUrl: string
  dir: string
  user: string
  /** 明文密码。**只在内存里存在**，落库前会被加密。 */
  password: string
  /** 多久同步一次（分钟）。0 = 只手动 */
  intervalMinutes: number
  /**
   * **只试跑，永不写云盘。默认开。**
   *
   * 阶段 6 并行期的长期闸：老 C# 版还在跑、还在写同一个 `下行.json`，
   * 这期间新版写一次就是**两个写者**，手机端会拿到两版各自算出的事件流——
   * 这正是「单写者」红线要挡的事。
   *
   * **默认 true 是有意的**，而且旧配置里没有这个键时也会落到 true
   * （`loadSettings` 是「默认值打底、存档覆盖」）。
   * 也就是说**升级上来的用户自动被闸住**，不会因为旧配置没提到它就放行。
   * 关掉它是切换日那天的显式动作。
   */
  dryRunOnly: boolean
}

export const DEFAULT_SETTINGS: SyncSettings = {
  forceLegacy11: false,
  enabled: false,
  baseUrl: 'https://webdav.123pan.cn/webdav',
  /* **从老 C# 版抄来的，不是猜的**：
   * `SiteWindows.Core/Models/SyncContracts.cs` 里
   * `UplinkPath = "/工地记录/待办/上行.json"`。
   *
   * 这里原先写的是 `/工地记录/同步` —— 凭印象填的，从没跟老版对过，
   * 直到真连云盘时才暴露：**表现是「跳过：云盘上还没有上行.json」，
   * 看着像手机没传，实际是路径找错了地方**。
   * 两种情况的提示一模一样，这是最费时间的一类错。 */
  dir: '/工地记录/待办',
  user: '',
  password: '',
  intervalMinutes: 2,
  dryRunOnly: true,
}

const KEY = 'sync_settings'
const PW_KEY = 'sync_password_enc'

/** 快照在途时禁止改变协议，保留可直接向用户显示的 RPC 原因。 */
export function assertProtocolSwitchAllowed(current:SyncSettings,patch:Record<string,unknown>,running:boolean):void {
  if(typeof patch['forceLegacy11']==='boolean'&&patch['forceLegacy11']!==current.forceLegacy11&&running)
    throw new RpcError('NO_CHANGE','同步正在进行，结束后才能切换协议')
}

/** 库里存着的配置，**不加写闸**。给冒烟还原用——视图值永远是 true 的库，用视图还原会把存着的 false 盖掉。 */
export function loadStoredSettings(db: Db): SyncSettings {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', KEY)
  const base = { ...DEFAULT_SETTINGS }
  if (row) {
    try {
      const parsed = JSON.parse(row.v) as Partial<SyncSettings>
      Object.assign(base, parsed, { password: '' })   // 密码从来不存在这个 JSON 里
    } catch { /* 坏了就用默认值，不让配置把应用卡死 */ }
  }
  base.password = loadPassword(db)
  base.forceLegacy11 = forceLegacy(db)
  return base
}

export function loadSettings(db: Db): SyncSettings {
  const base = loadStoredSettings(db)

  /* **没完成切换导入的库永久钉死只试跑。**
   *
   * `--soak` 会搬一份旧版未投递的 outbox 过来。带着那份重复 outbox
   * **一旦写云盘就是双发**。A.1/A.2 装正式版自建的空库没有 soak 标记，
   * 以前只靠默认值和手册「不该有人关它」——那是纪律不是架构。
   *
   * 现在：浸泡标记 → 强制；否则还没有 `cutover_import_at_ms` → 同样强制。
   * 只有正常导入（不带 `--soak`）写下切换标记之后，才按配置里存的值走。
   * 配置里存 false 也照样压成 true：界面把开关关掉没用。 */
  base.dryRunOnly = lockedDryRunOnly(db, base.dryRunOnly)

  return base
}

/** 这库是不是 `--soak` 导进来的。 */
export function isSoakDb(db: Db): boolean {
  return !!db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', META_SOAK_IMPORT_AT_MS)
}

export function saveSettings(db: Db, s: SyncSettings): void {
  const { password, ...rest } = s
  db.tx(() => {
    configureForceLegacy(db, s.forceLegacy11)
    db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
      KEY, JSON.stringify(rest))
    savePassword(db, password)
  })
}

function loadPassword(db: Db): string {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', PW_KEY)
  if (!row?.v) return ''
  try {
    if (!safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.decryptString(Buffer.from(row.v, 'base64'))
  } catch {
    /* 解不开的情况是真实存在的：换了 Windows 用户、重装系统、
     * 或者把 data.db 拷到别的机器上。**这时该让用户重新输，
     * 不该报一个看不懂的错**——密文本来就只对原用户有效。 */
    return ''
  }
}

function savePassword(db: Db, plain: string): void {
  if (!plain) {
    db.run('DELETE FROM meta WHERE k = ?', PW_KEY)
    return
  }
  if (!safeStorage.isEncryptionAvailable()) {
    /* 加密不可用（极少见，通常是系统组件缺失）。
     * **宁可不存也不明文存** —— 用户每次启动重新输一次，
     * 总好过一个明文密码躺在会被拷来拷去的文件里。 */
    console.warn('safeStorage 不可用，云盘密码不落盘（每次启动需重新输入）')
    db.run('DELETE FROM meta WHERE k = ?', PW_KEY)
    return
  }
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    PW_KEY, safeStorage.encryptString(plain).toString('base64'))
}

/** 库里有没有存着密文（不管解不解得开）。用来分辨「没设过」与「解不开」。 */
export function hasPasswordCipher(db: Db): boolean {
  return !!db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', PW_KEY)?.v
}

/** 配置齐不齐。缺东西就别去连，省得每 2 分钟报一次连接失败。 */
export function isConfigured(s: SyncSettings): boolean {
  return s.enabled && !!s.baseUrl && !!s.user && !!s.password
}

/** 给界面看的。**密码只回一个「有没有」，永不回明文。** */
export interface SettingsView {
  forceLegacy11: boolean
  enabled: boolean
  baseUrl: string
  dir: string
  user: string
  hasPassword: boolean
  intervalMinutes: number
  encryptionAvailable: boolean
  /**
   * **库里存着密文，但解不开。**
   *
   * 和「没设过密码」表现一样（都是 `hasPassword: false`），但原因完全不同：
   * 这个是「设过，只是这台机器／这个用户解不开了」——换过 Windows 用户、
   * 重装过系统、拷过库、或者 Chromium 的 `Local State` 密钥重新生成过。
   *
   * 实测遇到过一次：密文在、`safeStorage` 也可用，就是解不开。
   * 界面若只显示「未设置」，用户会以为自己没保存成功，
   * 而真相是**需要重新输一次**——两句话导向的动作一样，但少一次困惑。
   */
  passwordUndecryptable: boolean
  dryRunOnly: boolean
  /** true = 写闸被结构钉死了，界面上关不掉（关了也没用，所以要说明白） */
  dryRunLocked: boolean
  /** 没锁 / 浸泡标记锁 / 尚未导入老库锁。本机 RPC，不是同步线格式。 */
  dryRunLockReason: WriteGateLock
}

export function toView(s: SyncSettings, lock: WriteGateLock = 'none', hasCipher = false): SettingsView {
  return {
    forceLegacy11: s.forceLegacy11,
    enabled: s.enabled, baseUrl: s.baseUrl, dir: s.dir, user: s.user,
    hasPassword: !!s.password, intervalMinutes: s.intervalMinutes,
    passwordUndecryptable: !s.password && hasCipher,
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    dryRunOnly: s.dryRunOnly,
    dryRunLocked: lock !== 'none',
    dryRunLockReason: lock,
  }
}
