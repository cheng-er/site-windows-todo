// 手动再生：node core/test/fixtures/generate-p144-history.mjs
// 所有业务/审计历史均由冻结基点真实服务生成，测试消费静态快照，无 Git/外部目录运行依赖。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const baseCommit = execFileSync('git', ['rev-parse', '72291fa'], { cwd: root, encoding: 'utf8' }).trim()
const temp = mkdtempSync(join(tmpdir(), 'p144-r2-base-'))
try {
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', baseCommit, '--', 'core/src', 'core/schema', 'core/test/helpers.ts'], { cwd: root, encoding: 'utf8' }).trim().split('\n')
  for (const file of files) {
    const target = join(temp, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, execFileSync('git', ['show', `${baseCommit}:${file}`], { cwd: root, maxBuffer: 10 * 1024 * 1024 }))
  }
  const { makeHarness } = await import(pathToFileURL(join(temp, 'core/test/helpers.ts')).href)
  const { ingestUplink } = await import(pathToFileURL(join(temp, 'core/src/sync/ingest.ts')).href)
  const capabilities = { canonical_three_types: true, canonical_three_statuses: true, field_presence: true, tombstones: true }
  const snap = (id, ms, extra = {}) => ({ schema_version: '1.0', protocol_version: '1.1', capabilities, recent_closed: [],
    items: [{ id, canonical_type: 'SITE_ISSUE', canonical_status: 'OPEN', business_date: '2026-02-01', created_at_ms: 1000,
      text: '手机t1正文', updated_at_ms: ms, status_updated_at_ms: 1000, category: '安全', ...extra }] })
  const cases = {}
  for (const name of ['RV-R2', 'RV-R3', 'RV-R4', 'RV-D-mixed', 'RV-D-content-local', 'RV-D-middle', 'RV-ingest-after', 'RV-ingest-middle', 'RV-AI']) {
    const h = makeHarness(), id = 'phone-r2'
    const ingest = data => ingestUplink({ db: h.db, nowMs: () => h.clock.nowMs(), today: () => h.clock.today() }, data)
    try {
      h.clock.tick(); const t1 = h.clock.nowMs()
      ingest(snap(id, t1))
      let restore = t1, retry = snap(id, t1, { photos: [`2026-02-01/原图/${id}/r2.jpg`] })
      if (name === 'RV-R2') {
        h.clock.tick(); h.svc.patch(id, { severity: 'high' })
        h.clock.tick(); ingest(retry)
      } else if (name === 'RV-R3') {
        h.clock.tick(); retry = snap(id, h.clock.nowMs(), { text: '手机离线新正文' })
        h.clock.tick(); h.svc.patch(id, { tags: ['RV'] })
        h.clock.tick(); ingest(retry)
      } else if (name === 'RV-R4') {
        h.clock.tick(); h.svc.patch(id, { severity: 'low' })
        h.clock.tick(); restore = h.clock.nowMs(); ingest(snap(id, restore, { text: '手机后改' }))
        h.clock.tick(); h.svc.patch(id, { note: 'RV' })
        retry = snap(id, restore, { text: '手机后改', photos: [`2026-02-01/原图/${id}/r2.jpg`] })
      } else if (name === 'RV-D-mixed') {
        h.clock.tick(); h.svc.patch(id, { text: '电脑正文', severity: 'high' })
      } else if (name === 'RV-D-content-local') {
        h.clock.tick(); h.svc.patch(id, { text: '电脑正文' })
        h.clock.tick(); h.svc.patch(id, { severity: 'high' })
      } else if (name === 'RV-D-middle') {
        h.clock.tick(); h.svc.patch(id, { severity: 'high' })
        h.clock.tick(); h.svc.patch(id, { text: '电脑正文' })
        h.clock.tick(); h.svc.patch(id, { tags: ['RV'] })
      } else if (name === 'RV-ingest-after' || name === 'RV-ingest-middle') {
        h.clock.tick(); h.svc.patch(id, { severity: 'high' })
        h.clock.tick(); ingest(snap(id, h.clock.nowMs(), { text: '手机后来正文' }))
        if (name === 'RV-ingest-middle') { h.clock.tick(); h.svc.patch(id, { note: '后续本地' }) }
      } else {
        const origin = { opId: 'r2-ai-create', provider: 'test-provider', model: 'test-model' }
        const items = h.rpc.dispatch('items.createDrafts', { drafts: [{ type: 'WORK_TASK', text: 'AI草稿', domain: 'daily' }], __ai: origin }).items
        h.clock.tick(); h.rpc.dispatch('items.patch', { id: items[0].id, priority: 'high', __ai: { ...origin, opId: 'r2-ai-edit' } })
      }
      // 正常一轮投递后的真实出箱状态；不写/改任何 edit_log。
      h.db.run('UPDATE sync_outbox SET delivered=1')
      const tables = Object.fromEntries(h.db.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .map(({ name: table }) => [table, h.db.all(`SELECT * FROM "${table}" ORDER BY rowid`)]))
      cases[name] = { id, t1, restore, retry, nowMs: h.clock.nowMs(), tables }
    } finally { h.db.close() }
  }
  writeFileSync(new URL('./p144-history.json', import.meta.url), JSON.stringify({ baseCommit, cases }, null, 2) + '\n')
  console.log(`历史由 ${baseCommit} 真实服务生成：${Object.keys(cases).join(', ')}`)
} finally { rmSync(temp, { recursive: true, force: true }) }
