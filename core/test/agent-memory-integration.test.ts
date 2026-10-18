import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, mkdirSync, writeFileSync, symlinkSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { AgentAccess } from '../../main/src/agent-access.ts'
import { Rpc, METHODS } from '../src/rpc.ts'
import { makeHarness } from './helpers.ts'
import { AgentMemory } from '../src/agent/memory.ts'
import { exportDataPackage } from '../src/service/data-package.ts'
import { openDb } from '../src/db.ts'
import { tarBin } from './tar-bin.ts'

test('主进程真回环接口：写入、overview 目录和坏文件提示、设置页撤销停用；不改数据库、不开放远程', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-main-')), h = makeHarness()
  let opened = ''
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, onStatus() {},
    openFolder: async path => { opened = path; return { opened: true } } })
  t.after(async () => { await controller.stop(); h.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const before = h.db.all('SELECT * FROM meta')
  const revision = h.svc.revision
  await controller.configure({ enabled: true })
  const connection = JSON.parse(readFileSync(join(dir, 'agent-access.json'), 'utf8'))
  const call = async (method: string, params = {}) => {
    const r = await fetch(`http://127.0.0.1:${connection.port}/rpc`, { method: 'POST', headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params, actor: { client: '集成测试', session: '会话', opId: crypto.randomUUID() } }) })
    return r.json() as Promise<any>
  }
  const written = await call('memory.write', { type: '纠正', text: '安全问题按现场确认记录。', scope: '工程', basis: '明说', source: ['事项1'] })
  assert.equal(written.ok, true)
  assert.equal((await call('overview')).value.memory.lines.length, 1)
  writeFileSync(join(dir, '记忆', '纠正', '坏文件.md'), '坏格式')
  const overview = (await call('overview')).value
  assert.equal(overview.memory.errorCount, 1); assert.equal(overview.memory.errors[0].file, '纠正/坏文件.md')
  const rpc = new Rpc({ items: h.svc, filters: {} as never, templates: {} as never, sync: null, saveFile: null, agentAccess: controller }, () => assert.fail('不能广播数据库变更'))
  const recent = await rpc.dispatch('agentAccess.memoryRecent', {}) as any
  assert.equal(recent.changes[0].actor.client, '集成测试')
  await rpc.dispatch('agentAccess.memoryDeactivate', { id: written.value.memory.id })
  assert.equal((await call('memory.index')).value.lines.length, 0)
  const stopped = await controller.memoryRecent()
  await rpc.dispatch('agentAccess.memoryUndo', { opId: stopped.changes[0]!.opId })
  assert.equal((await call('memory.index')).value.lines.length, 1)
  await rpc.dispatch('agentAccess.memoryUndo', { opId: written.value.opId })
  assert.equal((await call('overview')).value.memory.lines.length, 0)
  await rpc.dispatch('agentAccess.memoryOpenFolder', {})
  assert.equal(opened, join(dir, '记忆'))
  for (const method of ['agentAccess.memoryRecent', 'agentAccess.memoryUndo', 'agentAccess.memoryDeactivate', 'agentAccess.memoryOpenFolder']) {
    assert.equal(METHODS[method]!.permission, 'local-only')
    assert.throws(() => rpc.dispatch(method, {}, 'remote'), (e: any) => e.code === 'FORBIDDEN')
    assert.equal((await call(method)).code, 'UNKNOWN_METHOD')
  }
  assert.equal((await call('memory.delete', { id: written.value.memory.id })).code, 'UNKNOWN_METHOD')
  assert.deepEqual(h.db.all('SELECT * FROM meta'), before); assert.equal(h.svc.revision, revision)
  assert.equal(h.db.get<{ n: number }>('SELECT count(*) n FROM edit_log')!.n, 0)
  t.diagnostic(JSON.stringify({ memoryId: written.value.memory.id, opId: written.value.opId, indexed: 1, undone: true, finalLines: 0, errors: ['纠正/坏文件.md'], databaseUnchanged: true, remoteDenied: 4, folder: '记忆' }))
})

