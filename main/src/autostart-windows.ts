import { execFile } from 'node:child_process'
import { APP_USER_MODEL_ID } from './user-data.ts'

/** 产品仅查询本应用登录项；valueName 供只读进程测试，不接收 renderer 输入。 */
export function readRegisteredAutostartPath(valueName = APP_USER_MODEL_ID): Promise<string | null> {
  const escapedName = valueName.replaceAll("'", "''")
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$runKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run', $false)
try {
  $value = if ($null -ne $runKey) { $runKey.GetValue('${escapedName}') } else { $null }
  $exePath = $null
  if ($value -is [string]) {
    if ($value -match '^"([^"\\r\\n]+)"(?:\\s|$)') { $exePath = $Matches[1] }
    elseif ($value -match '^([^"\\r\\n]+?\\.exe)(?:\\s|$)') { $exePath = $Matches[1] }
    else { throw '登录项命令格式不正确' }
  }
  if ($null -eq $exePath) { 'null' } else { ConvertTo-Json -InputObject $exePath -Compress }
} finally { if ($null -ne $runKey) { $runKey.Dispose() } }
`
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 2000,
    }, (error, output) => {
      if (error) { reject(error); return }
      try {
        const value: unknown = JSON.parse(output.trim() || 'null')
        if (value === null || typeof value === 'string') resolve(value)
        else reject(new Error('登录项路径读取失败'))
      } catch (parseError) { reject(parseError) }
    })
  })
}
