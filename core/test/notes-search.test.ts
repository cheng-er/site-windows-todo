import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openDb } from '../src/db.ts'
import type { Db, SqlParam } from '../src/db.ts'
import { searchNotes } from '../src/notes/note-search.ts'
import type { NoteSearchQuery } from '../src/notes/note-search.ts'
import type { NoteTemplateDefinition, NoteTemplateField } from '../src/notes/template-types.ts'
import { noteTemplateDefinitionHash } from '../src/notes/template-normalize.ts'

const field = (key: string, type: NoteTemplateField['type']): NoteTemplateField => ({
  key, label: key, type, default: null,
  options: type === 'select' || type === 'multiselect' ? [{ key: 'weekly_key', label: '例会 Review' }, { key: 'other_key', label: '其他' }] : [],
})
const definition: NoteTemplateDefinition = {
  format: 1, id: 'meeting', name: '会议', icon: null,
  system: { domain: { show: true, default: 'work' }, project: { show: true }, related: { show: true } },
  fields: [field('place', 'text'), field('attendees', 'people'), field('tags', 'tags'), field('source', 'url'),
    field('kind', 'select'), field('kinds', 'multiselect'), field('amount', 'number'), field('date', 'date'),
    field('meeting_time', 'datetime'), field('checked', 'checkbox')],
  list: [], title: null, actions: [],
}

function setup(t: { after(fn: () => void): void }) {
  const db = openDb(':memory:')
  t.after(() => db.close())
  db.exec(readFileSync(new URL('../schema/001-init.sql', import.meta.url), 'utf8'))
  const defs = new Map<string, NoteTemplateDefinition>([['meeting', structuredClone(definition)], ['other', { ...definition, id: 'other' }]])
  const hashes = new Map<string, string>()
  for (const def of defs.values()) {
    const hash = noteTemplateDefinitionHash(def)
    hashes.set(def.id, hash)
    db.run('INSERT INTO note_template_snapshots VALUES (?, ?, 1, ?, ?, 0)', hash, def.id, def.name, JSON.stringify(def))
  }
  for (const id of ['p1', 'p2']) db.run('INSERT INTO projects (id,name,name_key,created_at_ms,updated_at_ms) VALUES (?,?,?,0,0)', id, id, id)
  const add = (id: string, values: { title?: string; body?: string; props?: Record<string, unknown>; template?: string; project?: string | null; domain?: string; date?: string; updated?: number; trashed?: boolean; hash?: string } = {}) => {
    db.run(`INSERT INTO notes (id,template_id,def_hash,title,body,props,domain,project_id,business_date,created_at_ms,updated_at_ms,created_by,trashed_at_ms,purge_after_ms)
      VALUES (?,?,?,?,?,?,?,?,?,0,?,'ui',?,?)`, id, values.template ?? 'meeting', values.hash ?? hashes.get(values.template ?? 'meeting')!,
    values.title ?? '', values.body ?? '', JSON.stringify(values.props ?? {}), values.domain ?? 'work', values.project ?? null,
    values.date ?? '2026-10-22', values.updated ?? 100, values.trashed ? 1 : null, values.trashed ? 2 : null)
  }
  const deps = { definitionFor: (id: string) => defs.get(id) ?? null }
  const search = (text: string, query: Omit<NoteSearchQuery, 'text'> = {}) => searchNotes(db, { text, ...query }, deps)
  return { db, defs, hashes, add, deps, search }
}

test('空查询 trim 后不读数据库或定义，返回 empty', () => {
  assert.deepEqual(searchNotes({} as never, { text: ' \n\t ' }, { definitionFor: () => { throw new Error('不应读取') } }),
    { ids: [], hits: {}, nextCursor: null, empty: true })
})

test('查询长度按 Unicode 字符计数，100 字允许、101 字报 BAD_FIELD', t => {
  const h = setup(t)
  h.add('emoji', { body: '😀'.repeat(100) })
  assert.deepEqual(h.search('  ' + '😀'.repeat(100) + '  ').ids, ['emoji'])
  assert.throws(() => h.search('字'.repeat(101)), { code: 'BAD_FIELD' })
})

