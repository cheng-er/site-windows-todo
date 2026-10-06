import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { archiveTraceText } from '../import/rules.mjs'
import { makeHarness } from './helpers.ts'
import { askRun } from '../src/ask/run.ts'
import { allowedAskTimeline } from '../src/ask/timeline.ts'
import { itemHits } from '../src/service/search.ts'
import { newItem, toggleDone, setStatus, toggleMyDay, setPlanDate, setDomain, patchItem, deleteItem, delay } from '../src/domain/item.ts'
import type { ItemChange, ItemPatch } from '../src/domain/item.ts'
import type { Item, TimelineAction } from '../src/types.ts'
import type { AiContentScope, AiGateway, AiGatewayRequest } from '../src/service/ai-gateway.ts'

const ON: AiContentScope = { title: true, steps: true, note: true, timeline: true }
const fields = ['title', 'steps', 'note'] as const, marker = '闭水秘密REV2A'
const scopeFor = (mask: number): AiContentScope => ({ ...ON, ...Object.fromEntries(fields.map((key, i) => [key, !(mask & 1 << i)])) })
const variants: readonly (readonly [string, TimelineAction, string])[] = [
  ['A01', 'note', `备注: ${marker}`], ['A02', 'note', `修改备注：${marker}`], ['A03', 'note', `更新了备注 ${marker}`],
  ['A04', 'note', `  \t备注改为 ${marker}  `], ['A05', 'note', `分类改为 协调\n备注改为 ${marker}`],
  ['A06', 'note', `分类改为 协调,备注改为 ${marker}`], ['A07', 'note', `分类改为 协调，备注改为 ${marker}`],
  ['A08', 'note', `分类改为 协调;备注改为 ${marker}`], ['A09', 'note', `分类改为 协调；备注改为 ${marker}`],
  ['A10', 'note', `分类改为 协调、 备注改为 ${marker}`], ['A11', 'note', `改标题 | 修改备注：${marker}`],
  ['A12', 'note', `修改步骤=${marker} / 标题：新标题`], ['A13', 'note', `标题\n改为 ${marker}\r\n步骤：更新\r\n备注：更新`],
  ['A14', 'note', `　标题：${marker}　`], ['A15', 'note', `\t步骤: ${marker}\n`], ['A16', 'note', `前文\r\n更新了步骤 ${marker}`],
  ['A17', 'note', `更新了标题 ${marker}`], ['A18', 'note', `备注（${marker}）`], ['A19', 'note', `note: ${marker}`],
  ['A20', 'note', `NOTE：${marker}`], ['A21', 'note', `ｎｏｔｅ：${marker}`], ['A22', 'note', `title: ${marker}`],
  ['A23', 'note', `steps: ${marker}`], ['A24', 'status', `修改备注：${marker}`], ['A25', 'status', `标题：${marker}`],
  ['A26', 'status', `步骤：${marker}`], ['A27', 'due', `备注: ${marker}`], ['A28', 'remind', `改标题、步骤改为 ${marker}`],
  ['A29', 'create', `备注改为 ${marker}`], ['A30', 'delay', JSON.stringify({ note: `延期说明 ${marker}` })],
]
async function payload(action: TimelineAction, content: string, scope: AiContentScope, keywords: boolean, keyword = '闭水') {
  const h = makeHarness()
  try {
    h.seed({ id: 'a', text: '闭水公开事项' })
    const entry = { id: 'event', atMs: 2000, action, content }
    h.db.run('INSERT INTO timeline(item_id,at_ms,action,content,event_id) VALUES (?,?,?,?,?)', 'a', entry.atMs, action, content, entry.id)
    const requests: AiGatewayRequest[] = []
    const gateway: AiGateway = { available: () => true, contentScope: () => scope, complete: async (purpose, req) => {
      if (purpose === 'deep') requests.push(req)
      return { ok: true, provider: '假服务', providerId: 'fake', model: 'fake', ms: 1,
        json: purpose === 'fast' ? { keywords: keywords ? [keyword] : [] } : { answer: '结论', sources: [{ id: 'a', reason: '依据' }], notFound: false } }
    } }
    await askRun({ text: keyword, side: 'work' }, h.svc, gateway, 3000)
    assert.equal(requests.length, 1, '必须真实进入deep假网关请求')
    const raw = requests[0]!.messages[0]!.content, row = JSON.parse(raw).items[0]
    const expectedContent = keywords ? itemHits(h.svc.get('a'), [entry], keyword, null).find(hit => hit.field === 'timeline')?.snippet : content
    return { raw, row, expectedContent }
  } finally { h.db.close() }
}
for (let mask = 0; mask < 8; mask++) for (const keywords of [true, false]) {
  test(`R2C01-ADV-permissions-${mask}-${keywords} 三开关每组合按新白名单检查30种原文`, async () => {
    for (const [id, action, content] of variants) {
      const { raw, row } = await payload(action, content, scopeFor(mask), keywords)
      assert.equal(raw.includes(marker), mask === 0, `${id}: mask=${mask}, keywords=${keywords}`)
      if (mask) assert(!Object.hasOwn(row, 'timeline'), id)
      else assert.equal(row.timeline.length, 1, id)
    }
  })
}
for (const keywords of [true, false]) {
  test(`R2C08-${keywords} 全开仍发送含普通转义换行的延期自由说明`, async () => {
    const content = JSON.stringify({ fromDue: '2026-10-01', toDue: null, reason: '其他', note: `普通说明\n${marker}`, trigger: 'due' })
    const { raw, row } = await payload('delay', content, ON, keywords)
    assert(raw.includes(marker)); assert.equal(row.timeline.length, 1)
  })
  test(`R2C02-${keywords} 时间线总开关关闭时ADV全部拒绝`, async () => {
    for (const [id, action, content] of variants) assert(!(await payload(action, content, { ...ON, timeline: false }, keywords)).raw.includes(marker), id)
  })
  test(`R2C03-ADV-photo-${keywords} F01至F12全部不外发，包含status中的照片路径`, async () => {
    const photos: readonly (readonly [string, TimelineAction, string])[] = [
      ['F01', 'note', `前文，附照片：${marker}.jpg`], ['F02', 'note', `  照片\n改为 ${marker}.jpg`],
      ['F03', 'note', `分类改为 协调；photos改为 ${marker}.jpg`], ['F04', 'note', `更新了照片 ${marker}.jpg`],
      ['F05', 'append_photo', `D:/${marker}.jpg`], ['F06', 'note', `photos: D:/${marker}.jpg`],
      ['F07', 'note', `photo：D:/${marker}.jpg`], ['F08', 'note', `photos 改为 D:/${marker}.jpg`],
      ['F09', 'status', `照片：D:/${marker}.jpg`], ['F10', 'due', `新增照片 ${marker}.jpg`],
      ['F11', 'remind', `照片 ${marker}.jpg`], ['F12', 'create', `照片 ${marker}.jpg`],
    ]
    for (const [id, action, content] of photos) {
      const { raw, row } = await payload(action, content, ON, keywords)
      assert(!raw.includes(marker), id); assert(!Object.hasOwn(row, 'timeline'), id)
    }
  })
  test(`R2C04-${keywords} 照片词扩展名及文件路径在所有动作下都拒绝`, async () => {
    const contents = [`图片 ${marker}`, `PhOtO ${marker}`, ...['jpg', 'JPEG', 'png', 'heic', 'webp', 'gif'].map(ext => `${marker}.${ext}`),
      `格式 png ${marker}`, `C:${marker}`, String.raw`文件 \\server\\${marker}`, `folder\\${marker}.txt`, `/folder/${marker}.txt`,
      `/folder with spaces/${marker} report.PDF`, `relative/${marker}.json`]
    for (const action of ['create', 'status', 'note', 'due', 'remind', 'delay'] as const) for (const content of contents) {
      const { raw, row } = await payload(action, content, ON, keywords)
      assert(!raw.includes(marker), `${action}: ${content}`); assert(!Object.hasOwn(row, 'timeline'), `${action}: ${content}`)
    }
  })
  test(`R2C05-${keywords} 任一关闭时结构文案前后夹秘密或槽位变未知都拒绝`, async () => {
    const unsafe: readonly (readonly [TimelineAction, string])[] = [
      ['status', `闭环、${marker}`], ['create', `${marker}创建`], ['note', `删除\n${marker}`],
      ['note', `分类改为 ${marker}`], ['note', `严重度改为 ${marker}`], ['note', `优先级改为 ${marker}`],
      ['due', `完成一次，下次 ${marker}`], ['remind', `提醒改为 ${marker}`], ['note', `重复改为每 ${marker} 天`],
      ['note', `截止改为 2026-10-05、备注改为 ${marker}`],
      ['delay', JSON.stringify({ fromDue: '2026-10-01', toDue: '2026-10-05', reason: '天气', note: marker, trigger: 'due' })],
      ['delay', JSON.stringify({ fromDue: '2026-10-01', toDue: null, reason: marker, note: '', trigger: 'due' })],
    ]
    for (let mask = 1; mask < 8; mask++) for (const [action, content] of unsafe) {
      assert(!(await payload(action, content, scopeFor(mask), keywords)).raw.includes(marker), `${mask}: ${action}: ${content}`)
    }
  })
}

