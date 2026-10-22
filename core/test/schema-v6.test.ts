import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openDb } from '../src/db.ts'

const current = readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const contract = readFileSync(new URL('../../docs/architecture/05-笔记层与工程契约.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const blocks = [...contract.matchAll(/### 三\.[12][\s\S]*?```sql\n([\s\S]*?)\n```/g)].map(m => m[1]!)
const newTables = ['projects', 'item_projects', 'note_template_snapshots', 'notes', 'note_links', 'note_edit_log', 'op_batches', 'request_keys']

test('新建 schema 6：契约两段 DDL 逐字一致，八张新表与全部命名索引齐全', () => {
  assert.equal(blocks.length, 2, '契约里应恰有 §三.1、§三.2 两段 DDL')
  for (const ddl of blocks) assert.ok(current.includes(ddl), '001-init.sql 必须逐字收录契约 DDL')
  const db = openDb(':memory:')
  try {
    db.exec(current)
    assert.equal(db.get<{v:string}>("SELECT v FROM meta WHERE k='schema_version'")?.v, '6')
    const names = db.all<{name:string}>("SELECT name FROM sqlite_master WHERE type IN ('table','index')").map(r => r.name)
    for (const name of [...newTables, ...blocks.flatMap(ddl => [...ddl.matchAll(/CREATE (?:UNIQUE )?INDEX (\w+)/g)].map(m => m[1]!))]) assert.ok(names.includes(name), name)
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
  } finally { db.close() }
})

test('schema 6 保留冻结 v4 全部旧表列定义、约束与索引原文',()=>{
  const before=openDb(':memory:'), after=openDb(':memory:')
  try {
    before.exec(readFileSync(new URL('../schema/004-frozen-v4.sql',import.meta.url),'utf8').replaceAll('\r\n','\n'));after.exec(current)
    for (const object of before.all<{name:string;sql:string|null}>("SELECT name,sql FROM sqlite_master")) {
      assert.equal(after.get<{sql:string|null}>("SELECT sql FROM sqlite_master WHERE name=?",object.name)?.sql,object.sql,object.name)
    }
    assert.equal(after.all('PRAGMA table_info(items)').length,40)
  }finally{before.close();after.close()}
})

function fixture() {
  const db = openDb(':memory:'); db.exec(current)
  db.run("INSERT INTO items(id,canonical_type,canonical_status,business_date,created_at_ms,updated_at_ms,status_updated_at_ms) VALUES ('i','WORK_TASK','OPEN','2026-10-22',1,1,1)")
  db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('p','工程','工程',1,1)")
  db.run('INSERT INTO note_template_snapshots VALUES (?,?,?,?,?,?)', 'a'.repeat(64), 'meeting', 1, '会议', '{}', 1)
  for (const id of ['n','target']) db.run("INSERT INTO notes(id,template_id,def_hash,business_date,created_at_ms,updated_at_ms,created_by) VALUES (?,'meeting',?,'2026-10-22',1,1,'ui')", id, 'a'.repeat(64))
  return db
}

test('schema 6：关系目标、action 块标记、props 对象、回收站成对、工程重名与外键约束拒绝非法值', () => {
  const db = fixture()
  try {
    const link = (rel:string,item:string|null,target:string|null,block:string|null) => db.run('INSERT INTO note_links VALUES (?,?,?,?,?,?,?,?,?)', 'l','n',rel,item,target,block,1,'ui','batch')
    assert.throws(() => link('about',null,null,null), /CHECK/)
    assert.throws(() => link('about','i','target',null), /CHECK/)
    assert.throws(() => link('action','i',null,null), /CHECK/)
    for (const block of ['t-short','t-ABCDEFGH','t-12345678x','t-1234567!']) assert.throws(() => link('action','i',null,block), /CHECK/)
    assert.throws(() => link('about','i',null,'t-12345678'), /CHECK/)
    assert.throws(() => link('about',null,'n',null), /CHECK/)
    assert.throws(() => db.run("UPDATE notes SET props='[]' WHERE id='n'"), /CHECK/)
    assert.throws(() => db.run("UPDATE notes SET trashed_at_ms=1 WHERE id='n'"), /CHECK/)
    assert.throws(() => db.run("UPDATE notes SET purge_after_ms=1 WHERE id='n'"), /CHECK/)
    assert.throws(() => db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms) VALUES ('dup','工程','工程',1,1)"), /UNIQUE/)
    db.run("INSERT INTO projects(id,name,name_key,created_at_ms,updated_at_ms,archived_at_ms) VALUES ('archived','工程','工程',1,1,2)")
    assert.throws(() => db.run("INSERT INTO item_projects VALUES ('i','missing',1)"), /FOREIGN KEY/)
    assert.throws(() => db.run("UPDATE notes SET def_hash=? WHERE id='n'", 'b'.repeat(64)), /FOREIGN KEY/)
    link('action','i',null,'t-12345678')
    db.run("UPDATE notes SET props='{}',trashed_at_ms=1,purge_after_ms=2 WHERE id='n'")
  } finally { db.close() }
})

test('schema 6：删除事项及来源/目标笔记级联关系，有事项或笔记引用的工程不可删除', () => {
  const db = fixture()
  try {
    db.run("INSERT INTO item_projects VALUES ('i','p',1)")
    assert.throws(() => db.run("DELETE FROM projects WHERE id='p'"), /FOREIGN KEY/)
    db.run("INSERT INTO note_links VALUES ('li','n','action','i',NULL,'t-12345678',1,'ui','b')")
    db.run("DELETE FROM items WHERE id='i'")
    assert.equal(db.all('SELECT * FROM item_projects').length,0)
    assert.equal(db.all('SELECT * FROM note_links').length,0)
    db.run("UPDATE notes SET project_id='p' WHERE id='n'")
    assert.throws(() => db.run("DELETE FROM projects WHERE id='p'"), /FOREIGN KEY/)
    db.run("INSERT INTO note_links VALUES ('lt','n','about',NULL,'target',NULL,1,'ui','b')")
    db.run("DELETE FROM notes WHERE id='target'")
    assert.equal(db.all('SELECT * FROM note_links').length,0)
    db.run("INSERT INTO notes(id,template_id,def_hash,business_date,created_at_ms,updated_at_ms,created_by) VALUES ('target','meeting',?,'2026-10-22',1,1,'ui')", 'a'.repeat(64))
    db.run("INSERT INTO note_links VALUES ('ls','n','about',NULL,'target',NULL,1,'ui','b')")
    db.run("DELETE FROM notes WHERE id='n'")
    assert.equal(db.all('SELECT * FROM note_links').length,0)
    assert.deepEqual(db.all('PRAGMA foreign_key_check'),[])
  } finally { db.close() }
})
