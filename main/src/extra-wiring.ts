/* 1.7 扩展服务接线的共用类型。工程、笔记各在自己的 *-wiring.ts 里实现，main.ts 只合并结果。 */
import type { Db } from '../../core/src/db.ts'
import type { Services } from '../../core/src/rpc.ts'

export interface ExtraWiringDeps {
  db: Db
  clock: { nowMs(): number; today(): string }
  /** 数据目录（userData），如笔记模板文件夹在其下的「模板」。 */
  userDataDir: string
  /** 生成带前缀的唯一 ID，例如 newId('note') → 'note_…'。 */
  newId(prefix: string): string
  /** 用系统默认程序打开本机路径（如模板文件夹）。 */
  openPath(path: string): Promise<unknown>
  /** 非 RPC 触发的改动（如定时清理）提交后调用，触发同一条广播。 */
  notifyChanged(): void
}

export interface ExtraServices {
  /** 合并进 Rpc 的服务字段（键由各自的 rpc-*.ts 模块扩充声明）。 */
  services: Partial<Services>
  /** 本扩展的单调递增版本，计入广播用的合成版本。 */
  revision(): number
  /** Rpc 建好之后调用一次，用于启动定时任务（计时器请 unref）。 */
  start?(): void
}
