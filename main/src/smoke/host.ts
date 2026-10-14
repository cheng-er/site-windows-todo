/* 冒烟 / 巡览 / 同步诊断共用的宿主接口
 *
 * 这些函数原来写在 main.ts 尾部，直接读 main.ts 的模块变量 `boot` 和 `mainWindow()`。
 * 拆出来以后改由调用点把它们以取值函数传进来：每次用到时现取，
 * 和原来读模块变量的时机一致（启动后 boot 才有值）。
 *
 * 只在环境变量下运行（SHOT / SELFTEST / TOUR / SYNCCHECK），平时不进这条路。
 * 打包产物里必须保留：`build/accept-1e.mjs` 用打包后的 exe 带 `SHOT=1 SELFTEST=1` 跑验收。
 */

import type { BrowserWindow } from 'electron'
import type { Db } from '@core/db.ts'
import type { SyncScheduler } from '../sync-scheduler.ts'

/** 冒烟用到的那部分启动产物；main.ts 的 Boot 结构上满足它。 */
export interface SmokeBoot {
  db: Db
  sync: SyncScheduler
}

export interface SmokeHost {
  /** main.ts 的 `boot`：数据库没打开时为 null。 */
  boot(): SmokeBoot | null
  /** main.ts 的 `mainWindow()`。 */
  mainWindow(): BrowserWindow | undefined
}

export const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e))
