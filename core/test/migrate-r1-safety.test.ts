import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 迁移命令 · 返工 r1（终验 D1、D2）
 *
 * D1：库旁边有 -wal / -shm / -journal 时，试运行和各种拒绝路径以前会用可写连接打开源库，
 *     关闭时 SQLite 把已提交的 WAL 并回主文件——主文件字节变了，命令却说「没有改动」。
 *     现在要求：**用 SQLite 打开之前**先只看文件系统，有伴随文件就拒绝（所有模式，退出码 1）；
 *     「没有改动」必须是前后 SHA-256 核对过的事实，核对不上就如实报告、非 0 退出。
 *
 * D2：对拍以前用 quote() 把值转成文本再比，quote() 遇到文本里的 U+0000 会截断，
 *     REAL 也只保留 15 位有效数字。现在要求无损：完整字节 ＋ 存储类型。
 *
 * 造「已提交、还没并回主文件的 WAL」的办法照终验报告：测试子进程关掉自动 checkpoint、
 * 提交一笔修改，然后强制结束这个子进程。全部在系统临时目录的新库上做。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openDb } from '../src/db.ts'
import { openAppDb } from '../src/open-app-db.ts'
import * as migrate from '../migrate/v1-to-v2.ts'
import { V1_IDS, V2_SCHEMA, dumpItems, makeV1Db } from './v1-db.ts'

const { EXIT, V1_ITEM_COLUMNS, diffRowsLossless, migrateV1ToV2 } = migrate
const REPO = fileURLToPath(new URL('../..', import.meta.url))
const CLI = join(REPO, 'core', 'migrate', 'v1-to-v2.ts')

const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-migrate-r1-'))
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

/** 源库及三个伴随文件的状态：不存在为 null，存在为「大小:SHA-256」。 */
function fileSet(path: string): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const s of ['', '-wal', '-shm', '-journal']) {
    const p = path + s
    out[s || '.db'] = existsSync(p) ? `${statSync(p).size}:${sha(p)}` : null
  }
  return out
}

