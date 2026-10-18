import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, mkdirSync, symlinkSync, rmSync, linkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentMemory, parseMemory, formatMemory } from '../src/agent/memory.ts'

const input = { type: '偏好', text: '回复先说结论。', scope: '全部', basis: '明说', source: '会话一' }
function setup(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'shanji-memory-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new AgentMemory(dir, () => Date.parse('2026-10-18T08:30:00Z'))
  const call = (method: string, p = {}, actor = { client: '测试工具' }) => store.dispatch(method, p, actor) as Promise<any>
  return { dir, root: join(dir, '记忆'), store, call }
}

test('记忆增改、相近查重、取代、停用及撤销往返；不删除，日志保留改前改后和调用方', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  const id = created.memory.id
  assert.equal(created.action, 'created')
  assert.equal((await h.call('memory.index')).lines.length, 1)
  const updated = await h.call('memory.write', { ...input, text: '回复先说结论！' })
  assert.equal(updated.action, 'updated'); assert.equal(updated.memory.id, id)
  assert.equal((await h.call('memory.undo', { opId: updated.opId })).undone, 1)
  assert.equal((await h.call('memory.get', { id })).text, input.text)
  const replacement = await h.call('memory.supersede', { id, text: '回复先说结果，再给证据。' })
  assert.equal((await h.call('memory.get', { id })).status, '已被取代')
  assert.equal((await h.call('memory.undo', { opId: replacement.opId })).undone, 2)
  const stopped = await h.call('memory.deactivate', { id })
  assert.equal((await h.call('memory.index')).lines.length, 0)
  await h.call('memory.undo', { opId: stopped.opId })
  assert.equal((await h.call('memory.search', { q: '结论', type: '偏好', scope: '全部' })).length, 1)
  await h.call('memory.undo', { opId: created.opId })
  assert.equal((await h.call('memory.index')).lines.length, 0)
  assert.equal(readdirSync(join(h.root, '偏好')).length, 2)
  const log = readFileSync(join(h.root, '变更记录.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x))
  assert.ok(log.some(x => x.actor?.client === '测试工具' && x.changes?.[0]?.before && x.changes?.[0]?.after))
  assert.ok(log.every(x => x.opId && x.at))
  await assert.rejects(h.call('memory.delete', { id }), (e: any) => e.code === 'UNKNOWN_METHOD')
})

test('扫描缓存能看到同长度手改；坏格式和重复 id 只跳过该文件，撤销不覆盖手改', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  const path = join(h.root, '偏好', readdirSync(join(h.root, '偏好'))[0]!)
  writeFileSync(path, readFileSync(path, 'utf8').replace('回复先说结论。', '回复先说证据。'))
  assert.equal((await h.call('memory.get', { id: created.memory.id })).text, '回复先说证据。')
  const undo = await h.call('memory.undo', { opId: created.opId })
  assert.equal(undo.undone, 0); assert.match(undo.skipped[0].reason, /修改/)
  writeFileSync(join(h.root, '偏好', '坏格式.md'), '---\nid: 缺字段\n---\n一句话。')
  let index = await h.call('memory.index')
  assert.equal(index.lines.length, 1); assert.ok(index.errors.some((e: any) => e.file === '偏好/坏格式.md'))
  writeFileSync(join(h.root, '偏好', '重复.md'), readFileSync(path))
  index = await h.call('memory.index')
  assert.equal(index.lines.length, 0); assert.equal(index.errors.length, 3)
})

test('目录最多 120 行，使用和更新参与排序；并发写串行，不漏日志', async t => {
  const h = setup(t)
  // 各条内容不相近，避免将去重测试变成容量测试。
  const values = await Promise.all(Array.from({ length: 123 }, (_, n) => h.call('memory.write', { ...input, text: `主题${n.toString(36)}：${String.fromCodePoint(0x4e00 + n).repeat(12)}。` })))
  const index = await h.call('memory.index')
  assert.equal(index.lines.length, 120)
  assert.equal(readFileSync(join(h.root, '目录.md'), 'utf8').trim().split('\n').length, 120)
  await h.call('memory.get', { id: values[0].memory.id })
  assert.ok((await h.call('memory.index')).lines[0].includes(values[0].memory.id))
  assert.equal((await h.store.recent()).changes.length, 20)
  assert.equal((await h.call('memory.search', { q: '主题' })).length, 123)
})