const env = { nowMs: 5000, today: '2026-10-04' }
const base: Item = { id: 'a', type: 'WORK_TASK', status: 'OPEN', text: '公开事项', domain: 'work', businessDate: '2026-10-01',
  dueAt: '2026-10-01', remindAt: '2026-10-01T01:00:00.000Z', myDayDate: '2026-10-01', priority: 'high',
  createdBy: 'pc', createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1, photos: [], tags: ['旧标签'], timeline: [] }
const writers: { name: string; write: () => Pick<ItemChange, 'timeline'> }[] = [
  { name: 'create', write: () => newItem({ id: 'a', type: 'WORK_TASK', text: '公开事项' }, env).change },
  { name: 'close', write: () => toggleDone(base, env) },
  { name: 'reopen', write: () => toggleDone({ ...base, status: 'DONE' }, env) },
  { name: 'status-open', write: () => setStatus({ ...base, status: 'FOLLOW_UP' }, 'OPEN', env) },
  { name: 'status-follow', write: () => setStatus(base, 'FOLLOW_UP', env) },
  { name: 'repeat-due', write: () => toggleDone({ ...base, repeat: { kind: 'weekly' } }, env) },
  { name: 'myday-add', write: () => toggleMyDay(base, env) },
  { name: 'myday-remove', write: () => toggleMyDay({ ...base, myDayDate: env.today }, env) },
  { name: 'plan-set', write: () => setPlanDate(base, '2026-10-05', env) },
  { name: 'plan-clear', write: () => setPlanDate(base, null, env) },
  { name: 'domain-daily', write: () => setDomain(base, 'daily', env) },
  { name: 'domain-work', write: () => setDomain({ ...base, domain: 'daily' }, 'work', env) },
  { name: 'delete', write: () => deleteItem(base, env) },
  { name: 'combined', write: () => patchItem(base, { dueAt: '2026-10-05', priority: 'normal', tags: ['新标签'] }, env) },
]
for (const status of ['OPEN', 'FOLLOW_UP']) writers.push({ name: `archive-${status}`,
  write: () => ({ timeline: { id: 'a', atMs: 5000, action: 'status', content: archiveTraceText(status) } }) })
