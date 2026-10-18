// @vitest-environment node
import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
vi.mock('electron', () => ({ ipcMain: {} }))
import { broadcastChange, CHANGE_CHANNEL } from '../src/ipc.ts'

test('第一个窗口发送抛错，其余窗口与真实 RPC 接线的 SSE 仍收到同一 revision，只记日志', () => {
  const send = vi.fn(), remote = { broadcast: vi.fn() }, tray = { scheduleCountsRefresh: vi.fn() }, agentAccess = { changed: vi.fn() }
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const windows = [
      { isDestroyed: () => false, webContents: { send: () => { throw new Error('Object has been destroyed') } } },
      { isDestroyed: () => true, webContents: { send: vi.fn() } },
      { isDestroyed: () => false, webContents: { send } },
    ]
    const source = ts.createSourceFile('main.ts', readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest)
    const notify = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'notifyChange')!
    let callback: ts.Node | undefined
    const visit = (n: ts.Node) => {
      if (ts.isNewExpression(n) && n.expression.getText(source) === 'Rpc') callback = n.arguments?.[1]
      ts.forEachChild(n, visit)
    }
    visit(source)
    expect(callback).toBeDefined()
    const js = ts.transpileModule(`${notify.getText(source)}\n(${callback!.getText(source)})(42)`, {}).outputText
    runInNewContext(js, { broadcastChange, BrowserWindow: { getAllWindows: () => windows }, tray, remote, agentAccess })
    expect(send).toHaveBeenCalledWith(CHANGE_CHANNEL, 42)
    expect(remote.broadcast).toHaveBeenCalledWith(42)
    expect(agentAccess.changed).toHaveBeenCalledOnce()
    expect(tray.scheduleCountsRefresh).toHaveBeenCalledOnce()
    expect(warning).toHaveBeenCalledOnce()
  } finally { warning.mockRestore() }
})
