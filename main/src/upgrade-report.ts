import { realpathSync, readdirSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative } from 'node:path'

/** 标记、目录扫描和实际打开共用真实路径边界。只接受升级器的 .log。 */
export function usableUpgradeReport(userData: string, candidate: string): string | undefined {
  try {
    const root = realpathSync(userData)
    const path = realpathSync(candidate)
    const inside = relative(root, path)
    if (!inside || inside === '..' || inside.startsWith('..\\') || inside.startsWith('../') || isAbsolute(inside)) return undefined
    if (extname(path).toLowerCase() !== '.log' || !statSync(path).isFile()) return undefined
    return path
  } catch { return undefined /* 无法核验的路径不给界面 */ }
}

export function selectUpgradeReport(userData: string, marked?: string): string | undefined {
  if (marked) {
    const safe = usableUpgradeReport(userData, marked)
    if (safe) return safe
  }
  try {
    const names = readdirSync(userData).filter(n => /^db-upgrade-.*\.log$/i.test(n)).sort().reverse()
    for (const name of names) {
      const safe = usableUpgradeReport(userData, join(userData, name))
      if (safe) return safe
    }
  } catch { /* 无可核验的报告 */ }
  return undefined
}

export function openUpgradeReport(userData: string, selected: string | undefined, open: (path: string) => unknown): unknown {
  if (!selected) return { opened: false }
  // 选择与打开之间路径可能被换成联接；打开前重新解析并要求目标一致。
  const real = usableUpgradeReport(userData, selected)
  if (real !== selected) return { opened: false }
  return open(real)
}
