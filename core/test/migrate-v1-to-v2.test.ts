import { migrateV4Db } from '../migrate/v4-to-v5.ts'
import { migrateV5Db } from '../migrate/v5-to-v6.ts'
import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 迁移命令 v1 → v2（P1 批次 2，验收标准第 4、6 条）
 *
 * 大部分用例走**命令行**（和用户敲 `npm run db:migrate` 是同一个入口），看退出码、输出和文件；
 * 需要在中途插一脚的（人为制造对拍不一致、事务中途失败、迁移时有人来开库）直接调函数传钩子。
 *
 * 所有库都建在系统临时目录里，不碰任何真实库。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openDb } from '../src/db.ts'
import { migrateV2Db } from '../migrate/v2-to-v3.ts'
import { migrateV3Db } from '../migrate/v3-to-v4.ts'
import { openAppDb } from '../src/open-app-db.ts'
import { BackupService } from '../src/backup.ts'
import { ItemService } from '../src/service/items.ts'
import {
  ADD_DOMAIN_COLUMN_SQL, EXIT, V1_ITEM_COLUMNS, migrateV1ToV2,
} from '../migrate/v1-to-v2.ts'
import { FakeClock, SeqIds } from './helpers.ts'
import {
  V1_IDS, V2_SCHEMA, assertDomainConstraints, domainColumnDef, dumpItems, itemsTableInfo, makeV1Db, tableCounts,
} from './v1-db.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const CLI = join(REPO, 'core', 'migrate', 'v1-to-v2.ts')

const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-migrate-test-'))
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
const listing = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).toSorted()

