import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 当前 schema 4 保留 P1 的 items.domain 约束、v3 的版本与同步存储，新增电脑本地的 manual_urgent。
 *
 * 覆盖任务单验收标准第 1–3 条和第 2 节第 5 条：
 *   1. 新建的库版本是 4，新列和约束齐全，openAppDb 连开两次都成功；
 *   2. v1 的库 openAppDb 拒开，提示里有迁移命令和 --dry-run，库不动；
 *   3. 列级 CHECK：问题 + 日常、非法取值都被库拒绝；问题 + 工程、待办 / 记录 + 日常能插；
 *   类型与映射：newItem 默认 'work'，ItemService.create 显式写入，rowToItem 读得出 'daily'。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db.ts'
import { openAppDb, EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'
import { newItem } from '../src/domain/item.ts'
import type { CanonicalType } from '../src/types.ts'
import { makeHarness } from './helpers.ts'
import { assertDomainConstraints, itemsTableInfo, makeV1Db } from './v1-db.ts'

const CURRENT_SCHEMA = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-schema-v2-'))
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

describe('schema v4 · 新建的库', () => {
  test('版本是 4；items 40 列，原 domain 列位置与 CHECK 保留，manual_urgent 在表尾', () => {
    assert.equal(EXPECTED_SCHEMA_VERSION, 4)
    const dir = scratch()
    try {
      const r = openAppDb(join(dir, 'data.db'), CURRENT_SCHEMA)
      try {
        assert.equal(r.fresh, true)
        assert.equal(r.schemaVersion, 4)
        assert.equal(r.db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '4')

        const info = itemsTableInfo(r.db)
        assert.equal(info.length, 40)
        assert.deepEqual(info[31], { cid: 31, name: 'domain', type: 'TEXT', notnull: 1, dflt_value: "'work'", pk: 0 })
        assert.deepEqual(info[39], { cid: 39, name: 'manual_urgent', type: 'INTEGER', notnull: 1, dflt_value: '0', pk: 0 })

        const sql = r.db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'items'")!.sql
        assert.ok(
          sql.includes("CHECK (domain IN ('work','daily') AND (canonical_type <> 'SITE_ISSUE' OR domain = 'work'))"),
          '约束要写成列级 CHECK，原文照任务单',
        )
      } finally {
        r.db.close()
      }
    } finally {
      cleanup(dir)
    }
  })

  test('openAppDb 建库后连开两次都成功（种子值与常量一起改了，不会「第一次能开、第二次拒开」）', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const first = openAppDb(path, CURRENT_SCHEMA)
      assert.equal(first.fresh, true)
      first.db.close()
      for (let i = 0; i < 2; i++) {
        const again = openAppDb(path, CURRENT_SCHEMA)
        try {
          assert.equal(again.fresh, false)
          assert.equal(again.schemaVersion, 4)
        } finally {
          again.db.close()
        }
      }
    } finally {
      cleanup(dir)
    }
  })
})

describe('schema v2 · v1 的库', () => {
  test('openAppDb 拒开：提示写明迁移命令和先 --dry-run；库一个字节都不动', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const before = sha(path)

      assert.throws(
        () => openAppDb(path, CURRENT_SCHEMA),
        (e: unknown) => {
          assert.ok(e instanceof Error)
          assert.match(e.message, /schema 版本是 1，本版程序期望 4/)
          assert.match(e.message, /不自动迁移/)
          assert.ok(e.message.includes(`npm run db:migrate -- "${path}" --dry-run`), e.message)
          assert.ok(e.message.includes(`npm run db:migrate -- "${path}"`), e.message)
          assert.match(e.message, /先用 --dry-run 试一遍/)
          assert.match(e.message, /退出工程记录/)
          return true
        },
      )

      assert.equal(sha(path), before, '拒开不得改动 v1 库')
      const db = openDb(path, { readonly: true })
      try {
        assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '1')
        assert.equal(itemsTableInfo(db).some(c => c.name === 'domain'), false)
      } finally {
        db.close()
      }
    } finally {
      cleanup(dir)
    }
  })

  test('其他版本拒开时不冒充能迁移：说明迁移命令只管 v1 → v2', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      const created = openAppDb(path, CURRENT_SCHEMA)
      created.db.run("UPDATE meta SET v = '99' WHERE k = 'schema_version'")
      created.db.close()
      assert.throws(() => openAppDb(path, CURRENT_SCHEMA), (e: unknown) => {
        assert.ok(e instanceof Error)
        assert.match(e.message, /schema 版本是 99/)
        assert.match(e.message, /只支持 v1 → v2/)
        assert.equal(e.message.includes('--dry-run'), false)
        return true
      })
    } finally {
      cleanup(dir)
    }
  })
})

describe('schema v2 · 列级 CHECK（新建的库）', () => {
  test('问题 + 日常、非法取值、NULL 被拒；问题 + 工程、待办 / 记录 + 日常能插；UPDATE 同样守着', () => {
    const dir = scratch()
    try {
      const r = openAppDb(join(dir, 'data.db'), CURRENT_SCHEMA)
      try {
        assertDomainConstraints(r.db)
      } finally {
        r.db.close()
      }
    } finally {
      cleanup(dir)
    }
  })
})

describe('schema v2 · 类型与映射', () => {
  test('newItem：三类都默认 work（问题强制 work）', () => {
    for (const type of ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'] as CanonicalType[]) {
      const { item } = newItem({ id: `n-${type}`, type, text: '新建' }, { nowMs: 1, today: '2026-09-28' })
      assert.equal(item.domain, 'work', type)
    }
  })

  test('ItemService.create 把 newItem 的 domain 显式写进行里', () => {
    const h = makeHarness()
    for (const type of ['SITE_ISSUE', 'WORK_TASK', 'WORK_NOTE'] as CanonicalType[]) {
      const { item } = h.svc.create({ type, text: `新建 ${type}` })
      assert.equal(item.domain, 'work')
      assert.equal(h.db.get<{ d: string }>('SELECT domain AS d FROM items WHERE id = ?', item.id)?.d, 'work')
    }
  })

  test('rowToItem 映射 domain：库里是 daily 就读出 daily，get 和 list 都一样', () => {
    const h = makeHarness()
    const task = h.seed({ type: 'WORK_TASK', text: '买菜' })
    const issue = h.seed({ type: 'SITE_ISSUE', text: '临边防护', category: '安全' })
    h.db.run("UPDATE items SET domain = 'daily' WHERE id = ?", task)

    assert.equal(h.svc.get(task).domain, 'daily')
    assert.equal(h.svc.get(issue).domain, 'work')
    const byId = new Map(h.svc.list().map(i => [i.id, i.domain]))
    assert.equal(byId.get(task), 'daily')
    assert.equal(byId.get(issue), 'work')
  })

  test('本批不开放选择归属：create / patch 带 domain 都被 RPC 白名单拒掉，库里不变', () => {
    const h = makeHarness()
    const task = h.seed({ type: 'WORK_TASK', text: '买菜' })
    assert.throws(() => h.rpc.dispatch('items.patch', { id: task, domain: 'daily' }), /未知字段/)
    assert.equal(h.db.get<{ d: string }>('SELECT domain AS d FROM items WHERE id = ?', task)?.d, 'work')
    const n = h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n
    assert.throws(() => h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '日常', domain: 'daily' }), /未知字段/)
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')!.n, n)
  })
})
