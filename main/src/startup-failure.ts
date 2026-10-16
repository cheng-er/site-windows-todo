/* 启动失败 → 界面视图的映射。
 *
 * 单独成文件、不引 electron：main.ts 的 catch 里要分清「schema 版本拒开」
 * 和「其他打不开」，前者给界面结构化的 migration（found / expected / commands），
 * 后者再按原始错误细分成损坏 / 被占用 / 不是闪记数据 / 通用四类（T10）。
 * 拆出来是为了让 node 环境测得了这个判断——
 * main.ts 整文件都是 electron 依赖，vitest 加载不了。
 */

import { NotAppDatabaseError, SchemaVersionError } from '@core/open-app-db.ts'

/** 拒开页专门说明用的结构化信息。`commands` 已代入实际 dbPath；为空 = 没有可给命令。 */
export interface StartupMigrationView {
  found: number
  expected: number
  commands: string[]
}

/** R4 细分：渲染层按它选标题与下一步。'generic' = 上面三类都不沾的其余失败。 */
export type OpenFailureKind = 'corrupt' | 'busy' | 'notadb' | 'generic'

export interface OpenFailureView {
  summary: string
  /** 非版本类失败的细分；版本拒开（migration 在）时不需要。 */
  kind?: OpenFailureKind
  /** 底部小字里跟在「错误代码」后面的原始码，如 SQLITE_CORRUPT；没有就不写。 */
  detail?: string
  migration?: StartupMigrationView
}

/** 打开失败的通用摘要——分类只换标题与建议，这句兜底话不变。 */
export const OPEN_FAILURE_SUMMARY = '无法打开本地数据库，业务功能已停用；请保留当前数据并查看诊断报告。'

/* node:sqlite 的错误带 errcode（SQLite 主结果码可能带扩展位）；
 * OS 层的错走 errno 系 code（EPERM / EBUSY / EACCES）。
 * 先认结构化字段，实在没有才看消息文本——文案可变，结果码稳定。 */
const SQLITE_PRIMARY = (errcode: number): number => errcode & 0xff

function classify(e: unknown): { kind: OpenFailureKind; detail?: string } {
  if (e instanceof NotAppDatabaseError) return { kind: 'notadb', detail: e.code }
  const errcode = (e as { errcode?: unknown }).errcode
  if (typeof errcode === 'number') {
    const name = SQLITE_NAME[SQLITE_PRIMARY(errcode)]
    const detail = typeof name === 'string' ? name : `SQLITE_${errcode}`
    switch (SQLITE_PRIMARY(errcode)) {
      case 11: return { kind: 'corrupt', detail: 'SQLITE_CORRUPT' }   // SQLITE_CORRUPT
      case 26: return { kind: 'notadb', detail: 'SQLITE_NOTADB' }     // SQLITE_NOTADB
      case 5:                                                        // SQLITE_BUSY
      case 6:                                                        // SQLITE_LOCKED
        return { kind: 'busy', detail }
    }
  }
  const code = (e as { code?: unknown }).code
  if (code === 'EPERM' || code === 'EBUSY') return { kind: 'busy', detail: String(code) }
  const message = e instanceof Error ? e.message : String(e)
  if (/not a database/i.test(message)) return { kind: 'notadb', detail: 'SQLITE_NOTADB' }
  if (/malform|corrupt/i.test(message)) return { kind: 'corrupt', detail: 'SQLITE_CORRUPT' }
  if (/locked|SQLITE_BUSY/i.test(message)) return { kind: 'busy', detail: 'SQLITE_BUSY' }
  /* 其余失败：能拿到原始码就带给小字（SQLITE_IOERR、EACCES……），拿不到就只有 DB_OPEN_FAILED。 */
  if (typeof errcode === 'number')
    return { kind: 'generic', detail: SQLITE_NAME[SQLITE_PRIMARY(errcode)] ?? `SQLITE_${errcode}` }
  if (typeof code === 'string' && code) return { kind: 'generic', detail: code }
  return { kind: 'generic' }
}

const SQLITE_NAME: Record<number, string> = {
  5: 'SQLITE_BUSY', 6: 'SQLITE_LOCKED', 10: 'SQLITE_IOERR', 11: 'SQLITE_CORRUPT',
  14: 'SQLITE_CANTOPEN', 26: 'SQLITE_NOTADB', 8: 'SQLITE_READONLY',
}

export function describeOpenFailure(e: unknown): OpenFailureView {
  if (e instanceof SchemaVersionError) {
    /* 只有明确的旧版本（第 1 版到本版前一版，有迁移命令、能「备份并升级」）或**明确比本版新**才给专门说明。
     * 旧版本按「比本版小」判断，不逐个写版本号：1.5.0 把本版升到 4 时这里还写死 1/2，
     * 第 3 版库落进通用文案、拒开页没有「备份并升级」（1.5.1 修）。
     * 0 / NaN / 负数 / 小数说明 meta 读坏或库不是本应用的——「第 0 版比本版新」是假话，
     * 那种库交给通用文案，别把用户引向「换更新版本」这种错误操作（终验 r1-M2）。 */
    const known = Number.isInteger(e.found) && e.found >= 1
    if (known && e.found !== e.expected) {
      return {
        summary: OPEN_FAILURE_SUMMARY,
        migration: { found: e.found, expected: e.expected, commands: e.commands },
      }
    }
    return { summary: OPEN_FAILURE_SUMMARY, kind: 'generic' }
  }
  const { kind, detail } = classify(e)
  return { summary: OPEN_FAILURE_SUMMARY, kind, detail }
}
