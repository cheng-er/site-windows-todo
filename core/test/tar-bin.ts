import { existsSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 测试里解包用的 tar 可执行文件。
 *
 * Windows 上优先用系统自带的 bsdtar（%SystemRoot%\System32\tar.exe）：在 Git Bash 里
 * PATH 先找到 GNU tar，它把 `C:\…` 里的冒号当成远程主机，报
 * `tar: Cannot connect to C: resolve failed`。系统 tar 不存在时回退到 PATH 上的 `tar`。
 */
export function tarBin(): string {
  if (process.platform === 'win32') {
    const systemTar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    if (existsSync(systemTar)) return systemTar
  }
  return 'tar'
}
