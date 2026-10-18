import { join } from 'node:path'
import type { AgentConnectionConfig } from '../../core/src/agent/types.ts'

// Windows PowerShell 单引号不展开变量；路径中的单引号以两个单引号表示。
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`

/** 只生成文本供用户自行接入；不读取、修改任何 AI 工具配置。 */
export function makeMcpConfig(runtime: { packaged: boolean; execPath: string; resourcesPath: string; appPath: string }): AgentConnectionConfig {
  const script = join(runtime.packaged ? runtime.resourcesPath : runtime.appPath, 'mcp', 'shanji-mcp.mjs')
  const args = [script, ...(runtime.packaged ? [] : ['--dev'])]
  return {
    claudeCode: `claude mcp add --scope user --env ELECTRON_RUN_AS_NODE=1 --transport stdio shanji -- ${[runtime.execPath, ...args].map(quote).join(' ')}`,
    codex: `[mcp_servers.shanji]\ncommand = ${JSON.stringify(runtime.execPath)}\nargs = ${JSON.stringify(args)}\nenv = { ELECTRON_RUN_AS_NODE = "1" }`,
  }
}
