/* 离线、可重复的同步搜索基准：node --experimental-strip-types build/notes-search-bench.ts <输出目录>
 * 临时 schema 6 库建在输出目录下，finally 清理；不读取任何用户库，不创建额外索引。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { cpus, platform, release, totalmem } from 'node:os'
import { performance } from 'node:perf_hooks'
import { openDb, sqliteVersion } from '../core/src/db.ts'
import type { Db } from '../core/src/db.ts'
import { searchNotes } from '../core/src/notes/note-search.ts'
import type { NoteSearchQuery } from '../core/src/notes/note-search.ts'
import { BUILTIN_NOTE_TEMPLATES } from '../core/src/notes/builtin/index.ts'
import { parseNoteTemplate } from '../core/src/notes/template-parse.ts'
import { noteTemplateDefinitionHash } from '../core/src/notes/template-normalize.ts'
import type { NoteProps } from '../core/src/notes/template-types.ts'

const outputArg = process.argv[2]
if (!outputArg) throw new Error('用法：npm run notes:bench -- <输出目录>（临时库也仅写入该目录）')
const output = resolve(outputArg)
mkdirSync(output, { recursive: true })
const rounds = 30
const warmups = 3
const thresholdMs = 150
const queries: { name: string; query: NoteSearchQuery }[] = [
  { name: '1 字中文', query: { text: '质' } },
  { name: '2 字中文', query: { text: '质量' } },
  { name: '英文词', query: { text: 'HANDOVER' } },
  { name: '选项名称', query: { text: '例会' } },
  { name: '无结果', query: { text: '不存在的检索词_qz987' } },
  { name: '模板收窄', query: { text: '质量', templateId: 'meeting' } },
  { name: '工程收窄', query: { text: '质', projectId: 'project-03' } },
  { name: '模板与工程收窄', query: { text: '例会', templateId: 'meeting', projectId: 'project-03' } },
]
const templates = BUILTIN_NOTE_TEMPLATES.map(source => {
  const entry = parseNoteTemplate(source.text, source.file)
  if (!entry.definition) throw new Error(`内置模板无效：${source.id}`)
  return { definition: entry.definition, hash: noteTemplateDefinitionHash(entry.definition) }
})
const deps = { definitionFor: (id: string) => templates.find(t => t.definition.id === id)?.definition ?? null }

function seed(db: Db, count: number): void {
  db.exec(readFileSync(new URL('../core/schema/001-init.sql', import.meta.url), 'utf8'))
  const version = db.get<{ v: string }>("SELECT v FROM meta WHERE k='schema_version'")?.v
  if (version !== '6') throw new Error(`需要 schema 6，实际 ${version}`)
  const bodies = Array.from({ length: 35 }, (_, i) => {
    const paragraph = `## 现场记录 Engineering diary\n\n${i % 5 === 0 ? '质量复核' : '施工安排'}：中英混排记录与工程跟踪。`
      + `${i % 7 === 0 ? ' handover' : ' planning'} checklist and progress.\n\n- [ ] 核对材料与下一步安排 ^t-abcd1234\n\n`
    const prefix = paragraph.repeat(5)
    return prefix + ' reference data'.repeat(250).slice(0, 3072 - Buffer.byteLength(prefix))
  })
  if (bodies.some(b => Buffer.byteLength(b) !== 3072)) throw new Error('合成正文须恰为 3 KiB UTF-8')
  db.tx(() => {
    for (const t of templates) db.run('INSERT INTO note_template_snapshots VALUES (?,?,1,?,?,0)',
      t.hash, t.definition.id, t.definition.name, JSON.stringify(t.definition))
    for (let i = 0; i < 10; i++) {
      const id = `project-${String(i).padStart(2, '0')}`
      db.run('INSERT INTO projects (id,name,name_key,created_at_ms,updated_at_ms) VALUES (?,?,?,0,0)', id, id, id)
    }
    for (let i = 0; i < count; i++) {
      const t = templates[i % templates.length]!
      const props: NoteProps = t.definition.id === 'meeting'
        ? { meeting_time: '2026-10-22T09:30', place: `北楼 ${i % 8 + 1} 层`, attendees: ['小王', 'Alice'], kind: i % 4 === 0 ? 'weekly' : 'special' }
        : t.definition.id === 'journal'
          ? { mood: i % 2 === 0 ? 'calm' : 'happy', tags: ['感悟', 'Learning'] }
          : { book: '软件设计 Design', author: '作者 Chen', chapter: `第 ${i % 20 + 1} 章`, progress: i % 100, source_url: `https://example.com/books/${i % 50}` }
      db.run(`INSERT INTO notes (id,template_id,def_hash,title,body,props,domain,project_id,business_date,created_at_ms,updated_at_ms,created_by,trashed_at_ms,purge_after_ms)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'ui',?,?)`,
      `note-${String(i).padStart(6, '0')}`, t.definition.id, t.hash,
      `${i % 20 === 0 ? '质量检查' : '现场笔记'} ${i} ${i % 21 === 0 ? 'handover' : 'Record'}`,
      bodies[i % bodies.length]!, JSON.stringify(props), t.definition.id === 'meeting' ? 'work' : 'daily',
      i % 11 === 0 ? null : `project-${String(Math.floor(i / 7) % 10).padStart(2, '0')}`, `2026-10-${String(i % 28 + 1).padStart(2, '0')}`,
      1_790_000_000_000 + i, 1_790_000_000_000 + Math.floor(i / 3), i % 97 === 0 ? 1 : null, i % 97 === 0 ? 2 : null)
    }
  })
}

interface Stats { p50: number; p95: number; max: number }
const round = (n: number): number => Number(n.toFixed(3))
function stats(values: number[]): Stats {
  const sorted = values.toSorted((a, b) => a - b)
  const at = (p: number) => round(sorted[Math.ceil(sorted.length * p) - 1]!)
  return { p50: at(0.5), p95: at(0.95), max: round(sorted.at(-1)!) }
}
function cpuTotals() {
  return cpus().reduce((a, c) => ({ idle: a.idle + c.times.idle,
    total: a.total + Object.values(c.times).reduce((n, time) => n + time, 0) }), { idle: 0, total: 0 })
}
const cell = (s: string, exceeded: boolean): string => exceeded ? `<span style="color:red">${s}（超过调查门槛）</span>` : s
const tables: string[] = []
const datasets = []
for (const count of [5000, 20000]) {
  const dir = mkdtempSync(join(output, '.notes-search-bench-'))
  if (dirname(resolve(dir)) !== output || !basename(dir).startsWith('.notes-search-bench-')) {
    throw new Error(`临时库目录超出指定输出目录，拒绝继续或递归清理：${dir}`)
  }
  let db: Db | undefined
  try {
    db = openDb(join(dir, 'schema6.db'))
    seed(db, count)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    console.log(`\n${count.toLocaleString('en-US')} 篇，正文 ${(count * 3072 / 1_000_000).toFixed(2)} MB；每查询预热 ${warmups} 次、采样 ${rounds} 次`)
    const startedAt = new Date().toISOString(), cpuStart = cpuTotals(), selfStart = process.cpuUsage(), wallStart = performance.now()
    const results = []
    for (const item of queries) {
      for (let i = 0; i < warmups; i++) searchNotes(db, item.query, deps)
      const samples = []
      let returned = 0
      for (let i = 0; i < rounds; i++) {
        const start = performance.now()
        const result = searchNotes(db, item.query, deps)
        const elapsed = performance.now() - start
        // searchNotes 全程同步；这段墙钟时间就是同线程事件循环无法运行的时长。
        samples.push({ call: i + 1, elapsedMs: elapsed, synchronousBlockMs: elapsed })
        returned = result.ids.length
      }
      const elapsedMs = stats(samples.map(s => s.elapsedMs)), synchronousBlockMs = stats(samples.map(s => s.synchronousBlockMs))
      const exceeded = samples.map(s => s.elapsedMs).toSorted((a, b) => a - b)[Math.ceil(rounds * 0.95) - 1]! > thresholdMs
      const result = { ...item, returned, elapsedMs, synchronousBlockMs, exceeded, samples }
      results.push(result)
      const line = `${item.name}: p50 ${elapsedMs.p50} / p95 ${elapsedMs.p95} / 最大 ${elapsedMs.max} / 阻塞最大 ${synchronousBlockMs.max} ms`
      console.log(exceeded ? `\u001b[31m${line} —— 超过调查门槛\u001b[0m` : line)
    }
    const cpuEnd = cpuTotals(), self = process.cpuUsage(selfStart), wallMs = performance.now() - wallStart
    const machineBusyCpuMs = cpuEnd.total - cpuStart.total - (cpuEnd.idle - cpuStart.idle)
    const selfCpuMs = (self.user + self.system) / 1000
    const load = { machineBusyPercent: round(100 * machineBusyCpuMs / (cpuEnd.total - cpuStart.total)),
      approximateOtherCpuCores: round(Math.max(0, machineBusyCpuMs - selfCpuMs) / wallMs), selfCpuMs: round(selfCpuMs), wallMs: round(wallMs) }
    datasets.push({ count, schemaVersion: 6, averageBodyBytes: 3072, totalBodyBytes: count * 3072,
      databaseBytes: statSync(db.path).size, sqlite: sqliteVersion(db), startedAt, load, results })
    tables.push(`## ${count.toLocaleString('en-US')} 篇\n\n正文平均 3 KiB，总 ${(count * 3072 / 1_000_000).toFixed(2)} MB；机器忙碌 ${load.machineBusyPercent}%，估计其他 CPU 负载 ${load.approximateOtherCpuCores} 核。\n\n`
      + '| 查询 | p50 ms | p95 ms | 最大 ms | 单次同步阻塞最大 ms |\n|---|---:|---:|---:|---:|\n'
      + results.map(r => `| ${r.name} | ${r.elapsedMs.p50} | ${cell(String(r.elapsedMs.p95), r.exceeded)} | ${r.elapsedMs.max} | ${r.synchronousBlockMs.max} |`).join('\n'))
  } finally {
    try { db?.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}
const report = { generatedAt: new Date().toISOString(), node: process.version,
  machine: { platform: platform(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem() },
  loadNote: process.env.NOTES_BENCH_LOAD_NOTE ?? '未隔离同机其他作业；CPU 负载为测量区间估计，不能据此断言无其他重负载。',
  rounds, warmups, thresholdMs, percentileMethod: 'nearest-rank',
  measurement: 'searchNotes 同步调用端到端（含定义回调、快照、SQL、当前页摘要）；不含 RPC、summaries 或 UI；阻塞为每次同步调用的墙钟时长。', datasets }
writeFileSync(join(output, 'notes-search-bench.json'), JSON.stringify(report, null, 2) + '\n')
writeFileSync(join(output, 'notes-search-bench.md'), '# 笔记搜索基准\n\n'
  + `${report.generatedAt}；Node ${report.node}；${report.machine.cpu}；${report.machine.logicalCpus} 逻辑核。\n\n`
  + `${report.loadNote}\n\n${report.measurement}\n\n每查询预热 ${warmups} 次，测量 ${rounds} 次；p50 / p95 使用 nearest-rank。p95 > ${thresholdMs} ms 标红并注明「超过调查门槛」，不自动变更方案。\n\n`
  + tables.join('\n\n') + '\n')
console.log(`\nJSON + Markdown：${output}；临时库已删除。`)