for (const text of ['%', '_', '\\', '%_\\']) test(`LIKE 特殊字符 ${text} 按文字匹配标题、正文和字段`, t => {
  const h = setup(t)
  h.add('title', { title: `含${text}符号` }); h.add('body', { body: `含${text}符号` }); h.add('props', { props: { place: `含${text}符号` } })
  h.add('miss', { title: '任意文字', props: { place: '任意文字' } })
  assert.deepEqual(h.search(text).ids, ['title', 'body', 'props'])
})

test('ASCII 大小写不敏感，非 ASCII 不折叠，首尾空白去除', t => {
  const h = setup(t)
  h.add('a', { title: 'SQLite' }); h.add('b', { body: 'sQLITE' }); h.add('c', { props: { place: 'SQLITE' } }); h.add('d', { title: 'Ä' })
  assert.deepEqual(h.search(' sqlite ').ids, ['a', 'b', 'c'])
  assert.deepEqual(h.search('ä').ids, [])
})

test('1 字与 2 字中文都能精确子串搜索', t => {
  const h = setup(t); h.add('a', { body: '检查工程质量' }); h.add('b', { title: '质朴' })
  assert.deepEqual(h.search('质').ids, ['b', 'a']); assert.deepEqual(h.search('质量').ids, ['a'])
})

test('标题命中优先，再按更新时间降序和 id 升序；同笔记只返回一次', t => {
  const h = setup(t)
  h.add('a', { title: '质量', body: '质量', props: { place: '质量' }, updated: 1 })
  h.add('b', { body: '质量', updated: 200 }); h.add('c', { body: '质量', updated: 200 }); h.add('d', { body: '质量', updated: 100 })
  const result = h.search('质量')
  assert.deepEqual(result.ids, ['a', 'b', 'c', 'd']); assert.equal(result.hits.a?.field, 'title')
})

test('游标跨排序边界稳定，删除前页或插入更靠前记录不造成偏移，结果可重复', t => {
  const h = setup(t)
  for (const id of ['a', 'b', 'c', 'd', 'e']) h.add(id, { title: id < 'c' ? '目标' : '', body: '目标', updated: 10 })
  const first = h.search('目标', { limit: 2 }); assert.deepEqual(first.ids, ['a', 'b']); assert.ok(first.nextCursor)
  const second = h.search('目标', { limit: 2, cursor: first.nextCursor })
  assert.deepEqual(second.ids, ['c', 'd']); assert.deepEqual(h.search('目标', { limit: 2, cursor: first.nextCursor }), second)
  h.db.run('DELETE FROM notes WHERE id=?', 'a'); h.add('new', { title: '目标', updated: 1000 })
  assert.deepEqual(h.search('目标', { limit: 2, cursor: first.nextCursor }), second)
  assert.deepEqual(h.search('目标', { limit: 2, cursor: second.nextCursor }).ids, ['e'])
  assert.equal(h.search('目标', { limit: 2, cursor: second.nextCursor }).nextCursor, null)
})

test('无效、篡改格式或跨查询/筛选的游标报 BAD_FIELD', t => {
  const h = setup(t); h.add('a', { body: '目标' }); h.add('b', { body: '目标' })
  const cursor = h.search('目标', { limit: 1 }).nextCursor!
  for (const bad of ['no!', Buffer.from('{}').toString('base64url'), cursor + '!']) assert.throws(() => h.search('目标', { cursor: bad }), { code: 'BAD_FIELD' })
  assert.throws(() => h.search('不同', { cursor }), { code: 'BAD_FIELD' })
  assert.throws(() => h.search('目标', { cursor, domain: 'daily' }), { code: 'BAD_FIELD' })
})

test('默认 50 条，limit 最大 100；非法 limit 拒绝且无结果不标 empty', t => {
  const h = setup(t)
  for (let i = 0; i < 105; i++) h.add(String(i).padStart(3, '0'), { body: '目标' })
  assert.equal(h.search('目标').ids.length, 50); assert.equal(h.search('目标', { limit: 999 }).ids.length, 100)
  for (const limit of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => h.search('目标', { limit }), { code: 'BAD_FIELD' })
  assert.deepEqual(h.search('不存在'), { ids: [], hits: {}, nextCursor: null })
})

