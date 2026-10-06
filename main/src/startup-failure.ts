/* 启动失败 → 界面视图的映射。
 *
 * 单独成文件、不引 electron：main.ts 的 catch 里要分清「schema 版本拒开」
 * 和「其他打不开」，前者给界面结构化的 migration（found / expected / commands），
 * 后者保持通用文案。拆出来是为了让 node 环境测得了这个判断——
 * main.ts 整文件都是 electron 依赖，vitest 加载不了。
 */

import { SchemaVersionError } from '@core/open-app-db.ts'

/** 拒开页专门说明用的结构化信息。`commands` 已代入实际 dbPath；为空 = 没有可给命令。 */
export interface StartupMigrationView {
  found: number
  expected: number
  commands: string[]
}

export interface OpenFailureView {
  summary: string
  migration?: StartupMigrationView
}

/** 打开失败的通用摘要——除 schema 版本拒开外，所有失败仍是这句。 */
export const OPEN_FAILURE_SUMMARY = '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。'

export function describeOpenFailure(e: unknown): OpenFailureView {
  if (e instanceof SchemaVersionError) {
    /* 只有明确的旧版本（1/2，有迁移命令）或**明确比本版新**才给专门说明。
     * 0 / NaN / 负数说明 meta 读坏或库不是本应用的——「第 0 版比本版新」是假话，
     * 那种库交给通用文案，别把用户引向「换更新版本」这种错误操作（终验 r1-M2）。 */
    if (e.found === 1 || e.found === 2 || e.found > e.expected) {
      return {
        summary: OPEN_FAILURE_SUMMARY,
        migration: { found: e.found, expected: e.expected, commands: e.commands },
      }
    }
  }
  return { summary: OPEN_FAILURE_SUMMARY }
}
