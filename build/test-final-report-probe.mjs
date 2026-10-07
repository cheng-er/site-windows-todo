/* 页面组合测试的真实 Node 服务探针；隔离 v2 库，不启动 Electron。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTestTempDirs } from '../core/test/temp-dirs.ts'
import { openDb } from '../core/src/db.ts'
import { createDatabaseUpgrade, upgradeAndRelaunch } from '../main/src/db-upgrade.ts'

const dirs = createTestTempDirs(), original = fs.appendFileSync
let injected = false, relaunch = 0, quit = 0
try {
  const path = join(dirs.make(join(tmpdir(), 'p141-upgrade-')), 'final-report.db')
  const db = openDb(path)
  try {
    db.exec(fs.readFileSync(fileURLToPath(new URL('../core/schema/002-frozen-v2.sql', import.meta.url)), 'utf8'))
    db.run("INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain) VALUES ('kept','WORK_TASK','OPEN','保留事项','2026-10-06',1,2,3,'work')")
  } finally { db.close() }
  fs.appendFileSync = (...args) => {
    if (String(args[1]).startsWith('升级完成')) {
      injected = true
      throw Object.assign(new Error('ENOSPC final report append'), { code: 'ENOSPC' })
    }
    return original(...args)
  }
  syncBuiltinESMExports()
  const result = await upgradeAndRelaunch(createDatabaseUpgrade(path, { canUpgrade: () => true }),
    { relaunch: () => { relaunch++ }, quit: () => { quit++ }, schedule: callback => callback() })()
  const opened = openDb(path, { immutable: true })
  let database
  try { database = { version: Number(opened.get("SELECT v FROM meta WHERE k='schema_version'").v),
    text: opened.get("SELECT text FROM items WHERE id='kept'").text } }
  finally { opened.close() }
  assert.equal(injected, true)
  console.log(JSON.stringify({ result, database, relaunch, quit }))
} finally { fs.appendFileSync = original; syncBuiltinESMExports(); dirs.cleanup() }