test('回收站不参与；模板、工程含未分配、归属、业务日期含边界可独立及组合收窄', t => {
  const h = setup(t)
  h.add('a', { body: '目标', project: 'p1', date: '2026-10-20' })
  h.add('b', { body: '目标', project: 'p2', domain: 'daily', date: '2026-10-21' })
  h.add('c', { body: '目标', template: 'other', date: '2026-10-22' })
  h.add('trash', { title: '目标', trashed: true })
  assert.deepEqual(h.search('目标').ids, ['a', 'b', 'c'])
  for (const [query, ids] of [
    [{ templateId: 'meeting' }, ['a', 'b']], [{ projectId: 'p1' }, ['a']], [{ projectId: 'none' }, ['c']],
    [{ domain: 'daily' }, ['b']], [{ from: '2026-10-21', to: '2026-10-22' }, ['b', 'c']],
    [{ templateId: 'meeting', projectId: 'p1', domain: 'work', from: '2026-10-20', to: '2026-10-20' }, ['a']],
  ] as const) assert.deepEqual(h.search('目标', query).ids, ids)
  assert.deepEqual(h.search('目标', { templateId: "' OR 1=1 --" }).ids, [])
})

test('非法归属、日期与倒置日期范围报 BAD_FIELD', t => {
  const h = setup(t)
  for (const q of [{ from: '2026-02-30' }, { to: '2026-1-01' }, { from: '2026-10-22', to: '2026-10-21' }, { domain: 'other' }]) {
    assert.throws(() => h.search('目标', q as never), { code: 'BAD_FIELD' })
  }
})

for (const [key, value, query] of [
  ['place', '北楼实验室', '实验'], ['attendees', ['小王', '小李'], '小李'], ['tags', ['技术', '质量'], '质量'],
  ['source', 'https://example.com/Needle?q=1', 'needle'],
] as const) test(`字段 ${key} 按实际文本值命中并标注字段`, t => {
  const h = setup(t); h.add('a', { props: { [key]: value } })
  const result = h.search(query); assert.deepEqual(result.ids, ['a']); assert.equal(result.hits.a?.field, `props.${key}`)
  assert.ok(result.hits.a?.snippet.toLowerCase().includes(query.toLowerCase()))
})

test('数字、日期、时间、勾选、null、未知键和类型不符值不参与；不匹配 JSON 键名或结构', t => {
  const h = setup(t)
  h.add('a', { props: { amount: 91827, date: '2026-10-22', meeting_time: '2026-10-22T09:45', checked: true,
    place: null, attendees: { nested: '嵌套' }, tags: [123], source: 123, unknown: '未知值' } })
  for (const query of ['91827', '2026', '09:45', 'true', 'null', 'meeting_time', '":"', '[', '嵌套', '123', '未知值']) assert.deepEqual(h.search(query).ids, [], query)
})

test('单选、多选按名称子串和 ASCII 大小写命中，存储 key 不命中且选项严格属于对应字段', t => {
  const h = setup(t)
  h.add('single', { props: { kind: 'weekly_key' } }); h.add('multi', { props: { kinds: ['other_key', 'weekly_key'] } })
  h.add('wrong', { props: { kind: 'missing_key' } })
  for (const query of ['例', '例会', 'review']) {
    const result = h.search(query); assert.deepEqual(result.ids, ['multi', 'single'])
    assert.equal(result.hits.single?.snippet, '例会 Review'); assert.equal(result.hits.multi?.field, 'props.kinds')
  }
  for (const query of ['weekly_key', 'missing_key', 'key']) assert.deepEqual(h.search(query).ids, [])
})

test('选项名称中的 LIKE 特殊字符仍按文字匹配', t => {
  const h = setup(t); h.defs.get('meeting')!.fields.find(f => f.key === 'kind')!.options[0]!.label = '100%_\\例会'
  h.add('a', { props: { kind: 'weekly_key' } })
  assert.deepEqual(h.search('%_\\').ids, ['a']); assert.deepEqual(h.search('weekly_key').ids, [])
})

