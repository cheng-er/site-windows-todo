import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeHarness } from './helpers.ts'
import { BackupService } from '../src/backup.ts'
import { ingestUplink } from '../src/sync/ingest.ts'
import { diagnoseSharedStamps, repairSharedStamps, STAMP_REPAIR_KEY } from '../src/service/stamp-repair.ts'
import { ItemService } from '../src/service/items.ts'
import { EXPECTED_SCHEMA_VERSION } from '../src/open-app-db.ts'

const history = JSON.parse(readFileSync(new URL('./fixtures/p144-history.json', import.meta.url), 'utf8'))
assert.ok(history.baseCommit.startsWith('72291fa'))
function fixture(name: string, t: { after(fn: () => void): void }) {
  const h = makeHarness(), saved = history.cases[name]
  t.after(() => h.db.close())
  h.db.exec('PRAGMA foreign_keys=OFF')
  h.db.tx(() => {
    for (const [table, rows] of Object.entries(saved.tables) as [string, Record<string, string | number | null>[]][]) {
      h.db.run(`DELETE FROM "${table}"`)
      for (const row of rows) {
        const keys = Object.keys(row)
        h.db.run(`INSERT INTO "${table}" (${keys.map(k => `"${k}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...Object.values(row))
      }
    }
  })
  h.db.exec('PRAGMA foreign_keys=ON')
  // 基点历史录于 schema 3，meta 原样搬进来会把版本号改回 3；库结构是现行 schema，版本号跟现行走，修复前的备份校验才对得上。
  h.db.run("UPDATE meta SET v=? WHERE k='schema_version'", String(EXPECTED_SCHEMA_VERSION))
  const dir = mkdtempSync(join(tmpdir(), 'p144-r2-backup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const backup = new BackupService({ db: h.db, userDataDir: dir, nowMs: () => saved.nowMs + 1000, today: () => h.clock.today() })
  const repair = () => repairSharedStamps({ db: h.db, nowMs: () => saved.nowMs + 1000, backup: () => backup.run('manual') })
  const ingest = (data: unknown) => ingestUplink({ db: h.db, nowMs: () => saved.nowMs + 2000, today: () => h.clock.today() }, data)
  return { h, saved, repair, ingest }
}

for (const name of ['RV-R2', 'RV-R3', 'RV-R4']) {
  test(`${name} 基点真实历史：修复已经拒收的记录，下一轮补齐`, async t => {
    const { h, saved, repair, ingest } = fixture(name, t)
    const before = h.svc.get(saved.id)
    assert.ok(before.updatedAtMs > saved.restore)
    if (name === 'RV-R2') assert.deepEqual(before.photos, [])
    if (name === 'RV-R3') assert.equal(before.text, '手机t1正文')
    const result = await repair()
    console.log(name, JSON.stringify(result))
    assert.equal(result.repaired, 1)
    assert.equal(h.svc.get(saved.id).updatedAtMs, saved.restore)
    ingest(saved.retry)
    assert.equal(h.svc.get(saved.id).text, saved.retry.items[0].text)
    assert.deepEqual(h.svc.get(saved.id).photos, saved.retry.items[0].photos ?? [])
  })
}
for (const name of ['RV-D-mixed', 'RV-D-content-local', 'RV-D-middle']) {
  test(`${name} 出箱已投递：共享/混合批次不修，手机旧正文不能覆盖电脑正文`, async t => {
    const { h, saved, repair, ingest } = fixture(name, t)
    assert.ok(h.db.get<{ n: number }>('SELECT COUNT(*) n FROM sync_outbox')!.n > 0)
    assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) n FROM sync_outbox WHERE delivered=0')!.n, 0)
    const before = h.svc.get(saved.id).updatedAtMs
    const diagnosed = diagnoseSharedStamps(h.db)
    const result = await repair()
    console.log(name, JSON.stringify(result))
    ingest({ ...saved.retry, items: [{ ...saved.retry.items[0], text: '手机旧正文', updated_at_ms: saved.t1 + 1 }] })
    assert.equal(h.svc.get(saved.id).text, '电脑正文')
    assert.equal(result.repaired, 0)
    assert.equal(h.svc.get(saved.id).updatedAtMs, before)
    // 合法混合正文批次本身不是污染疑点，诊断不应给它贴上可疑标签。
    if (name === 'RV-D-mixed') assert.deepEqual(diagnosed.suspicious, [])
  })
}

for (const name of ['RV-ingest-after', 'RV-ingest-middle']) {
  test(`${name} 改正文的摄取保住新共享版本，不降低到旧正文`, async t => {
    const { h, saved, repair, ingest } = fixture(name, t)
    const before = h.svc.get(saved.id).updatedAtMs
    await repair()
    assert.ok(h.svc.get(saved.id).updatedAtMs >= before - (name === 'RV-ingest-middle' ? 1000 : 0))
    ingest({ ...saved.retry, items: [{ ...saved.retry.items[0], text: '手机旧正文', updated_at_ms: saved.t1 + 1 }] })
    assert.equal(h.svc.get(saved.id).text, '手机后来正文')
  })
}

test('维修审计不改变 AI 最近更新时间，修复前 AI 设置仍可撤回', async t => {
  const { h, repair } = fixture('RV-AI', t)
  const id = h.db.get<{ id: string }>("SELECT id FROM items WHERE text='AI草稿'")!.id
  const before = h.svc.get(id).localUpdatedAtMs
  assert.equal((await repair()).repaired, 1)
  assert.equal(h.svc.get(id).localUpdatedAtMs, before)
  assert.equal(h.svc.list().find(i => i.id === id)!.localUpdatedAtMs, before)
  const result = h.rpc.dispatch('ai.undo', { opId: 'r2-ai-edit' }) as { undone: number; skipped: unknown[] }
  assert.ok(result.undone > 0)
  assert.deepEqual(result.skipped, [])
  assert.equal(h.svc.get(id).priority, 'normal')
})

test('AI 新建撤回检查忽略维修审计', async t => {
  const { h, repair } = fixture('RV-AI', t)
  await repair()
  const origin = { opId: 'r2-ai-create-check', provider: 'test-provider', model: 'test-model' }
  let seq = 0
  const svc = new ItemService({ db: h.db, clock: h.clock, ids: {
    item: () => `r2-ai-${++seq}`, timeline: () => `r2-tl-${++seq}`, batch: () => `r2-b-${++seq}`,
  } })
  const { items } = svc.createDrafts([{ type: 'WORK_TASK', text: '可撤回草稿', domain: 'work' }], undefined, origin)
  const id = items[0]!.id
  // 重放真实修复的维护审计，单独守住新建撤回的 source 条件；不伪造污染历史。
  h.db.run(`INSERT INTO edit_log(at_ms,source,item_id,field,op,old_value,new_value,batch_id,result)
    SELECT at_ms,source,?,field,op,old_value,new_value,batch_id,result FROM edit_log WHERE source='maintenance'`, id)
  const result = svc.undoAi(origin.opId)
  assert.equal(result.undone, 1)
  assert.deepEqual(result.skipped, [])
  assert.equal(h.db.get('SELECT 1 FROM items WHERE id=?', id), undefined)
})

test('已修复启动先查标记，不访问诊断表、不备份', async t => {
  const { h, repair } = fixture('RV-R2', t)
  await repair()
  const db = new Proxy(h.db, { get(target, key) {
    if (key === 'all') return () => { throw new Error('幂等命中不得运行诊断') }
    return Reflect.get(target, key)
  } })
  assert.deepEqual(await repairSharedStamps({ db, nowMs: () => 1, backup: async () => { throw new Error('不得备份') } }),
    { outcome: 'already_applied', repaired: 0 })
})

test('r1 曾检查并排除的记录仍会由 r2 重试', async t => {
  const { h, saved, repair } = fixture('RV-R2', t)
  h.db.run("INSERT INTO meta(k,v) VALUES ('p144_stamp_repair_r1','{}')")
  assert.equal((await repair()).repaired, 1)
  assert.equal(h.svc.get(saved.id).updatedAtMs, saved.restore)
  assert.ok(h.db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY))
})

test('修复事务抛异常整体回滚、不落标记，下次成功重试', async t => {
  const { h, saved, repair } = fixture('RV-R2', t)
  const before = h.db.get('SELECT * FROM items WHERE id=?', saved.id)
  h.db.exec("CREATE TRIGGER fail_repair BEFORE UPDATE OF updated_at_ms ON items BEGIN SELECT RAISE(ABORT,'注入修复失败'); END")
  await assert.rejects(repair(), /注入修复失败/)
  assert.deepEqual(h.db.get('SELECT * FROM items WHERE id=?', saved.id), before)
  assert.equal(h.db.get('SELECT 1 FROM meta WHERE k=?', STAMP_REPAIR_KEY), undefined)
  assert.equal(h.db.get<{ n: number }>("SELECT COUNT(*) n FROM edit_log WHERE source='maintenance'")!.n, 0)
  h.db.exec('DROP TRIGGER fail_repair')
  assert.equal((await repair()).repaired, 1)
})
