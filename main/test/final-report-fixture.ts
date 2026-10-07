import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { testTempDir } from './temp-dir.ts'
import { openDb } from '../../core/src/db.ts'

/** 真实旧库；所有句柄先关闭，目录由测试登记器收回。 */
export function finalReportFixture() {
  const path = join(testTempDir(join(tmpdir(), 'p141-upgrade-')), 'final-report.db')
  const db = openDb(path)
  try {
    db.exec(fs.readFileSync(resolve('core/schema/002-frozen-v2.sql'), 'utf8'))
    db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain) VALUES ('kept','WORK_TASK','OPEN','保留事项','2026-10-06',1,2,3,'work')")
  } finally { db.close() }
  return path
}

/** 仅让最终成功报告追加失败；前面的真实备份、事务和核验全部照常执行。 */
export async function withFinalReportFailure<T>(run: () => Promise<T>): Promise<T> {
  const original = fs.appendFileSync
  let injected = false
  fs.appendFileSync = (...args: Parameters<typeof fs.appendFileSync>) => {
    if (/^(升级完成|数据库已是本版)/.test(String(args[1]))) {
      injected = true
      throw Object.assign(new Error('ENOSPC final report append'), { code: 'ENOSPC' })
    }
    return original(...args)
  }
  syncBuiltinESMExports()
  try {
    const value = await run()
    if (!injected) throw new Error('未到达最终报告追加，不能证明提交后日志失败：' + JSON.stringify(value))
    return value
  } finally { fs.appendFileSync = original; syncBuiltinESMExports() }
}

export function inspectFinalReportDb(path: string) {
  const db = openDb(path, { immutable: true })
  try {
    return { version: Number(db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")!.v),
      text: db.get<{ text: string }>("SELECT text FROM items WHERE id='kept'")!.text }
  } finally { db.close() }
}