test('definitionFor 返回 null 时用各笔记快照识别文本类值，不搜索选项 key、数字、日期和勾选', t => {
  const h = setup(t)
  h.add('a', { title: '标题', body: '正文', props: { place: '文本', attendees: ['人员'], tags: ['标签'], source: 'https://example.com',
    amount: 91827, date: '2026-10-22', meeting_time: '2026-10-22T09:45', checked: true, kind: 'weekly_key' } })
  const deps = { definitionFor: () => null }
  for (const text of ['标题', '正文', '文本', '人员', '标签', 'example']) assert.deepEqual(searchNotes(h.db, { text }, deps).ids, ['a'])
  for (const text of ['91827', '2026', 'true', 'weekly_key', '例会']) assert.deepEqual(searchNotes(h.db, { text }, deps).ids, [])
})

test('同模板不同历史快照按笔记区分字段类型，当前定义覆盖旧类型，孤儿文本保留可搜', t => {
  const h = setup(t), oldDef = structuredClone(definition)
  oldDef.fields.push(field('old', 'text')); oldDef.fields.find(f => f.key === 'place')!.type = 'date'
  const hash = noteTemplateDefinitionHash(oldDef)
  h.db.run('INSERT INTO note_template_snapshots VALUES (?, ?, 1, ?, ?, 0)', hash, oldDef.id, oldDef.name, JSON.stringify(oldDef))
  h.add('old', { hash, props: { old: '孤儿文本', place: '2026-10-22' } }); h.add('new', { props: { place: '2026-10-22' } })
  assert.deepEqual(h.search('孤儿').ids, ['old'])
  assert.deepEqual(h.search('2026').ids, ['new', 'old'])
  assert.deepEqual(searchNotes(h.db, { text: '2026' }, { definitionFor: () => null }).ids, ['new'])
})

test('snippet 为去 Markdown 语法后的命中处前后各 40 个 Unicode 字符，标题保留原文', t => {
  const h = setup(t)
  h.add('body', { body: '# 题头\n\n' + '😀'.repeat(50) + '**质量**' + '后'.repeat(50) })
  h.add('title', { title: '**质量**' })
  const result = h.search('质量')
  assert.equal(result.hits.body?.snippet, '😀'.repeat(40) + '质量' + '后'.repeat(40))
  assert.equal(result.hits.title?.snippet, '**质量**')
})

test('正文与字段同时命中优先正文，只有语法被命中时返回纯文本开头摘要', t => {
  const h = setup(t); h.add('a', { body: '**质量** [链接](https://hidden.example)', props: { place: '质量' } })
  assert.equal(h.search('质量').hits.a?.field, 'body')
  assert.equal(h.search('hidden.example').hits.a?.snippet, '质量 链接')
})

test('摘要只解析当前页，命中记录使用普通对象危险键也不会丢失', t => {
  const h = setup(t)
  h.add('__proto__', { body: '目标' }); h.add('constructor', { body: '目标' }); h.add('z', { body: '目标' })
  const result = h.search('目标', { limit: 1 })
  assert.deepEqual(Object.keys(result.hits), ['__proto__']); assert.equal(result.hits['__proto__']?.field, 'body')
})

test('JSON 转义后的实际引号、反斜杠、数组文字可搜，不拿序列化结构做搜索', t => {
  const h = setup(t); h.add('a', { props: { place: '文字 [括号] 与 "引号"、反斜杠 \\、字面 ":"' } })
  for (const query of ['[', '"引号"', '\\', '":"']) assert.deepEqual(h.search(query).ids, ['a'])
  assert.deepEqual(h.search('place').ids, [])
})

test('选项名称严格对应模板、字段和已存的选项，不因其他选项名称命中', t => {
  const h = setup(t)
  h.defs.get('other')!.fields = structuredClone(definition.fields)
  h.defs.get('other')!.fields.find(f => f.key === 'kind')!.options[0]!.label = '另一种会议'
  h.defs.get('meeting')!.fields.find(f => f.key === 'kinds')!.options[0]!.label = '多选专用'
  h.add('a', { props: { kind: 'weekly_key' } }); h.add('b', { template: 'other', props: { kind: 'weekly_key' } })
  h.add('c', { props: { kinds: ['weekly_key'] } }); h.add('d', { props: { kind: 'other_key' } })
  assert.deepEqual(h.search('例会').ids, ['a'])
  assert.deepEqual(h.search('另一种').ids, ['b'])
  assert.deepEqual(h.search('多选专用').ids, ['c'])
})

