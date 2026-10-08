import { spawn, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

// N2：Electron 正常退出也必须检查行为 verdict，缺少或损坏结果均失败。
export const successful = (code, timeout, leftovers, result) =>
  code === 0 && !timeout && leftovers === 0 && result?.verdict === 'pass' &&
  Array.isArray(result.checks) && result.checks.length > 0 && result.checks.every(c => c.ok === true)

const scan = () => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process -Filter "Name=\'electron.exe\'" | Select-Object ProcessId,ParentProcessId,CreationDate | ConvertTo-Json -Compress'],
    { windowsHide: true, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`进程扫描失败：${r.stderr}`)
  const raw = JSON.parse(r.stdout || '[]')
  return Array.isArray(raw) ? raw : [raw]
}
const kill = pid => spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })

export async function run(executable, dir, repo) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(executable, [join(dir, 'main.cjs'), dir, repo],
    { cwd: dir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = '', timeout = false
  const launched = new Set([child.pid])
  child.stdout.on('data', b => { output += b })
  child.stderr.on('data', b => { output += b })
  const track = setInterval(() => {
    for (const p of scan()) if (launched.has(p.ParentProcessId)) launched.add(p.ProcessId)
  }, 2000)
  const timer = setTimeout(() => { timeout = true; kill(child.pid) }, 85_000)
  let code
  try {
    code = await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject) })
  } finally { clearTimeout(timer); clearInterval(track) }
  const leftovers = scan().filter(p => launched.has(p.ProcessId))
  for (const p of leftovers) kill(p.ProcessId)
  const remaining = scan().filter(p => launched.has(p.ProcessId))
  let result
  try { result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) }
  catch (e) { result = { verdict: 'error', error: String(e) } }
  const report = { code, timeout, launched: [...launched], leftovers, remaining, result }
  writeFileSync(join(dir, 'electron-processes.json'), JSON.stringify(report, null, 2))
  writeFileSync(join(dir, 'hidden-run.log'), output)
  return { ...report, exitCode: successful(code, timeout, leftovers.length + remaining.length, result) ? 0 : 1 }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await run(...process.argv.slice(2))
  console.log(JSON.stringify(report))
  process.exitCode = report.exitCode
}
