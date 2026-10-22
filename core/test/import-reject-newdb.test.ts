import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* S02：db:import 必须先认源库代际——新版库（schema 2/3）喂进旧库导入器
 * 会静默产出一座错表错列的空壳（edit_log 清空、outbox 归零、安排日写 NULL），
 * 退出码还是 0。修复后：非零退出、一句明确提示、目标文件一个字节都不建。
 *
 * 源库用真实 schema 脚本现建（v4 = 现行 001-init.sql，v3 = 冻结的 003，v2 = 冻结的 002），
 * 不走合成小样——代际判别要的就是真库的标记和列。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/db.ts'
import { makeV1Db } from './v1-db.ts'
import { makeLegacy24Db } from './legacy-24-db.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const IMPORTER = join(ROOT, 'core', 'import', 'import.mjs')
const SCHEMA_V4 = join(ROOT, 'core', 'schema', '001-init.sql')
const SCHEMA_V3 = join(ROOT, 'core', 'schema', '003-frozen-v3.sql')
const SCHEMA_V2 = join(ROOT, 'core', 'schema', '002-frozen-v2.sql')

const REFUSE = '这是闪记 1.x 的新版数据库，不需要也不能用旧库导入；恢复请直接用备份文件'
const REFUSE_V1 = '这是闪记早期版本的数据库，请直接用新版闪记打开，提示页点「备份并升级」。'

function makeDb(path: string, schemaFile: string): void {
  const db = openDb(path)
  try {
    db.exec(readFileSync(schemaFile, 'utf8'))
    db.run(`INSERT INTO items (id, canonical_type, canonical_status, text, business_date,
      created_at_ms, updated_at_ms, status_updated_at_ms)
      VALUES ('gen-item', 'WORK_TASK', 'OPEN', '新版库的事项', '2026-10-07', 1, 1, 1)`)
  } finally {
    db.close()
  }
}

function run(src: string, dst: string) {
  return spawnSync(process.execPath, [IMPORTER, src, dst], { encoding: 'utf8' })
}

describe('db:import 拒绝新版库（S02）', () => {
  for (const [tag, schema] of [['v4', SCHEMA_V4], ['v3', SCHEMA_V3], ['v2', SCHEMA_V2]] as const) {
    test(`schema ${tag} 源库：非零退出、提示恢复用备份、不建目标文件`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'gj-拒新版库-'))
      try {
        const src = join(dir, `src-${tag}.db`)
        const dst = join(dir, 'out.db')
        makeDb(src, schema)

        const r = run(src, dst)
        assert.notEqual(r.status, 0, `schema ${tag} 源库必须被拒绝，实际退出码 ${r.status}`)
        assert.match(r.stderr, new RegExp(REFUSE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
          '拒绝语必须指明这是新版库、恢复用备份文件')
        assert.equal(existsSync(dst), false, '被拒绝的导入不许建目标文件')
        /* 半成品/日志残留也不许有 */
        for (const side of [`${dst}-wal`, `${dst}-shm`, `${dst}-journal`, `${dst}.partial`]) {
          assert.equal(existsSync(side), false, `不许留下 ${side}`)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }

  /* N2：按代际区分。重写后程序的 v1（meta.schema_version='1'，冻结的
   * schema-v1-001-init.sql 真实夹具）要按早期版本拒，不能错报成 v2/v3。 */
  test('schema v1 源库：非零退出、给「备份并升级」提示、不建目标文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gj-拒v1-'))
    try {
      const src = join(dir, 'src-v1.db')
      const dst = join(dir, 'out.db')
      makeV1Db(src)

      const r = run(src, dst)
      assert.notEqual(r.status, 0, `v1 源库必须被拒绝，实际退出码 ${r.status}`)
      assert.match(r.stderr, new RegExp(REFUSE_V1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        'v1 的提示必须指去「备份并升级」，不是新版库文案')
      assert.doesNotMatch(r.stderr, /不需要也不能用旧库导入/, 'v1 不许被误报成 v2/v3')
      assert.equal(existsSync(dst), false, '被拒绝的导入不许建目标文件')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  /* N2：旧应用的 schema 2.4 是导入器原本就支持的形态，不许被代际检查误拒。
   * 正例夹具见 legacy-24-db.ts：没有 meta.schema_version、没有 my_day_date。 */
  test('schema 2.4 形态的旧库：正常导入、产出目标文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gj-旧24-'))
    try {
      const src = join(dir, 'old-24.db')
      const dst = join(dir, 'out.db')
      makeLegacy24Db(src)

      const r = run(src, dst)
      assert.equal(r.status, 0, `旧 schema 2.4 必须放行，实际退出码 ${r.status}\n${r.stderr}`)
      assert.equal(existsSync(dst), true)
      const check = openDb(dst, { readonly: true })
      try {
        const n = check.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
        assert.equal(n, 3, '三条旧事项都要导过来')
        assert.equal(check.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v, '6')
      } finally {
        check.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('只带 my_day_date 新列、没有 meta 标记的库同样按新版拒', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gj-拒新版库-'))
    try {
      const src = join(dir, 'src-weird.db')
      const dst = join(dir, 'out.db')
      const db = openDb(src)
      try {
        db.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, my_day_date TEXT)`)
      } finally {
        db.close()
      }
      const r = run(src, dst)
      assert.notEqual(r.status, 0)
      assert.match(r.stderr, /新版数据库/)
      assert.equal(existsSync(dst), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