test('每次查询每个模板仅解析一次定义，当前页之外不读取正文生成摘要', t => {
  const h = setup(t)
  for (const id of ['a', 'b', 'c']) h.add(id, { body: '目标' })
  let definitions = 0
  const pageReads: string[][] = []
  const db = { ...h.db, all<T>(sql: string, ...params: Parameters<typeof h.db.all>[1][]): T[] {
    const rows = h.db.all<T>(sql, ...params)
    if (sql.includes('SELECT id, title, body, props')) pageReads.push((rows as { id: string }[]).map(r => r.id))
    return rows
  } }
  const result = searchNotes(db, { text: '目标', limit: 1 }, { definitionFor: id => { definitions++; return h.deps.definitionFor(id) } })
  // 快照表直接读取（含未被引用的模板），每个模板仍只解析一次
  const templates = h.db.get<{ n: number }>('SELECT count(DISTINCT template_id) n FROM note_template_snapshots')!.n
  assert.equal(definitions, templates); assert.deepEqual(result.ids, ['a']); assert.deepEqual(pageReads, [['a']])
})

test('游标按「标题命中层」分层：标题命中但更新较早的记录排在正文命中但更新较晚的记录之前，逐条翻页与全量一致', t => {
  const h = setup(t)
  h.add('t1', { title: '目标', updated: 1 }); h.add('t2', { title: '目标', updated: 2 })
  h.add('b1', { body: '目标', updated: 900 }); h.add('b2', { body: '目标', updated: 800 })
  const all = h.search('目标', { limit: 100 }).ids
  assert.deepEqual(all, ['t2', 't1', 'b1', 'b2'])
  const paged: string[] = []
  let cursor: string | null = null
  do { const page = h.search('目标', { limit: 1, cursor }); paged.push(...page.ids); cursor = page.nextCursor } while (cursor)
  assert.deepEqual(paged, all)
})

test('查询含控制字符报 BAD_FIELD；props 重复键导致 SQL 与 JS 判定不一致时降级而不抛错', t => {
  const h = setup(t)
  h.add('a', { title: '甲', body: '乙' })
  for (const bad of ['\u0000', 'a\u0000b', '质\u0007']) assert.throws(() => h.search(bad), { code: 'BAD_FIELD' })
  h.db.run(`INSERT INTO notes (id,template_id,def_hash,title,body,props,domain,project_id,business_date,created_at_ms,updated_at_ms,created_by)
    SELECT 'dup', template_id, def_hash, '', '正文开头', '{"place":"质量","place":"其他"}', 'work', NULL, '2026-10-22', 0, 50, 'ui' FROM notes WHERE id = 'a'`)
  const result = h.search('质量')
  assert.deepEqual(result.ids, ['dup'])
  assert.equal(result.hits.dup?.field, 'body')
})

