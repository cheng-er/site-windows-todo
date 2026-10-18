import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeMcpConfig } from '../../main/src/agent-config.ts'
import { AgentAccess } from '../../main/src/agent-access.ts'
import { Rpc } from '../src/rpc.ts'
import { makeHarness } from './helpers.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RpcError } from '../src/errors.ts'

test('开发态使用 Electron 可执行文件及仓库脚本，正式态使用资源脚本；配置无需系统 Node 和口令', () => {
  for (const packaged of [false, true]) {
    const config = makeMcpConfig({ packaged, execPath: 'C:\\闪记 空间\\工程记录.exe', resourcesPath: 'C:\\闪记 空间\\resources', appPath: 'D:\\仓库 空间' })
    assert.match(config.claudeCode, /^claude mcp add --scope user --env ELECTRON_RUN_AS_NODE=1 --transport stdio shanji '--' /)
    assert.match(config.codex, /\[mcp_servers.shanji\]/)
    assert.match(config.codex, /ELECTRON_RUN_AS_NODE = "1"/)
    assert.ok(config.codex.includes(JSON.stringify('C:\\闪记 空间\\工程记录.exe')))
    assert.equal(config.claudeCode.includes('--dev'), !packaged)
    assert.equal(config.codex.includes('--dev'), !packaged)
    assert.ok(config.claudeCode.includes(packaged ? 'resources' : '仓库 空间'))
    assert.ok(!config.codex.includes('token')); assert.ok(!config.claudeCode.includes('node.exe'))
    assert.ok(config.codex.includes('shanji-mcp.mjs'))
  }
})

test('Claude 命令使用 PowerShell 单引号保护路径中的变量、引号和命令字符', () => {
  const config = makeMcpConfig({ packaged: false, execPath: "C:\\a'b$()\\闪记.exe", appPath: 'D:\\资料$目录', resourcesPath: '' })
  assert.ok(config.claudeCode.includes("'C:\\a''b$()\\闪记.exe'"))
  assert.ok(config.claudeCode.includes("'D:\\资料$目录"))
})

test('主进程提供配置只读 RPC；远程拒绝，未开启接口也可复制配置', async t => {
  const h = makeHarness()
  const dir = await mkdtemp(join(tmpdir(), 'shanji-config-'))
  const config = makeMcpConfig({ packaged: true, execPath: 'C:/闪记/工程记录.exe', resourcesPath: 'C:/闪记/resources', appPath: '' })
  const controller = new AgentAccess({ db: h.db, items: h.svc, clock: h.clock, stateDir: dir, onStatus: () => {}, connectionConfig: () => config })
  t.after(async () => { await controller.stop(); h.db.close(); await rm(dir, { recursive: true, force: true }) })
  const rpc = new Rpc({ items: h.svc, filters: {} as never, templates: {} as never, sync: null, saveFile: null, agentAccess: controller }, () => assert.fail('只读不广播'))
  assert.deepEqual(await rpc.dispatch('agentAccess.connectionConfig', {}, 'local'), config)
  assert.throws(() => rpc.dispatch('agentAccess.connectionConfig', {}, 'remote'), (e: unknown) => e instanceof RpcError && e.code === 'FORBIDDEN')
  assert.equal(controller.status().enabled, false)
})