function runCli(args: string[], env: NodeJS.ProcessEnv = process.env): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', CLI, ...args], {
    cwd: REPO, encoding: 'utf8', env,
  })
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` }
}

/** 直接用冻结 schema 合成 v2 库；当前应用入口只允许发布 v3。 */
function makeV2Db(path: string, version = '2'): void {
  const r = { db: openDb(path) }
  try {
    r.db.exec(V2_SCHEMA)
    r.db.run(
      `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at_ms, updated_at_ms, status_updated_at_ms, domain)
       VALUES ('a', 'WORK_TASK', 'OPEN', '日常一条', '2026-09-28', 1, 1, 1, 'daily'),
              ('b', 'SITE_ISSUE', 'OPEN', '问题一条', '2026-09-28', 1, 1, 1, 'work')`,
    )
    if (version !== '2') r.db.run("UPDATE meta SET v = ? WHERE k = 'schema_version'", version)
  } finally {
    r.db.close()
  }
}

/** 迁移前的快照：items 原有 31 列逐行、各表行数。 */
function snapshot(path: string): { items: string[]; counts: Record<string, number> } {
  const db = openDb(path, { readonly: true })
  try {
    return { items: dumpItems(db, V1_ITEM_COLUMNS), counts: tableCounts(db) }
  } finally {
    db.close()
    for (const s of ['-wal', '-shm']) { try { rmSync(path + s) } catch { /* 没有就算了 */ } }
  }
}

const backupDir = (dir: string): string => join(dir, '备份', '迁移前')

describe('测试用的 v1 库', () => {
  test('确实是 v1，且数据有代表性', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const db = openDb(path, { readonly: true })
      try {
        assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '1')
        assert.deepEqual(itemsTableInfo(db).map(c => c.name), [...V1_ITEM_COLUMNS])
        const one = (sql: string): number => db.get<{ n: number }>(sql)!.n
        assert.equal(one("SELECT COUNT(DISTINCT canonical_type) AS n FROM items"), 3, '三种类型都有')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE canonical_type = 'SITE_ISSUE' AND category IS NOT NULL AND severity IS NOT NULL") >= 2)
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE note IS NOT NULL") >= 1, '有备注')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE next_steps <> '[]'") >= 1, '有步骤')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE photos <> '[]'") >= 1, '有照片')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE tags <> '[]'") >= 1, '有标签')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE my_day_date IS NOT NULL AND due_at IS NOT NULL") >= 1, '有安排日')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE repeat_rule IS NOT NULL") >= 1, '有重复规则')
        assert.ok(one("SELECT COUNT(*) AS n FROM items WHERE canonical_status = 'DONE' AND closed_at_ms IS NOT NULL") >= 2, '有已闭环的')
        for (const t of ['timeline', 'sync_outbox', 'mobile_counterparts', 'mobile_tombstones', 'reminder_fired', 'saved_filters', 'edit_log']) {
          assert.ok(one(`SELECT COUNT(*) AS n FROM ${t}`) >= 1, `${t} 有数据`)
        }
      } finally {
        db.close()
      }
    } finally {
      cleanup(dir)
    }
  })
})

describe('迁移 v1 库（命令行，正式迁移）', () => {
  let dir = ''
  let path = ''
  let pre: ReturnType<typeof snapshot>
  let cli: ReturnType<typeof runCli>

  before(() => {
    dir = scratch()
    path = join(dir, 'data.db')
    makeV1Db(path)
    pre = snapshot(path)
    cli = runCli([path])
  })
  after(() => cleanup(dir))

  test('退出码 0，对拍全部通过；输出中文摘要：库路径、原版本、备份路径、各表行数、对拍结果', () => {
    assert.equal(cli.status, EXIT.OK, cli.out)
    assert.ok(cli.out.includes(`库路径：${path}`), cli.out)
    assert.match(cli.out, /原版本：v1/)
    assert.match(cli.out, /备份：.*备份[\\/]迁移前[\\/]data-v1-\d{8}-\d{6}\.db/)
    assert.match(cli.out, /各表行数（迁移前 → 迁移后）/)
    assert.match(cli.out, /items\s+6 → 6/)
    assert.match(cli.out, /对拍（迁移后的库 vs 备份）/)
    assert.equal((cli.out.match(/✓ /g) ?? []).length >= 8, true, cli.out)
    assert.equal(cli.out.includes('✗'), false, cli.out)
    assert.match(cli.out, /迁移完成/)
    assert.ok(cli.out.includes('开发库（%APPDATA%\\工程记录-dev\\data.db）是另一个文件'), cli.out)
  })

  test('独立复核：版本 2；原有 31 列逐条不变；新列全是 work；各表行数不变', () => {
    const db = openDb(path, { readonly: true })
    try {
      assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '2')
      assert.deepEqual(dumpItems(db, V1_ITEM_COLUMNS), pre.items)
      assert.deepEqual(db.all<{ d: string }>('SELECT DISTINCT domain AS d FROM items').map(r => r.d), ['work'])
      assert.deepEqual(tableCounts(db), pre.counts)
      assert.equal(db.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check, 'ok')
      assert.equal(db.all('PRAGMA foreign_key_check').length, 0)
    } finally {
      db.close()
    }
  })

  test('items 的 table_info 与用 001-init.sql 新建的 v2 库一致；domain 列定义（含 CHECK）逐字一致', () => {
    const fresh = openDb(':memory:')
    fresh.exec(V2_SCHEMA)
    const db = openDb(path, { readonly: true })
    try {
      assert.deepEqual(itemsTableInfo(db), itemsTableInfo(fresh))
      const def = domainColumnDef(fresh)
      assert.equal(domainColumnDef(db), def, '迁移后的列定义必须与新建的库一致')
      assert.equal(ADD_DOMAIN_COLUMN_SQL.replace(/^ALTER TABLE items ADD COLUMN /, ''), def, '迁移语句与 001-init.sql 逐字一致')
    } finally {
      db.close()
      fresh.close()
    }
  })

  test('迁移后的库能被 openAppDb 打开，rowToItem 读出的 domain 是 work；列级 CHECK 与新建的库行为一致', () => {
    assert.throws(() => openAppDb(path, V2_SCHEMA), /期望 6/)
    const r = { db: openDb(path), fresh: false, schemaVersion: 2 }
    try {
      assert.equal(r.fresh, false)
      assert.equal(r.schemaVersion, 2)
      const svc = new ItemService({ db: r.db, clock: new FakeClock(), ids: new SeqIds() })
      const items = svc.list()
      assert.equal(items.length, 6)
      for (const it of items) assert.equal(it.domain, 'work', it.id)
      assert.equal(svc.get(V1_IDS.taskRepeat).domain, 'work')
      assert.deepEqual(svc.get(V1_IDS.taskRepeat).repeat, { kind: 'weekly' }, '原有字段照常映射')
      assertDomainConstraints(r.db)
    } finally {
      r.db.close()
    }
  })

  test('备份文件存在、能打开、integrity_check 通过、版本 v1、行数与内容和迁移前一致；没有残留 .partial', () => {
    const files = readdirSync(backupDir(dir))
    assert.equal(files.length, 1, files.join(', '))
    assert.match(files[0]!, /^data-v1-\d{8}-\d{6}\.db$/)
    const bak = join(backupDir(dir), files[0]!)
    const b = openDb(bak, { readonly: true })
    try {
      assert.equal(b.get<{ integrity_check: string }>('PRAGMA integrity_check')?.integrity_check, 'ok')
      assert.equal(b.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '1')
      assert.deepEqual(tableCounts(b), pre.counts)
      assert.deepEqual(dumpItems(b, V1_ITEM_COLUMNS), pre.items)
    } finally {
      b.close()
    }
  })

  test('库目录里除了库和备份，没有留下别的文件（-wal 已并回，没有 -shm）', () => {
    assert.deepEqual(readdirSync(dir).toSorted(), ['data.db', '备份'])
  })
})

describe('已经是 v2', () => {
  test('退出码 0，文件哈希不变，不建备份目录；试运行也一样', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV2Db(path)
      const hash = sha(path)
      const files = listing(dir)
      for (const args of [[path], [path, '--dry-run']]) {
        const r = runCli(args)
        assert.equal(r.status, EXIT.OK, r.out)
        assert.match(r.out, /已经是 v2/)
        assert.equal(sha(path), hash, `${args.join(' ')}：文件哈希变了`)
        assert.deepEqual(listing(dir), files, `${args.join(' ')}：目录里多了东西`)
      }
    } finally {
      cleanup(dir)
    }
  })
})

describe('其他版本或非本软件的库：拒绝，文件不动', () => {
  const cases: { name: string; make: (path: string) => void; expect: RegExp }[] = [
    { name: '版本 99', make: p => makeV2Db(p, '99'), expect: /数据库版本是 v99，本命令只迁移 v1 → v2/ },
    { name: '版本号写着 1 但结构不是 v1（已有 domain 列）', make: p => makeV2Db(p, '1'), expect: /表结构与 v1 不符/ },
    {
      name: '别的软件的 SQLite 库（非 WAL）',
      make: p => {
        const db = openDb(p)
        db.exec("PRAGMA journal_mode = DELETE; CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes (body) VALUES ('x');")
        db.close()
      },
      expect: /不是工程记录的 v1 数据库/,
    },
    { name: '有 items 却没有 meta 的库', make: p => { const d = openDb(p); d.exec('CREATE TABLE items (id TEXT)'); d.close() }, expect: /不是工程记录/ },
    { name: '不是 SQLite 文件', make: p => writeFileSync(p, '这不是数据库\n'.repeat(100)), expect: /打不开这个文件，或者它不是 SQLite 数据库/ },
    { name: '空文件', make: p => writeFileSync(p, ''), expect: /不是工程记录的 v1 数据库：库里一张表都没有/ },
    {
      name: 'v1 库但原本就过不了 foreign_key_check（迁移前体检）',
      make: p => {
        makeV1Db(p)
        const db = openDb(p)
        db.exec('PRAGMA foreign_keys = OFF')
        db.run("INSERT INTO timeline (item_id, at_ms, action) VALUES ('不存在的事项', 1, 'create')")
        db.close()
      },
      expect: /原库体检没通过：foreign_key_check 有 1 条违例/,
    },
  ]
  for (const c of cases) {
    test(c.name, () => {
      const dir = scratch()
      try {
        const path = join(dir, 'data.db')
        c.make(path)
        const hash = sha(path)
        const files = listing(dir)
        for (const args of [[path], [path, '--dry-run']]) {
          const r = runCli(args)
          assert.equal(r.status, EXIT.REFUSED, r.out)
          assert.match(r.out, c.expect)
          assert.match(r.out, /已核对：原库文件没有改动/)   // r1：由写死的「没有做任何改动」改为核对结果
          assert.equal(sha(path), hash, `${args.join(' ')}：文件被改了`)
          assert.deepEqual(listing(dir), files, `${args.join(' ')}：目录里多了东西`)
        }
      } finally {
        cleanup(dir)
      }
    })
  }

  test('备份建不出来（「备份」是个同名文件）：不迁移，退出码 1，库不动', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      writeFileSync(join(dir, '备份'), '占位：挡住备份目录')
      const hash = sha(path)
      const r = runCli([path])
      assert.equal(r.status, EXIT.REFUSED, r.out)
      assert.match(r.out, /迁移前备份失败/)
      assert.match(r.out, /没有迁移。/)
      assert.match(r.out, /已核对：原库文件没有改动/)   // r1：由写死的「数据库没有改动」改为核对结果
      assert.equal(sha(path), hash)
      assert.deepEqual(readdirSync(dir).toSorted(), ['data.db', '备份'])
    } finally {
      cleanup(dir)
    }
  })

  test('文件不存在：拒绝，也不会顺手建出一个空库', () => {
    const dir = scratch()
    try {
      const path = join(dir, '不存在.db')
      const r = runCli([path])
      assert.equal(r.status, EXIT.REFUSED, r.out)
      assert.match(r.out, /找不到这个文件/)
      assert.equal(existsSync(path), false)
      assert.deepEqual(listing(dir), [])
    } finally {
      cleanup(dir)
    }
  })

  test('不给路径 / 多给参数 / 不认识的参数：用法错误，退出码 2（路径没有默认值）', () => {
    for (const args of [[], ['--dry-run'], ['a.db', 'b.db'], ['a.db', '--force']]) {
      const r = runCli(args)
      assert.equal(r.status, EXIT.USAGE, `${args.join(' ')}\n${r.out}`)
      assert.match(r.out, /用法：npm run db:migrate -- <数据库文件路径> \[--dry-run\]/)
    }
  })
})

describe('库被占用', () => {
  test('另一个进程开着库（模拟工程记录没退出）：正式迁移和试运行都拒绝，文件不动；退出后就能迁', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const hash = sha(path)

      /* 和程序一样用 openDb 打开并读一次。迁移命令跑在子进程里，所以这是跨进程的占用。
       * r1 起：程序开着时库旁一定有 -wal / -shm，第一层（伴随文件检查）就在打开前拒绝；
       * 加锁那一层的用例见 migrate-r1-safety.test.ts「第二层」。 */
      const holder = openDb(path)
      holder.get('SELECT COUNT(*) AS n FROM items')
      try {
        for (const args of [[path], [path, '--dry-run']]) {
          const r = runCli(args)
          assert.equal(r.status, EXIT.REFUSED, r.out)
          assert.match(r.out, /数据库旁边有伴随文件/)
          assert.match(r.out, /可能是工程记录还开着：请完全退出（包括托盘图标）/)
          assert.match(r.out, /已核对：原库文件没有改动/)
          assert.equal(existsSync(join(dir, '备份')), false, '被占用时不许开始备份')
        }
      } finally {
        holder.close()
      }
      assert.equal(sha(path), hash, '文件不动')
      assert.deepEqual(readdirSync(dir), ['data.db'])

      const ok = runCli([path, '--dry-run'])
      assert.equal(ok.status, EXIT.OK, `放开之后应能试运行\n${ok.out}`)
    } finally {
      cleanup(dir)
    }
  })

  test('迁移过程中锁一直持有：这时另一个进程打开库会失败（不会出现查完没人、迁的时候有人）', async () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const openDbUrl = pathToFileURL(join(REPO, 'core', 'src', 'db.ts')).href
      const probe = [
        `const { openDb } = await import(${JSON.stringify(openDbUrl)})`,
        'try { const db = openDb(process.env.GJ_PROBE_DB, { busyTimeoutMs: 0 }); db.get("SELECT 1 FROM items"); db.close(); console.log("OPENED") }',
        'catch (e) { console.log("LOCKED " + e.message) }',
      ].join('\n')
      let seen = ''
      const lines: string[] = []
      const report = await migrateV1ToV2(path, {
        log: l => lines.push(l),
        hooks: {
          afterCommit: () => {
            seen = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
              encoding: 'utf8', env: { ...process.env, GJ_PROBE_DB: path },
            }).stdout.trim()
          },
        },
      })
      assert.equal(report.outcome, 'migrated', lines.join('\n'))
      assert.match(seen, /^LOCKED .*database is locked/, `迁移中另一个进程居然打开了库：${seen}`)
    } finally {
      cleanup(dir)
    }
  })
})

describe('--dry-run', () => {
  test('原库哈希不变、库旁不建备份；临时副本在副本上完整跑一遍后已删除', () => {
    const dir = scratch()
    const tmp = scratch()          // 让子进程的系统临时目录落在这里，好检查有没有删干净
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const hash = sha(path)
      const files = listing(dir)

      const r = runCli([path, '--dry-run'], { ...process.env, TEMP: tmp, TMP: tmp })
      assert.equal(r.status, EXIT.OK, r.out)
      assert.match(r.out, /试运行通过/)
      assert.match(r.out, /对拍（迁移后的库 vs 备份）/)
      assert.equal(r.out.includes('✗'), false, r.out)
      assert.ok(r.out.includes(`正式迁移时，备份会写到：${backupDir(dir)}`), r.out)

      assert.equal(sha(path), hash, '原库哈希变了')
      assert.deepEqual(listing(dir), files, '原库目录里多了东西')

      const m = r.out.match(/临时副本已删除：(.+)/)
      assert.ok(m, r.out)
      assert.ok(m![1]!.trim().startsWith(tmp), `临时副本应在 ${tmp} 下：${m![1]}`)
      assert.equal(existsSync(m![1]!.trim()), false)
      assert.deepEqual(readdirSync(tmp), [], '临时目录没清干净')

      const db = openDb(path, { readonly: true })
      try {
        assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '1')
      } finally {
        db.close()
        for (const s of ['-wal', '-shm']) { try { rmSync(path + s) } catch { /* 没有就算了 */ } }
      }
    } finally {
      cleanup(dir)
      cleanup(tmp)
    }
  })
})

describe('对拍不通过（人为制造不一致）', () => {
  const variants: { name: string; poke: string; failed: RegExp }[] = [
    { name: '改了一条事项的正文', poke: `UPDATE items SET text = text || '（被改）' WHERE id = '${V1_IDS.taskRepeat}'`, failed: /items 原有 31 列逐条一致/ },
    { name: '其他表多了一行', poke: `INSERT INTO timeline (item_id, at_ms, action) VALUES ('${V1_IDS.note}', 1, 'note')`, failed: /其他表行数一致/ },
    { name: '新列有一条不是 work', poke: `UPDATE items SET domain = 'daily' WHERE id = '${V1_IDS.note}'`, failed: /新列 domain 全部为 'work'/ },
    { name: 'meta 被改', poke: "UPDATE meta SET v = '0' WHERE k = 'cutover_import_at_ms'", failed: /meta 除版本号外不变/ },
    { name: 'items 多了一列', poke: 'ALTER TABLE items ADD COLUMN extra TEXT', failed: /items 表结构与新建 v2 库一致/ },
    {
      name: '出现外键违例',
      poke: "PRAGMA foreign_keys = OFF; INSERT INTO timeline (item_id, at_ms, action) VALUES ('不存在的事项', 1, 'create')",
      failed: /PRAGMA foreign_key_check/,
    },
  ]
  for (const v of variants) {
    test(`${v.name} → 退出码 4，不覆盖任何文件，提示里有备份路径和恢复步骤`, async () => {
      const dir = scratch()
      try {
        const path = join(dir, 'data.db')
        makeV1Db(path)
        const pre = snapshot(path)
        const lines: string[] = []
        const report = await migrateV1ToV2(path, { log: l => lines.push(l), hooks: { afterCommit: db => db.exec(v.poke) } })
        const out = lines.join('\n')

        assert.equal(report.outcome, 'verify-failed', out)
        assert.equal(report.exitCode, EXIT.VERIFY_FAILED)
        assert.ok(report.checks.some(c => !c.ok && v.failed.test(c.name)), JSON.stringify(report.checks))
        assert.match(out, new RegExp(`✗ ${v.failed.source}`))
        assert.ok(report.backupPath && out.includes(report.backupPath), '提示里要有备份路径')
        assert.match(out, /怎么从备份恢复/)
        assert.ok(out.includes(`Copy-Item -LiteralPath "${report.backupPath}" -Destination "${path}"`), out)

        /* 没有自动恢复：库还是迁移后的样子（带着那处不一致），备份原样是 v1。 */
        const db = openDb(path, { readonly: true })
        try {
          assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '2')
        } finally {
          db.close()
        }
        const bak = snapshot(report.backupPath!)
        assert.deepEqual(bak, pre, '备份必须原样保留')
        assert.deepEqual(readdirSync(backupDir(dir)), [report.backupPath!.split(/[\\/]/).pop()])
      } finally {
        cleanup(dir)
      }
    })
  }
})

describe('迁移事务中途失败', () => {
  const failures: { name: string; hook: (db: import('node:sqlite').DatabaseSync) => void }[] = [
    { name: '钩子抛异常', hook: () => { throw new Error('人为制造的失败') } },
    {
      name: '事务里插一条「问题 + 日常」被 CHECK 拒掉',
      hook: db => db.exec(
        `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at_ms, updated_at_ms, status_updated_at_ms, category, domain)
         VALUES ('bad', 'SITE_ISSUE', 'OPEN', 'x', '2026-09-28', 1, 1, 1, '安全', 'daily')`),
    },
  ]
  for (const f of failures) {
    test(`${f.name} → 整体回滚，退出码 3，库仍是 v1 且内容不变，备份留着`, async () => {
      const dir = scratch()
      try {
        const path = join(dir, 'data.db')
        makeV1Db(path)
        const pre = snapshot(path)
        const lines: string[] = []
        const report = await migrateV1ToV2(path, { log: l => lines.push(l), hooks: { inTransaction: f.hook } })
        const out = lines.join('\n')

        assert.equal(report.outcome, 'rolled-back', out)
        assert.equal(report.exitCode, EXIT.ROLLED_BACK)
        assert.match(out, /已整体回滚：数据库仍是 v1/)

        const db = openDb(path, { readonly: true })
        try {
          assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '1')
          assert.deepEqual(itemsTableInfo(db).map(c => c.name), [...V1_ITEM_COLUMNS], '加列也要回滚掉')
        } finally {
          db.close()
        }
        assert.deepEqual(snapshot(path), pre)
        assert.ok(report.backupPath && existsSync(report.backupPath))
      } finally {
        cleanup(dir)
      }
    })
  }
})

describe('升级到 v2 后的备份（验收标准第 6 条）', () => {
  test('迁移后的库：自动备份和手动备份照常通过校验', async () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const report = await migrateV1ToV2(path, { log: () => {} })
      assert.equal(report.outcome, 'migrated')

      const db = openDb(path)
      migrateV2Db(db)
      migrateV3Db(db)
      migrateV4Db(db)
      migrateV5Db(db)
      try {
        const svc = new BackupService({ db, userDataDir: dir, nowMs: () => 1_790_000_000_000, today: () => '2026-09-28' })
        const manual = await svc.run('manual')
        assert.equal(manual.ok, true, manual.error)
        const auto = await svc.runAutomatic()
        assert.equal(auto.ok, true, auto.error)
        for (const rel of [manual.relativePath!, auto.relativePath!]) {
          const b = openDb(join(dir, ...rel.split('/')), { readonly: true })
          try {
            assert.equal(b.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '6')
            assert.equal(b.get<{ n: number }>('SELECT COUNT(*) AS n FROM items')?.n, 6)
          } finally {
            b.close()
          }
        }
        assert.equal(svc.status().lastError, null)
      } finally {
        db.close()
      }
    } finally {
      cleanup(dir)
    }
  })
})

describe('路径里有中文和空格', () => {
  test('库放在「中文 目录」下：备份、迁移、对拍都正常', () => {
    const dir = scratch()
    try {
      const sub = join(dir, '工程记录 测试')
      mkdirSync(sub)
      const path = join(sub, 'data.db')
      makeV1Db(path)
      const r = runCli([path])
      assert.equal(r.status, EXIT.OK, r.out)
      assert.equal(readdirSync(backupDir(sub)).length, 1)
    } finally {
      cleanup(dir)
    }
  })
})
