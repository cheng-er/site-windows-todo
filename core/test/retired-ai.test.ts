import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import { clearRetiredAiSettings } from '../src/service/retired-ai.ts'
import { METHODS, RpcError } from '../src/rpc.ts'

test('1.6 启动清理只删旧 AI 配置与密钥，可重复执行，保留数据、审计与结构', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  const id = h.seed({ text: '保留事项' })
  h.db.run('UPDATE items SET manual_urgent = 1 WHERE id = ?', id)
  h.rpc.dispatch('items.patch', { id, priority: 'high', __ai: { opId: 'old-ai-op', provider: 'P', model: 'M' } })
  const removed = ['ai_settings', 'ai_key_enc:openai', 'ai_key_enc:custom_1', 'ai_key_enc:孤立服务商']
  const kept = ['ai_settings_backup', 'aiXkeyXenc:other', 'ai_key_enc', 'sync_password_enc',
    'templates', 'date_timezone', 'ai.undo:history']
  for (const k of [...removed, ...kept]) h.db.run('INSERT INTO meta(k,v) VALUES (?,?)', k, `原值:${k}`)
  const snapshot = () => JSON.stringify([
    h.db.all('SELECT type,name,sql FROM sqlite_master ORDER BY name'),
    ...h.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .map(({ name }) => h.db.all(`SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY rowid`)
        .filter(row => name !== 'meta' || !removed.includes((row as { k: string }).k))),
  ])
  const before = snapshot()
  for (let n = 0; n < 2; n++) {
    clearRetiredAiSettings(h.db)
    for (const k of removed) assert.equal(h.db.get('SELECT v FROM meta WHERE k=?', k), undefined)
    assert.equal(snapshot(), before)
  }
  assert.equal((h.rpc.dispatch('ai.ops', {}) as unknown[]).length, 1)
  assert.equal((h.rpc.dispatch('ai.undo', { opId: 'old-ai-op' }) as { undone: number }).undone, 1)
  assert.equal(h.svc.get(id).priority, 'normal')
})

test('1.6 内置 AI RPC 在本机和远程均拒绝，审计撤销的权限不变', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  for (const method of ['ai.settings', 'ai.configure', 'ai.probe', 'assist.available', 'assist.myDayFirst', 'assist.quadCheckup']) {
    assert.equal(METHODS[method], undefined, method)
    for (const caller of ['local', 'remote'] as const) {
      assert.throws(() => h.rpc.dispatch(method, {}, caller),
        (e: unknown) => e instanceof RpcError && e.code === 'UNKNOWN_METHOD')
    }
  }
  for (const method of ['ai.ops', 'ai.undo']) assert.equal(METHODS[method]!.permission, 'local-only')
})

test('清理写入失败时向启动层报错，整条删除语句回滚', t => {
  const h = makeHarness()
  t.after(() => h.db.close())
  h.db.run("INSERT INTO meta(k,v) VALUES ('ai_settings','旧配置'),('ai_key_enc:p','旧密文')")
  h.db.exec("CREATE TRIGGER fail_ai_cleanup BEFORE DELETE ON meta WHEN OLD.k GLOB 'ai_key_enc:*' BEGIN SELECT RAISE(ABORT, 'cleanup failed'); END")
  assert.throws(() => clearRetiredAiSettings(h.db), /cleanup failed/)
  assert.equal(h.db.all("SELECT k FROM meta WHERE k = 'ai_settings' OR k GLOB 'ai_key_enc:*'").length, 2)
})