function runCli(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', CLI, ...args], { cwd: REPO, encoding: 'utf8' })
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` }
}

/**
 * 在测试子进程里提交一笔修改后强制结束它，留下「已提交、还没并回主文件」的 WAL。
 * 断言：主文件字节没变（修改只在 WAL 里），WAL 非空。
 */
async function commitThenCrash(path: string, sql: string, params: (string | number)[]): Promise<void> {
  const before = sha(path)
  const writer = [
    "import { DatabaseSync } from 'node:sqlite'",
    'const d = new DatabaseSync(process.env.GJ_DB)',
    "d.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0')",
    'd.prepare(process.env.GJ_SQL).run(...JSON.parse(process.env.GJ_PARAMS))',
    "console.log('READY')",
    'setInterval(() => {}, 1000)',
  ].join('\n')
  const child = spawn(process.execPath, ['--input-type=module', '-e', writer], {
    env: { ...process.env, GJ_DB: path, GJ_SQL: sql, GJ_PARAMS: JSON.stringify(params) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  try {
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', b => { if (String(b).includes('READY')) resolve() })
      child.on('error', reject)
      child.on('exit', c => reject(new Error(`写入子进程提前退出：${c}`)))
    })
  } finally {
    const ended = once(child, 'exit')
    child.kill('SIGKILL')
    await ended
  }
  assert.equal(sha(path), before, '前提：修改只在 WAL 里，主文件还没变')
  assert.ok(existsSync(`${path}-wal`) && statSync(`${path}-wal`).size > 0, '前提：留下了非空的 -wal')
}

function makeV2Db(path: string): void {
  const r = { db: openDb(path) }
  r.db.exec(V2_SCHEMA)
  r.db.run(
    `INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at_ms, updated_at_ms, status_updated_at_ms)
     VALUES ('a', 'WORK_TASK', 'OPEN', '一条', '2026-09-28', 1, 1, 1)`,
  )
  r.db.close()
}

const SIDE_CAR_REFUSAL = /伴随文件/
const ADVICE = /本版闪记会拒开旧库。迁到 v2 之后继续运行 npm run db:migrate:v3/
const VERIFIED = /已核对：原库文件没有改动/

describe('D1 · 残留的已提交 WAL：打开前就拒绝，文件一个字节都不动', () => {
  const cases: { name: string; make: (p: string) => void; sql: string; params: (string | number)[]; args: (p: string) => string[] }[] = [
    { name: '--dry-run', make: makeV1Db, sql: 'UPDATE items SET note = ? WHERE id = ?', params: ['WAL 里已提交的修改', V1_IDS.note], args: p => [p, '--dry-run'] },
    { name: '正式迁移', make: makeV1Db, sql: 'UPDATE items SET note = ? WHERE id = ?', params: ['WAL 里已提交的修改', V1_IDS.note], args: p => [p] },
    { name: '版本拒绝（WAL 里把版本改成 99）', make: makeV1Db, sql: "UPDATE meta SET v = ? WHERE k = 'schema_version'", params: ['99'], args: p => [p] },
    { name: '已是 v2', make: makeV2Db, sql: "UPDATE items SET text = ? WHERE id = 'a'", params: ['WAL 里已提交的修改'], args: p => [p] },
  ]
  for (const c of cases) {
    test(`${c.name} → 退出码 1，.db / -wal / -shm 的存在状态和字节全部不变`, async () => {
      const dir = scratch()
      try {
        const path = join(dir, 'data.db')
        c.make(path)
        await commitThenCrash(path, c.sql, c.params)
        const before = fileSet(path)
        const listing = readdirSync(dir).toSorted()

        const r = runCli(c.args(path))
        assert.equal(r.status, EXIT.REFUSED, r.out)
        assert.match(r.out, SIDE_CAR_REFUSAL)
        assert.match(r.out, /data\.db-wal/)
        assert.match(r.out, /工程记录还开着/)
        assert.match(r.out, ADVICE)
        assert.match(r.out, VERIFIED)
        assert.deepEqual(fileSet(path), before, '三个文件的状态和字节必须保持')
        assert.deepEqual(readdirSync(dir).toSorted(), listing, '不许多出备份目录或别的文件')
      } finally {
        cleanup(dir)
      }
    })
  }

  for (const [name, suffix, content] of [
    ['只有 -shm', '-shm', Buffer.alloc(32768)],
    ['只有 -journal（空文件）', '-journal', Buffer.alloc(0)],
    ['只有 -journal（有内容）', '-journal', Buffer.alloc(4096, 7)],
  ] as const) {
    test(`${name} → 正式和试运行都拒绝，文件不动`, () => {
      const dir = scratch()
      try {
        const path = join(dir, 'data.db')
        makeV1Db(path)
        writeFileSync(path + suffix, content)
        const before = fileSet(path)
        for (const args of [[path], [path, '--dry-run']]) {
          const r = runCli(args)
          assert.equal(r.status, EXIT.REFUSED, `${args.join(' ')}\n${r.out}`)
          assert.match(r.out, SIDE_CAR_REFUSAL)
          assert.ok(r.out.includes(`data.db${suffix}`), r.out)
          assert.match(r.out, VERIFIED)
          assert.deepEqual(fileSet(path), before)
          assert.deepEqual(readdirSync(dir).toSorted(), ['data.db', `data.db${suffix}`])
        }
      } finally {
        cleanup(dir)
      }
    })
  }

  test('打开再关闭把 WAL 并回之后可以迁移，成功提示继续跑 v3', async () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      await commitThenCrash(path, 'UPDATE items SET note = ? WHERE id = ?', ['WAL 里已提交的修改', V1_IDS.note])

      /* 新版程序遇到 v1 会拒开。r1-I4：拒开全程只读/immutable，不并回 WAL——
       * 崩溃留下的 -wal/-shm 原样保留，但主库字节不许动、也不许新增文件。
       * （旧行为是可写打开、关闭时把 WAL 并回主库——那等于改了被拒的库。） */
      const mainBytesBefore = readFileSync(path)
      const beforeSet = readdirSync(dir).toSorted()
      assert.throws(() => openAppDb(path, V2_SCHEMA), /schema 版本是 1/)
      assert.deepEqual(readFileSync(path), mainBytesBefore, '被拒的库主文件字节不许变')
      assert.deepEqual(readdirSync(dir).toSorted(), beforeSet, '拒开不许新增伴随文件')

      /* WAL 没并回时迁移器同样拒开（不碰带伴随文件的库）。
       * 正常路径是「还能打开它的版本启动一次再正常退出」——用可写连接开关一次模拟。 */
      const refused = runCli([path, '--dry-run'])
      assert.equal(refused.status, EXIT.REFUSED, refused.out)
      const merge = openDb(path)
      merge.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      merge.close()
      assert.deepEqual(readdirSync(dir).toSorted(), ['data.db'], '正常关闭后伴随文件并回')

      const dry = runCli([path, '--dry-run'])
      assert.equal(dry.status, EXIT.OK, dry.out)
      assert.match(dry.out, VERIFIED)
      const real = runCli([path])
      assert.equal(real.status, EXIT.OK, real.out)
      assert.match(real.out, /npm run db:migrate:v3/)
      assert.doesNotMatch(real.out, /启动工程记录/)
      const db = openDb(path, { readonly: true })
      try {
        assert.equal(db.get<{ n: string }>('SELECT note AS n FROM items WHERE id = ?', V1_IDS.note)?.n, 'WAL 里已提交的修改')
        assert.equal(db.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '2')
      } finally {
        db.close()
      }
    } finally {
      cleanup(dir)
    }
  })
})

describe('D1 · 「没有改动」是核对过的事实', () => {
  test('干净库的试运行、版本拒绝、已是 v2、文件不存在：都打印核对结果，且确实没变', () => {
    const dir = scratch()
    try {
      const v1 = join(dir, 'v1.db')
      makeV1Db(v1)
      const v99 = join(dir, 'v99.db')
      makeV2Db(v99)
      const d = openDb(v99)
      d.run("UPDATE meta SET v = '99' WHERE k = 'schema_version'")
      d.close()
      const v2 = join(dir, 'v2.db')
      makeV2Db(v2)
      for (const [path, args, code] of [
        [v1, ['--dry-run'], EXIT.OK], [v99, [], EXIT.REFUSED], [v2, [], EXIT.OK], [v2, ['--dry-run'], EXIT.OK],
      ] as const) {
        const before = fileSet(path)
        const r = runCli([path, ...args])
        assert.equal(r.status, code, r.out)
        assert.match(r.out, VERIFIED)
        assert.deepEqual(fileSet(path), before)
      }
      const missing = join(dir, '没有这个库.db')
      const r = runCli([missing])
      assert.equal(r.status, EXIT.REFUSED, r.out)
      assert.match(r.out, /已核对：没有创建任何文件/)
      assert.equal(existsSync(missing), false)
    } finally {
      cleanup(dir)
    }
  })

  test('第二层（加锁检测）：伴随文件检查之后、加锁之前有人打开了库 → 拒绝，并如实报告文件有变化，非 0 退出', async () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      makeV1Db(path)
      const hash = sha(path)
      let holder: ReturnType<typeof openDb> | null = null
      const lines: string[] = []
      const report = await migrateV1ToV2(path, {
        log: l => lines.push(l),
        hooks: {
          beforeOpen: () => {
            holder = openDb(path)                        // 模拟工程记录恰好在这时启动
            holder.get('SELECT COUNT(*) AS n FROM items')
          },
        },
      })
      const out = lines.join('\n')
      try {
        assert.ok(holder, '钩子应在打开原库之前被调用')
        assert.equal(report.outcome, 'refused', out)
        assert.match(out, /数据库正被占用/)
        assert.equal(report.exitCode, EXIT.SOURCE_CHANGED, out)
        assert.notEqual(report.exitCode, EXIT.OK)
        assert.match(out, /核对发现原库文件有变化/)
        assert.match(out, /data\.db-wal：原来不存在，现在出现了/)
        assert.equal(VERIFIED.test(out), false, '核对不上就不许说没有改动')
      } finally {
        (holder as ReturnType<typeof openDb> | null)?.close()
      }
      assert.equal(sha(path), hash, '占用方只读过，关掉之后主文件仍是原样')
      assert.deepEqual(readdirSync(dir), ['data.db'])
    } finally {
      cleanup(dir)
    }
  })
})

/** v1 库里放一个带 U+0000 的备注，和一个存成 REAL 的 sync_rev（INTEGER 亲和列存不下的小数会保留 REAL）。 */
function makeTrickyV1(path: string): void {
  makeV1Db(path)
  const d = new DatabaseSync(path)
  d.prepare('UPDATE items SET note = ? WHERE id = ?').run('prefix\0BEFORE', V1_IDS.note)
  d.exec(`UPDATE items SET sync_rev = 0.1 + 0.2 WHERE id = '${V1_IDS.taskRepeat}'`)
  const t = d.prepare(`SELECT typeof(sync_rev) AS t, sync_rev AS v, hex(CAST(note AS BLOB)) AS h FROM items WHERE id IN ('${V1_IDS.taskRepeat}', '${V1_IDS.note}') ORDER BY id`).all() as { t: string; v: number; h: string }[]
  d.close()
  assert.equal(t[1]!.t, 'real', '前提：sync_rev 存成了 REAL')
  assert.equal(t[1]!.v, 0.30000000000000004)
  assert.equal(t[0]!.h, Buffer.from('prefix\0BEFORE').toString('hex').toUpperCase(), '前提：备注里真的有 U+0000')
}

describe('D2 · 对拍无损：完整字节 ＋ 存储类型', () => {
  const pokes: { name: string; poke: (db: DatabaseSync) => void; expect: 'pass' | 'fail' }[] = [
    { name: '含空字符、没变化的文本 → 通过', poke: () => {}, expect: 'pass' },
    { name: '空字符之后不同（prefix\\0BEFORE → prefix\\0AFTER）→ 不一致', poke: db => { db.prepare('UPDATE items SET note = ? WHERE id = ?').run('prefix\0AFTER', V1_IDS.note) }, expect: 'fail' },
    { name: 'REAL 变了一点（0.1+0.2 → 0.3）→ 不一致', poke: db => db.exec(`UPDATE items SET sync_rev = 0.3 WHERE id = '${V1_IDS.taskRepeat}'`), expect: 'fail' },
    { name: 'REAL 重新写入同一个值 → 通过', poke: db => db.exec(`UPDATE items SET sync_rev = 0.1 + 0.2 WHERE id = '${V1_IDS.taskRepeat}'`), expect: 'pass' },
  ]
  for (const p of pokes) {
    test(p.name, async () => {
      const dir = scratch()
      try {
        const path = join(dir, 'data.db')
        makeTrickyV1(path)
        const lines: string[] = []
        const report = await migrateV1ToV2(path, { log: l => lines.push(l), hooks: { afterCommit: p.poke } })
        const out = lines.join('\n')
        if (p.expect === 'pass') {
          assert.equal(report.outcome, 'migrated', out)
          assert.equal(report.exitCode, EXIT.OK)
          return
        }
        assert.equal(report.outcome, 'verify-failed', out)
        assert.equal(report.exitCode, EXIT.VERIFY_FAILED)
        assert.ok(report.checks.some(c => !c.ok && /items 原有 31 列逐条一致/.test(c.name)), JSON.stringify(report.checks))
        assert.ok(report.backupPath && out.includes(report.backupPath))
        /* 备份保留原值（v1），库没有被自动恢复（仍是 v2） */
        const b = openDb(report.backupPath!, { readonly: true })
        const a = openDb(path, { readonly: true })
        try {
          assert.equal(b.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '1')
          assert.equal(b.get<{ h: string }>('SELECT hex(CAST(note AS BLOB)) AS h FROM items WHERE id = ?', V1_IDS.note)?.h,
            Buffer.from('prefix\0BEFORE').toString('hex').toUpperCase())
          assert.equal(b.get<{ t: string }>('SELECT typeof(sync_rev) AS t FROM items WHERE id = ?', V1_IDS.taskRepeat)?.t, 'real')
          assert.equal(a.get<{ v: string }>("SELECT v FROM meta WHERE k = 'schema_version'")?.v, '2')
        } finally {
          a.close()
          b.close()
          for (const s of ['-wal', '-shm']) { try { rmSync(report.backupPath! + s) } catch { /* 没有就算了 */ } }
        }
        assert.equal(readdirSync(join(dir, '备份', '迁移前')).length, 1)
      } finally {
        cleanup(dir)
      }
    })
  }

  test('比较函数本身：整数 1 与文本 \'1\'、整数 1 与 REAL 1.0、空字符之后不同 → 不一致；同值（含空字符、REAL、BLOB、NULL）→ 一致', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("ATTACH DATABASE ':memory:' AS other")
      for (const s of ['main', 'other']) db.exec(`CREATE TABLE ${s}.t (id TEXT PRIMARY KEY, x)`)   // x 无类型：不做亲和转换
      /* 数值一律写成 SQL 字面量：node:sqlite 把 JS 的 number 绑定成 REAL（实测 1 → 1.0），
       * 用绑定参数就造不出「整数 1」。含 U+0000 的文本只能走绑定参数。 */
      const lit = (s: string, id: string, sqlValue: string): void => { db.exec(`INSERT INTO ${s}.t VALUES ('${id}', ${sqlValue})`) }
      const txt = (s: string, id: string, x: string): void => { db.prepare(`INSERT INTO ${s}.t VALUES (?, ?)`).run(id, x) }
      lit('main', 'int-vs-text', '1'); lit('other', 'int-vs-text', "'1'")
      lit('main', 'int-vs-real', '1'); lit('other', 'int-vs-real', '1.0')
      txt('main', 'nul-diff', 'p\0X'); txt('other', 'nul-diff', 'p\0Y')
      txt('main', 'nul-same', 'p\0Z'); txt('other', 'nul-same', 'p\0Z')
      lit('main', 'real-same', '0.1 + 0.2'); lit('other', 'real-same', '0.1 + 0.2')
      lit('main', 'blob-same', "x'00ff10'"); lit('other', 'blob-same', "x'00ff10'")
      lit('main', 'null-same', 'NULL'); lit('other', 'null-same', 'NULL')
      lit('main', 'int-same', '9007199254740993'); lit('other', 'int-same', '9007199254740993')   // 超过 2^53，JS number 表示不了
      lit('main', 'int-big-diff', '9007199254740993'); lit('other', 'int-big-diff', '9007199254740992')
      txt('main', 'case', 'abc'); txt('other', 'case', 'ABC')
      assert.equal(db.prepare("SELECT typeof(x) AS t FROM main.t WHERE id = 'int-vs-text'").get()!['t'], 'integer', '前提：造出了整数')

      const diffs = diffRowsLossless(db, 'main', 'other', 't', 'id', ['id', 'x'])
      const ids = diffs.join('\n')
      for (const id of ['int-vs-text', 'int-vs-real', 'nul-diff', 'int-big-diff', 'case']) assert.ok(ids.includes(id), `${id} 应判为不一致：${ids}`)
      for (const id of ['nul-same', 'real-same', 'blob-same', 'null-same', 'int-same']) assert.equal(ids.includes(`${id}.`), false, `${id} 应判为一致：${ids}`)
    } finally {
      db.close()
    }
  })

  test('测试脚手架 dumpItems 也无损：分得清空字符之后的差异和 REAL 的最后一位', () => {
    const db = openDb(':memory:')
    try {
      db.exec(V2_SCHEMA)
      db.run(`INSERT INTO items (id, canonical_type, canonical_status, text, business_date, created_at_ms, updated_at_ms, status_updated_at_ms, note, sync_rev)
              VALUES ('x', 'WORK_NOTE', 'OPEN', 't', '2026-09-28', 1, 1, 1, ?, 0.1 + 0.2)`, 'p\0A')
      const a = dumpItems(db, V1_ITEM_COLUMNS)
      db.run("UPDATE items SET note = ? WHERE id = 'x'", 'p\0B')
      const b = dumpItems(db, V1_ITEM_COLUMNS)
      assert.notDeepEqual(b, a, '空字符之后的差异')
      db.run("UPDATE items SET note = ?, sync_rev = 0.3 WHERE id = 'x'", 'p\0A')
      const c = dumpItems(db, V1_ITEM_COLUMNS)
      assert.notDeepEqual(c, a, 'REAL 0.30000000000000004 与 0.3')
      db.run("UPDATE items SET sync_rev = 0.1 + 0.2 WHERE id = 'x'")
      assert.deepEqual(dumpItems(db, V1_ITEM_COLUMNS), a, '改回原值应当一致')
    } finally {
      db.close()
    }
  })
})