test('路径穿越、额外路径字段、根目录和子目录 junction、日志链接均拒绝，不接触外部文件', async t => {
  const h = setup(t)
  await assert.rejects(h.call('memory.get', { id: '../secret' }), (e: any) => e.code === 'BAD_PARAMS')
  await assert.rejects(h.call('memory.write', { ...input, path: '../secret' }), (e: any) => e.code === 'BAD_PARAMS')
  const outside = join(h.dir, 'outside'); mkdirSync(outside)
  symlinkSync(outside, h.root, 'junction')
  await assert.rejects(h.call('memory.write', input), (e: any) => e.code === 'FORBIDDEN')
  rmSync(h.root)
  mkdirSync(h.root); symlinkSync(outside, join(h.root, '偏好'), 'junction')
  await assert.rejects(h.call('memory.write', input), (e: any) => e.code === 'FORBIDDEN')
  // 分类文件夹是链接时读路径只跳过它并提示，不让整个记忆失败（1.6 打包前复核 I3）。
  const index = await h.call('memory.index')
  assert.deepEqual(index.lines, []); assert.ok(index.errors.some((e: any) => e.file === '偏好' && e.reason.includes('已跳过')))
  assert.deepEqual(await h.call('memory.search', { q: '结论' }), [])
  assert.deepEqual(readdirSync(outside), [])
})

test('日志或正文硬链接到外部文件时拒绝读写；日志的已存在行永不重写', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  const journal = join(h.root, '变更记录.jsonl'), prefix = readFileSync(journal, 'utf8')
  await h.call('memory.deactivate', { id: created.memory.id })
  assert.ok(readFileSync(journal, 'utf8').startsWith(prefix))
  const outside = join(h.dir, '外部文件'); writeFileSync(outside, '外部内容')
  rmSync(journal); linkSync(outside, journal)
  await assert.rejects(h.call('memory.write', input), (e: any) => e.code === 'FORBIDDEN')
  assert.equal(readFileSync(outside, 'utf8'), '外部内容')
  rmSync(journal)
  const path = join(h.root, '偏好', readdirSync(join(h.root, '偏好'))[0]!)
  rmSync(path); linkSync(outside, path)
  // 条目硬链接到外部：只跳过这一条并提示，外部内容不读出（1.6 打包前复核 I3）。
  const index = await h.call('memory.index')
  const file = `偏好/${readdirSync(join(h.root, '偏好'))[0]}`
  assert.deepEqual(index.lines, []); assert.ok(index.errors.some((e: any) => e.file === file && e.reason.includes('硬链接')))
  assert.ok(!JSON.stringify(index).includes('外部内容'))
  await assert.rejects(h.call('memory.get', { id: created.memory.id }), (e: any) => e.code === 'NOT_FOUND')
  assert.equal(readFileSync(outside, 'utf8'), '外部内容')
})

test('重启后最近使用排序和撤销仍有效，手改超大文件只跳过，重复撤销不会再次改动', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  await h.call('memory.get', { id: created.memory.id })
  const next = new AgentMemory(h.dir)
  assert.ok((await next.dispatch('memory.index') as any).lines[0].includes(created.memory.id))
  assert.equal((await next.dispatch('memory.undo', { opId: created.opId }) as any).undone, 1)
  assert.equal((await next.dispatch('memory.undo', { opId: created.opId }) as any).undone, 0)
  writeFileSync(join(h.root, '偏好', '太长.md'), '无效'.repeat(40000))
  assert.equal((await next.dispatch('memory.index') as any).errors.length, 1)
})

