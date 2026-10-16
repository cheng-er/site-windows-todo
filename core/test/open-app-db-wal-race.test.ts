import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { testTempDir } from './temp-dir-node.ts'
import { openDb, type Db } from '../src/db.ts'
import { openAppDb, NotAppDatabaseError, SchemaVersionError, EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const SQL = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8')
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
const scratch = () => testTempDir(join(tmpdir(), 'p143b-wal-race-'))

function walFixture(kind: 'schema' | 'version' | 'drop'): { path: string; writer: Db } {
  const path = join(scratch(), 'data.db')
  const writer = openDb(path)
  writer.exec('PRAGMA wal_autocheckpoint = 0')
  if (kind === 'schema') writer.exec(SQL)
  else {
    writer.exec(SQL)
    if (kind === 'version') writer.exec("UPDATE meta SET v='2' WHERE k='schema_version'")
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    if (kind === 'version') writer.exec(`UPDATE meta SET v='${EXPECTED_SCHEMA_VERSION}' WHERE k='schema_version'`)
    else writer.exec('DROP TABLE items')
  }
  assert.ok(existsSync(path + '-wal'))
  return { path, writer }
}

for (const kind of ['schema', 'version'] as const) {
  for (const crashed of [false, true]) {
    test(`已提交 WAL ${kind}，${crashed ? '无连接崩溃快照且无-shm' : 'writer仍连接'}：正常v3可写打开`, () => {
      const fixture = walFixture(kind)
      let target = fixture.path
      try {
        if (crashed) {
          target = join(scratch(), 'snapshot.db')
          copyFileSync(fixture.path, target)
          copyFileSync(fixture.path + '-wal', target + '-wal')
          fixture.writer.close()
          assert.equal(existsSync(target + '-shm'), false)
        }
        const result = openAppDb(target, SQL)
        try {
          assert.equal(result.fresh, false)
          assert.equal(result.schemaVersion, EXPECTED_SCHEMA_VERSION)
          result.db.exec("INSERT INTO meta VALUES('r2-write','ok')")
          assert.equal(result.db.get<{ v: string }>("SELECT v FROM meta WHERE k='r2-write'")?.v, 'ok')
        } finally { result.db.close() }
      } finally { if (!crashed) fixture.writer.close() }
    })
  }
}

for (const crashed of [false, true]) {
  test(`WAL已提交DROP items，${crashed ? '无连接无-shm' : 'writer仍连接'}：拒开且主文件SHA256不变`, () => {
    const fixture = walFixture('drop')
    let target = fixture.path
    try {
      if (crashed) {
        target = join(scratch(), 'snapshot.db')
        copyFileSync(fixture.path, target)
        copyFileSync(fixture.path + '-wal', target + '-wal')
        fixture.writer.close()
        assert.equal(existsSync(target + '-shm'), false)
      }
      const before = sha(target), walBefore = sha(target + '-wal')
      assert.throws(() => { openAppDb(target, SQL).db.close() }, NotAppDatabaseError)
      assert.equal(sha(target), before, '被拒主文件不许checkpoint或变更')
      assert.equal(sha(target + '-wal'), walBefore, '已提交WAL内容保留')
    } finally { if (!crashed) fixture.writer.close() }
  })
}

for (const kind of ['external', 'v2', 'meta-only'] as const) {
  test(`探针后替换为${kind}：最终可写连接在PRAGMA之前拒绝，替换库SHA256不变`, () => {
    const dir = scratch(), path = join(dir, 'data.db'), replacement = join(dir, 'replacement.db')
    const original = openAppDb(path, SQL).db
    original.exec('PRAGMA journal_mode=DELETE')
    original.close()
    const foreign = openDb(replacement)
    foreign.exec(kind === 'external' ? 'CREATE TABLE external(id TEXT)' : kind === 'v2'
      ? "CREATE TABLE items(id TEXT);CREATE TABLE meta(k TEXT,v TEXT);INSERT INTO meta VALUES('schema_version','2')"
      : `CREATE TABLE meta(k TEXT,v TEXT);INSERT INTO meta VALUES('schema_version','${EXPECTED_SCHEMA_VERSION}')`)
    foreign.exec('PRAGMA journal_mode=DELETE')
    foreign.close()
    const before = sha(replacement)
    const openWithHook = openAppDb as unknown as (p: string, sql: string, opts: { beforeWritableOpen: () => void }) => { db: Db }
    assert.throws(() => { openWithHook(path, SQL, { beforeWritableOpen: () => copyFileSync(replacement, path) }).db.close() },
      kind === 'v2' ? SchemaVersionError : NotAppDatabaseError)
    assert.equal(sha(path), before)
    assert.deepEqual(readdirSync(dir).sort(), ['data.db', 'replacement.db'])
  })
}

test('探针后换成WAL已DROP items的崩溃快照：可写拒开关闭也不能checkpoint', () => {
  const fixture=walFixture('drop'), snapshot=join(scratch(),'snapshot.db')
  copyFileSync(fixture.path,snapshot);copyFileSync(fixture.path+'-wal',snapshot+'-wal');fixture.writer.close()
  const path=join(scratch(),'data.db'), original=openAppDb(path,SQL).db
  original.exec('PRAGMA journal_mode=DELETE');original.close()
  const before=sha(snapshot),walBefore=sha(snapshot+'-wal')
  assert.throws(()=>openAppDb(path,SQL,{beforeWritableOpen:()=>{
    copyFileSync(snapshot,path);copyFileSync(snapshot+'-wal',path+'-wal')
  }}),NotAppDatabaseError)
  assert.equal(sha(path),before)
  assert.equal(sha(path+'-wal'),walBefore)
})

for (const version of [1,2,3,EXPECTED_SCHEMA_VERSION+1]) {
  test(`拒开v${version}库主文件SHA256不变且DELETE库不添sidecar`,()=>{
    const dir=scratch(),path=join(dir,'data.db'),db=openDb(path)
    db.exec(SQL);db.run("UPDATE meta SET v=? WHERE k='schema_version'",String(version));db.exec('PRAGMA journal_mode=DELETE');db.close()
    const before=sha(path)
    assert.throws(()=>openAppDb(path,SQL),SchemaVersionError)
    assert.equal(sha(path),before);assert.deepEqual(readdirSync(dir),['data.db'])
  })
}
