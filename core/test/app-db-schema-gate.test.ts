import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* `openAppDb` 的 schema 版本闸
 *
 * 以前这条闸只在打包态目验：`app-db.ts` 用 esbuild 文本导入 `.sql`，
 * `node --test` 加载不了，于是实现与测试隔了一层。现在把逻辑放在
 * `open-app-db.ts`，测试注入 `001-init.sql` 的原文。
 *
 * 生产调用仍是 `openAppDb(dbPath)` 一个参数，见本文件最后一条。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/db.ts'
import { openAppDb, EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const SCHEMA = readFileSync(
  fileURLToPath(new URL('../schema/001-init.sql', import.meta.url)), 'utf8',
)

const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-appdb-'))
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}

describe('openAppDb schema 版本闸', () => {
  test('全新路径 → fresh === true，且 schema_version 是当前版本', () => {
    const dir = scratch()
    try {
      const r = openAppDb(join(dir, 'data.db'), SCHEMA)
      try {
        assert.equal(r.fresh, true)
        assert.equal(r.schemaVersion, EXPECTED_SCHEMA_VERSION)
        assert.equal(
          r.db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v,
          String(EXPECTED_SCHEMA_VERSION),
        )
      } finally {
        r.db.close()
      }
    } finally {
      cleanup(dir)
    }
  })

  test('当前版本 → 正常打开且 fresh === false', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const created = openAppDb(path, SCHEMA)
      created.db.close()

      const r = openAppDb(path, SCHEMA)
      try {
        assert.equal(r.fresh, false)
        assert.equal(r.schemaVersion, EXPECTED_SCHEMA_VERSION)
      } finally {
        r.db.close()
      }
    } finally {
      cleanup(dir)
    }
  })

  test('库里 schema_version 是未来版本 → 抛错且不改动库', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const created = openAppDb(path, SCHEMA)
      created.db.run(
        "INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_by, created_at_ms, updated_at_ms, status_updated_at_ms) VALUES ('keep-me','WORK_NOTE','OPEN','哨兵','2026-08-25','pc',1,1,1)",
      )
      created.db.run("UPDATE meta SET v = '99' WHERE k = 'schema_version'")
      const tablesBefore = created.db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
      ).map(r => r.name)
      created.db.close()

      assert.throws(
        () => openAppDb(path, SCHEMA),
        (e: unknown) => {
          assert.ok(e instanceof Error)
          assert.match(e.message, /schema 版本是 99/)
          assert.match(e.message, /不自动迁移/)
          return true
        },
      )

      const db = openDb(path)
      try {
        assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '99')
        assert.equal(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n, 1)
        assert.ok(db.get<{ id: string }>('SELECT id FROM items WHERE id = ?', 'keep-me'))
        assert.deepEqual(
          db.all<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
          ).map(r => r.name),
          tablesBefore,
          '不许建新表、不许改 schema',
        )
      } finally {
        db.close()
      }
    } finally {
      cleanup(dir)
    }
  })

  test('生产调用点没有改变传参', () => {
    const src = readFileSync(fileURLToPath(new URL('../../main/src/main.ts', import.meta.url)), 'utf8')
    assert.match(src, /openAppDb\(dbPath\)/)
    assert.equal(/\bopenAppDb\([^)]*,/.test(src), false, 'main 不得开始传第二参数')
  })
})


test('F 开库建表异常关闭句柄并保留原错误，测试目录可立即清理', () => {
  const dir = scratch(), path = join(dir, 'data.db')
  assert.throws(() => openAppDb(path, 'this is invalid schema SQL'), /syntax error/i)
  cleanup(dir)
})