test('搜索扫描路径与旧查询逐页等价：转义、字段类型、历史定义、排序、筛选及 50 条边界', t => {
  const h = setup(t)
  const old = structuredClone(definition)
  old.fields.push(field('retired', 'text'))
  const oldHash = noteTemplateDefinitionHash(old)
  h.db.run('INSERT INTO note_template_snapshots VALUES (?,?,1,?,?,0)', oldHash, old.id, old.name, JSON.stringify(old))
  h.defs.get('meeting')!.fields.find(f => f.key === 'kind')!.options[0]!.label = '改名例会 Review'
  for (let i = 0; i < 161; i++) {
    h.add(`equiv-${String(i).padStart(3, '0')}`, {
      title: i % 3 === 0 ? '质量 Review %_\\ 😀 Ä' : '',
      body: i % 3 === 1 ? '前😀'.repeat(60) + '**质量 Review** %_\\ [链接](https://target.example)' + '后😀'.repeat(60) : '',
      props: {
        place: '质量 Review %_\\ "引号" \n换行 Ä', attendees: ['质量', 'ALICE', 42],
        tags: ['标签😀', 'Review'], source: 'https://EXAMPLE.com/%_\\',
        kind: 'weekly_key', kinds: ['other_key', 'weekly_key'], amount: 98765, date: '2026-01-09',
        meeting_time: '2026-01-09T12:34', checked: true, retired: '历史字段', unknown: '不可搜索',
      },
      hash: i % 7 === 0 ? oldHash : undefined, template: i % 7 !== 0 && i % 5 === 0 ? 'other' : 'meeting',
      updated: Math.floor(i / 4), project: i % 2 ? 'p1' : null, domain: i % 2 ? 'daily' : 'work',
      date: i % 2 ? '2026-10-21' : '2026-10-22', trashed: i % 31 === 0,
    })
  }
  h.add('wrong-types', { props: { place: ['质量'], attendees: '质量', kind: ['weekly_key'], kinds: 'weekly_key' } })
  h.add('duplicate-keys')
  h.db.run('UPDATE notes SET props=? WHERE id=?', '{"place":"质量","place":"其他"}', 'duplicate-keys')
  // 唯一生产改动是 notes 表的扫描提示；去掉提示即 13e38df5 的原 SQL。
  // 定义、匹配、摘要和游标继续共用，逐页比较完整结果（包括命中字段、片段和游标）。
  const legacy: Db = { ...h.db, all<T>(sql: string, ...params: SqlParam[]): T[] {
    return h.db.all<T>(sql.replace('FROM notes n NOT INDEXED WHERE', 'FROM notes n WHERE'), ...params)
  } }
  const scopes: Omit<NoteSearchQuery, 'text'>[] = [{}, { domain: 'daily' }, { templateId: 'meeting' },
    { projectId: 'p1' }, { projectId: 'none' }, { from: '2026-10-22' }, { to: '2026-10-21' },
    { templateId: 'meeting', projectId: 'p1', domain: 'daily', from: '2026-10-21', to: '2026-10-22' }]
  for (const missingDefinition of [false, true]) {
    const deps = { definitionFor: (id: string) => missingDefinition ? null : h.deps.definitionFor(id) }
    for (const text of ['质', '质量', 'rEVIEW', '%', '_', '\\', '%_\\', '"引号"', '换行', '😀', 'Ä', 'ä',
      'ALICE', 'EXAMPLE', '例会', '改名', 'weekly_key', '其他', '历史字段', '98765', '2026-01-09', 'true', '不可搜索', '无结果']) {
      for (const scope of scopes) {
        let cursor: string | null = null
        let pages = 0
        do {
          const q = { text, ...scope, cursor }
          const expected = searchNotes(legacy, q, deps)
          const actual = searchNotes(h.db, q, deps)
          assert.deepEqual(actual, expected, JSON.stringify({ text, scope, missingDefinition, pages }))
          cursor = actual.nextCursor
          assert.ok(++pages < 10, '游标必须前进并终止')
        } while (cursor)
      }
    }
  }
})

test('未按索引列收窄时顺序扫描，模板、工程和日期收窄仍使用既有索引', t => {
  const h = setup(t)
  h.add('a', { body: '质量', project: 'p1' })
  const plans: string[] = []
  const db: Db = { ...h.db, all<T>(sql: string, ...params: SqlParam[]): T[] {
    if (sql.includes('WITH field_defs')) {
      plans.push(h.db.all<{ detail: string }>('EXPLAIN QUERY PLAN ' + sql, ...params).find(r => /(?:SCAN|SEARCH) n\b/.test(r.detail))!.detail)
    }
    return h.db.all<T>(sql, ...params)
  } }
  for (const scope of [{}, { domain: 'work' as const }, { templateId: 'meeting' }, { projectId: 'p1' }, { from: '2026-10-20' }]) {
    searchNotes(db, { text: '质量', ...scope }, h.deps)
  }
  assert.deepEqual(plans.slice(0, 2), ['SCAN n', 'SCAN n'])
  for (const plan of plans.slice(2)) assert.match(plan, /^SEARCH n USING INDEX idx_notes_/)
})