for (const category of ['安全', '质量', '进度', '协调'] as const) writers.push({ name: `category-${category}`,
  write: () => patchItem({ ...base, type: 'SITE_ISSUE', category: category === '安全' ? '质量' : '安全' }, { category }, env) })
for (const severity of ['high', 'mid', 'low'] as const) writers.push({ name: `severity-${severity}`,
  write: () => patchItem({ ...base, type: 'SITE_ISSUE', severity: severity === 'high' ? 'mid' : 'high' }, { severity }, env) })
for (const priority of ['high', 'normal'] as const) writers.push({ name: `priority-${priority}`,
  write: () => patchItem({ ...base, priority: priority === 'high' ? 'normal' : 'high' }, { priority }, env) })
for (const kind of ['daily', 'weekly', 'monthly', 'yearly'] as const) writers.push({ name: `repeat-${kind}`, write: () => patchItem(base, { repeat: { kind } }, env) })
for (const everyDays of [1, 3650]) writers.push({ name: `repeat-custom-${everyDays}`, write: () => patchItem(base, { repeat: { kind: 'custom', everyDays } }, env) })
const patches: readonly (readonly [string, ItemPatch])[] = [
  ['due-set', { dueAt: '2026-10-05' }], ['due-clear', { dueAt: null }],
  ['remind-set', { remindAt: '2026-10-05 10:30:00' }], ['remind-clear', { remindAt: null }],
  ['repeat-clear', { repeat: null }], ['business-date', { businessDate: '2026-10-05' }],
  ['tags-set', { tags: ['新标签'] }], ['tags-clear', { tags: undefined }],
  ['severity-clear', { severity: undefined }], ['priority-clear', { priority: undefined }], ['business-clear', { businessDate: undefined }],
]
for (const [name, patch] of patches) writers.push({ name, write: () => patchItem({ ...base, severity: 'mid', repeat: { kind: 'daily' } }, patch, env) })
// 与界面现行快捷原因联动，新增原因时必须同步决定是否允许作为结构槽位。
const uiSource = ts.createSourceFile('item.ts', readFileSync(new URL('../../app/src/lib/item.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
const declarations = uiSource.statements.flatMap(statement => ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [])
const reasonNode = declarations.find(node => ts.isIdentifier(node.name) && node.name.text === 'DELAY_REASONS')?.initializer
assert(reasonNode && ts.isAsExpression(reasonNode) && ts.isArrayLiteralExpression(reasonNode.expression))
const reasons = reasonNode.expression.elements.map(node => { assert(ts.isStringLiteral(node)); return node.text }).filter(reason => reason !== '其他')
for (const reason of reasons) for (const toDue of ['2026-10-05', null]) writers.push({ name: `delay-${reason}-${toDue}`,
  write: () => delay(base, { trigger: 'due', toDue, reason, note: '' }, env) })
for (const writer of writers) {
  test(`R2C06-writer-${writer.name} 真实领域文案在七种关闭组合的两路径照常发`, async () => {
    const entry = writer.write().timeline
    for (let mask = 1; mask < 8; mask++) for (const keywords of [true, false]) {
      const keyword = entry.action === 'delay' ? JSON.parse(entry.content).reason : entry.content.slice(0, 2)
      const { row, expectedContent } = await payload(entry.action, entry.content, scopeFor(mask), keywords, keyword)
      assert(expectedContent, writer.name)
      assert.deepEqual(row.timeline.map((it: { content: string }) => it.content), [expectedContent], `${writer.name}: ${mask}: ${keywords}`)
    }
  })
}
test('R2C07 首尾空白、错误枚举日期数字和伪造延期JSON不能匹配模板', () => {
  const scope = scopeFor(1), allow = (action: TimelineAction, content: string) => allowedAskTimeline({ id: 'a', atMs: 1, action, content }, scope)
  for (const content of [' 创建', '创建 ', '创建\n', '创建\r\n', '创建\u2028']) assert.equal(allow('create', content), false, JSON.stringify(content))
  for (const content of ['严重度改为 严重', '优先级改为 重要', '重复改为 每周', '重复改为每 0 天', '重复改为每 3651 天',
    '截止改为 2026-02-30', '安排日改为 2026-13-01', '提醒改为 2026-10-05T25:00:00.000Z', '归属改为all', '改标题', '清除备注 私密正文']) {
    assert.equal(allow('note', content), false, content)
  }
  const pure = delay(base, { trigger: 'due', toDue: null, reason: '天气', note: '' }, env).timeline.content
  for (const content of [pure.replace('"note":""', '"note":"秘密"'), pure.replace('"天气"', '"未知原因"'), `${pure}\n`,
    pure.replace('"trigger":"due"', '"trigger":"plan"'), pure.replace('}', ',"extra":"秘密"}')]) assert.equal(allow('delay', content), false, content)
})
