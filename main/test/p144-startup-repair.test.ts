// @vitest-environment node
import { test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { makeHarness } from '../../core/test/helpers.ts'
import { clearRetiredAiSettings } from '../../core/src/service/retired-ai.ts'

const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const section = source.slice(source.indexOf('async function openDatabase('), source.indexOf('async function openPath('))
const code = ts.transpileModule(section, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText

test.each(['throw', 'backup_failed'])('真实 openDatabase 装配：修复 %s 仅记日志，数据库启动仍成功', async failure => {
  const h = makeHarness()
  h.db.run('INSERT INTO meta(k,v) VALUES (?,?)', 'ai_settings', '旧配置')
  h.db.run('INSERT INTO meta(k,v) VALUES (?,?)', 'ai_key_enc:old', '旧密文')
  const error = vi.fn()
  const repair = vi.fn(async () => {
    if (failure === 'throw') throw new Error('注入修复事务异常')
    return { outcome: 'backup_failed', repaired: 0, error: '注入备份失败' }
  })
  class Service {
    revision = 7
    readonly deps: unknown
    constructor(deps: unknown) { this.deps = deps }
  }
  const prefs = { state: { prefs: {} } }
  const notifyChange = vi.fn()
  const agentOptions: { uiState: unknown; onChange(): void }[] = []
  class Agent extends Service {
    constructor(deps: unknown) { super(deps); agentOptions.push(deps as typeof agentOptions[number]) }
  }
  class Remote { sync() { return Promise.resolve() } }
  const openDatabase = runInNewContext(`let remote = null; let agentAccess = null; ${code}; openDatabase`, {
    startupTiming: { mark: vi.fn() },
    join, __dirname: 'synthetic-main', app: { getPath: () => 'synthetic-temp-user-data' },
    readStartupDatabaseUpgradeBlock: () => null,
    openWithUpgradeBlock: (_block: unknown, open: () => unknown) => open(),
    openAppDb: () => ({ db: h.db, fresh: false }),
    ItemService: Service, FilterService: Service, TemplateService: Service,
    SyncScheduler: Service, BackupService: Service, PhotoCacheService: Service,
    RemoteServer: Remote, AgentAccess: Agent, Rpc: Service, clearRetiredAiSettings, autostart: {},
    uiState: prefs, notifyChange,
    repairSharedStamps: repair, console: { error }, todayKey: () => '2026-02-02',
    describeOpenFailure: () => ({}),
    createProjectServices: () => ({ services: {}, revision: () => 0 }),
    createNoteServices: () => ({ services: {}, revision: () => 0 }),
  }) as () => Promise<{ ok: boolean; boot?: { db: unknown; rpc: unknown } }>
  try {
    const result = await openDatabase()
    expect(result.ok).toBe(true)
    expect(result.boot?.db).toBe(h.db)
    expect(result.boot?.rpc).toBeInstanceOf(Service)
    expect(h.db.all("SELECT k FROM meta WHERE k = 'ai_settings' OR k GLOB 'ai_key_enc:*'")).toEqual([])
    expect(repair).toHaveBeenCalledOnce()
    expect(error).toHaveBeenCalledOnce()
    expect(String(error.mock.calls[0]![0])).toContain('历史共享戳修复')
    expect(agentOptions[0]!.uiState).toBe(prefs)
    agentOptions[0]!.onChange()
    expect(notifyChange).toHaveBeenCalledWith(7)
  } finally { h.db.close() }
})
