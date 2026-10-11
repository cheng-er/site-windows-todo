import type { AutostartView } from '@core/types.ts'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

export interface LoginItem {
  name: string
  path: string
  args: string[]
  scope: string
  enabled: boolean
}
export interface AutostartDeps {
  app: {
    isPackaged: boolean
    getLoginItemSettings(options: { path: string; args: string[] }): {
      openAtLogin: boolean; executableWillLaunchAtLogin: boolean; launchItems: LoginItem[]
    }
    setLoginItemSettings(settings: { name: string; path: string; args: string[]; openAtLogin: boolean; enabled: boolean }): void
  }
  platform: string
  execPath: string
  env: { PORTABLE_EXECUTABLE_DIR?: string; PORTABLE_EXECUTABLE_FILE?: string }
  name: string
  /** 文件系统边界可注入；安装包的 NSIS 卸载程序与主程序同目录。 */
  fileExists?: (path: string) => boolean
  /** Electron 只枚举匹配路径的条目；只读本应用 HKCU Run 值以发现搬动后的旧路径。 */
  readRegisteredPath(): Promise<string | null>
}

const samePath = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const quoted = (path: string): string => `"${path}"`

/** RPC 与托盘共用此服务。Electron/注册表边界均可注入。 */
export class AutostartService {
  private readonly deps: AutostartDeps
  private cached: AutostartView | null
  private readSeq = 0
  private portable(): boolean {
    const d = this.deps
    if (d.env.PORTABLE_EXECUTABLE_DIR) return true
    if (!d.app.isPackaged || d.platform !== 'win32') return false
    // win.executableName 优先于 productName；主程序与 NSIS 卸载程序共用 PRODUCT_FILENAME。
    const uninstall = win32.join(win32.dirname(d.execPath), `Uninstall ${win32.basename(d.execPath, '.exe')}.exe`)
    try { return !(d.fileExists ?? existsSync)(uninstall) }
    catch {
      // 无法确认安装态时保守展示便携提示；不影响登录项状态查询。
      return true
    }
  }
  constructor(deps: AutostartDeps) {
    this.deps = deps
    this.cached = !deps.app.isPackaged || deps.platform !== 'win32'
      ? { supported: false, on: false, state: 'off', portable: this.portable() }
      : null
  }

  /** 只返回最近一次成功的现查结果；未查过的打包态为 null，不冒充 off。 */
  getCached(): AutostartView | null { return this.cached }

  async get(): Promise<AutostartView> {
    const seq = ++this.readSeq
    const view = await this.read()
    // 异步旧结果不能覆盖后发读取（例如 set 回读）的缓存。
    if (seq === this.readSeq) this.cached = view
    return view
  }

  private async read(): Promise<AutostartView> {
    const d = this.deps
    const portable = this.portable()
    if (!d.app.isPackaged || d.platform !== 'win32') {
      return { supported: false, on: false, state: 'off', portable }
    }
    const path = this.path()
    let settings = d.app.getLoginItemSettings({ path: quoted(path), args: ['--hidden'] })
    let own = settings.launchItems.find(i => i.name === d.name && i.scope === 'user')
    if (!own && !settings.openAtLogin) {
      const oldPath = await d.readRegisteredPath()
      if (oldPath && !samePath(oldPath, path)) {
        settings = d.app.getLoginItemSettings({ path: quoted(oldPath), args: ['--hidden'] })
        own = settings.launchItems.find(i => i.name === d.name && i.scope === 'user')
      }
    }
    if (own && samePath(own.path, path) && own.path !== path && !settings.openAtLogin) {
      // Electron 整串比较区分路径大小写。用条目本身的拼写复查，保持引号和参数精确比较。
      settings = d.app.getLoginItemSettings({ path: quoted(own.path), args: ['--hidden'] })
    }
    let state: AutostartView['state'] = 'off'
    if (own) {
      // openAtLogin 按完整 path+args 比较本应用命令。43.4.1 的 launchItems.args 来自
      // Chromium GetArgs，会略掉 --hidden 等开关；不能用它误判正常项为 stale。
      if (!samePath(own.path, path) || !settings.openAtLogin) state = 'stale'
      else if (!own.enabled || !settings.executableWillLaunchAtLogin) state = 'disabledBySystem'
      else state = 'on'
    } else if (settings.openAtLogin) {
      state = settings.executableWillLaunchAtLogin ? 'on' : 'disabledBySystem'
    }
    return { supported: true, on: state === 'on', state, portable }
  }

  async set({ on }: { on: boolean }): Promise<AutostartView> {
    const d = this.deps
    if (d.app.isPackaged && d.platform === 'win32') {
      d.app.setLoginItemSettings({ name: d.name, path: quoted(this.path()), args: ['--hidden'], openAtLogin: on, enabled: on })
    }
    return this.get()
  }

  private path(): string {
    // electron-builder portable 的 process.execPath 位于临时解压目录，登录项必须指向外层启动器。
    return this.deps.env.PORTABLE_EXECUTABLE_FILE || this.deps.execPath
  }
}