test('记忆文件夹整体不可用时 overview 照常返回事项，记忆降级成一条提示（1.6 打包前复核 I3）', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-main-')), h = makeHarness()
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, onStatus() {}, openFolder: async () => ({ opened: true }) })
  t.after(async () => { await controller.stop(); h.db.close(); rmSync(dir, { recursive: true, force: true }) })
  h.svc.create({ type: 'WORK_TASK', text: '核对钢筋进场', dueAt: h.clock.today() })
  const outside = join(dir, 'outside'); mkdirSync(outside); symlinkSync(outside, join(dir, '记忆'), 'junction')
  await controller.configure({ enabled: true })
  const connection = JSON.parse(readFileSync(join(dir, 'agent-access.json'), 'utf8'))
  const call = async (method: string, params = {}) => {
    const r = await fetch(`http://127.0.0.1:${connection.port}/rpc`, { method: 'POST', headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params, actor: { client: '集成测试', opId: crypto.randomUUID() } }) })
    return r.json() as Promise<any>
  }
  const overview = await call('overview')
  assert.equal(overview.ok, true)
  assert.equal(overview.value.today, 1)
  assert.equal(overview.value.counts.reduce((n: number, c: any) => n + c.count, 0), 1)
  assert.deepEqual(overview.value.memory.lines, [])
  assert.equal(overview.value.memory.errorCount, 1)
  assert.equal(overview.value.memory.errors[0].file, '记忆')
  assert.match(overview.value.memory.errors[0].reason, /事项功能不受影响/)
  assert.equal((await call('memory.index')).code, 'FORBIDDEN')
  assert.deepEqual(readdirSync(outside), [])
})

test('完整数据包独立解包含目录、记忆正文、追加日志；拒绝根外 junction 及根目录链接', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-package-'))
  const db = openDb(join(dir, 'data.db'))
  db.exec(readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8'))
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const memory = new AgentMemory(dir)
  await memory.dispatch('memory.write', { type: '背景', text: '东区由现场负责人协调。', scope: '东区', basis: '明说', source: '会话' })
  const outside = join(dir, 'outside'); mkdirSync(outside); writeFileSync(join(outside, '秘密.md'), '不能导出')
  symlinkSync(outside, join(dir, '记忆', '越界'), 'junction')
  const deps = { db, photoRoot: join(dir, '照片'), dictionaryPath: new URL('../../docs/data/数据字典-v3.md', import.meta.url), appVersion: '1.6' }
  const output = join(dir, 'package.zip'), result = await exportDataPackage(deps, output)
  assert.equal(result.ok, true, result.error)
  if (!result.ok) return
  const dest = join(dir, '解包'); mkdirSync(dest)
  execFileSync(tarBin(), ['-xf', output, '-C', dest], { windowsHide: true })
  assert.ok(existsSync(join(dest, '记忆', '目录.md')))
  assert.ok(existsSync(join(dest, '记忆', '变更记录.jsonl')))
  const name = readdirSync(join(dest, '记忆', '背景'))[0]!
  assert.match(readFileSync(join(dest, '记忆', '背景', name), 'utf8'), /东区由现场负责人协调/)
  assert.equal(existsSync(join(dest, '记忆', '越界', '秘密.md')), false)
  assert.ok(result.manifest.skipped.some(e => e.path === '记忆/越界'))
  // 换成根目录链接也不能把外部目录当作记忆根。
  rmSync(join(dir, '记忆'), { recursive: true }); symlinkSync(outside, join(dir, '记忆'), 'junction')
  const linked = await exportDataPackage(deps, join(dir, 'linked.zip'))
  assert.equal(linked.ok, true)
  if (linked.ok) {
    assert.ok(linked.manifest.skipped.some(e => e.path === '记忆'))
    assert.ok(!linked.manifest.files.some(e => e.path.startsWith('记忆/')))
  }
})