test('未完成的写入意图在下次请求恢复；遇到手改冲突拒绝覆盖，并保留原日志', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  const journal = join(h.root, '变更记录.jsonl')
  const log = readFileSync(journal, 'utf8').trim().split('\n').map(x => JSON.parse(x))
  const pending = structuredClone(log[0]); pending.opId = 'pending-operation'
  pending.changes[0].before = pending.changes[0].after
  pending.changes[0].after = formatMemory({ ...parseMemory(pending.changes[0].after), text: '回复请提供验证证据。' })
  writeFileSync(journal, readFileSync(journal, 'utf8') + JSON.stringify(pending) + '\n')
  const restarted = new AgentMemory(h.dir)
  assert.equal((await restarted.dispatch('memory.get', { id: created.memory.id }) as any).text, '回复请提供验证证据。')
  assert.ok(readFileSync(journal, 'utf8').includes('"phase":"commit"'))
  const conflict = structuredClone(pending); conflict.opId = 'pending-conflict'
  conflict.changes[0].before = conflict.changes[0].after
  conflict.changes[0].after = formatMemory({ ...parseMemory(conflict.changes[0].after), text: '再改一次。' })
  writeFileSync(journal, readFileSync(journal, 'utf8') + JSON.stringify(conflict) + '\n')
  const path = join(h.root, conflict.changes[0].path)
  const manual = formatMemory({ ...parseMemory(readFileSync(path, 'utf8')), text: '这是用户最新的手改。' })
  writeFileSync(path, manual)
  await assert.rejects(new AgentMemory(h.dir).dispatch('memory.index'), (e: any) => e.code === 'INTERNAL')
  assert.equal(readFileSync(path, 'utf8'), manual)
})

test('手改把变更记录末尾换行删掉后，下一次追加先补换行，不会粘成坏行（1.6 复验 N2）', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  const journal = join(h.root, '变更记录.jsonl')
  writeFileSync(journal, readFileSync(journal, 'utf8').trimEnd())
  await h.call('memory.get', { id: created.memory.id })
  await h.call('memory.deactivate', { id: created.memory.id })
  // 换一个实例重读，绕开进程内缓存
  const fresh = new AgentMemory(h.dir, () => Date.parse('2026-10-18T08:30:00Z'))
  assert.deepEqual(((await fresh.dispatch('memory.index', {})) as any).errors, [])
  assert.ok(readFileSync(journal, 'utf8').split('\n').filter(Boolean).every(line => JSON.parse(line).opId))
})

test('手写 YAML 引号、来源列表、绝对日期可读取；坏日期、字段、换行和越界日志路径拒绝', async t => {
  const h = setup(t)
  const created = await h.call('memory.write', input)
  const raw = formatMemory(created.memory).replace('source: "会话一"', 'source:\n  - "事项1"\n  - 事项2').replace('scope: "全部"', "scope: '全部'")
  assert.deepEqual(parseMemory(raw).source, ['事项1', '事项2'])
  assert.throws(() => parseMemory(raw.replace(created.memory.created, '2026-02-30T12:00:00+08:00')))
  await assert.rejects(h.call('memory.write', { ...input, text: '第一行\n第二行' }), (e: any) => e.code === 'BAD_PARAMS')
  await assert.rejects(h.call('memory.write', { ...input, scope: '全部\n伪造目录行' }), (e: any) => e.code === 'BAD_PARAMS')
  const journal = join(h.root, '变更记录.jsonl'), original = readFileSync(journal, 'utf8')
  const entry = JSON.parse(original.split('\n')[0]!); entry.opId = 'unsafe'; entry.changes[0].path = '../outside.md'
  writeFileSync(journal, original + JSON.stringify(entry) + '\n')
  // 坏行只读跳过并报告行号；修好之前拒绝写入（1.6 打包前复核 I3）。
  const bad = original.split('\n').filter(Boolean).length + 1
  const index = await h.call('memory.index')
  assert.equal(index.lines.length, 1)
  assert.deepEqual(index.errors, [{ file: '变更记录.jsonl', reason: `第 ${bad} 行格式错误，已跳过；修好之前不能写入新记忆` }])
  const lines = readFileSync(journal, 'utf8')
  assert.equal((await h.call('memory.get', { id: created.memory.id })).text, input.text)
  assert.equal(readFileSync(journal, 'utf8'), lines, '有坏行时读详情不往日志追加（1.6 复验 N2）')
  const another = { ...input, type: '背景', text: '甲方现场代表姓王。' }
  await assert.rejects(h.call('memory.write', another), (e: any) => e.code === 'INTERNAL' && e.message.includes(`第 ${bad} 行`))
  await assert.rejects(h.call('memory.undo', { opId: created.opId }), (e: any) => e.code === 'INTERNAL')
  assert.equal(existsSync(join(h.dir, 'outside.md')), false)
  writeFileSync(journal, readFileSync(journal, 'utf8').split('\n').filter((_, n) => n !== bad - 1).join('\n'))
  assert.deepEqual((await h.call('memory.index')).errors, [])
  assert.equal((await h.call('memory.write', another)).action, 'created')
})
