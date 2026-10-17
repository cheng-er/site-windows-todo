import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function diagnosticStartup(env: NodeJS.ProcessEnv): boolean {
  return env['STARTUP_DIAGNOSTIC'] === '1' || env['SELFTEST'] === '1' || !!env['SHOT'] || env['TOUR'] === '1'
}
export function needsVersionCheck(userData: string, version: string): boolean {
  try {
    const last = JSON.parse(readFileSync(join(userData, 'startup-check-version.json'), 'utf8')) as { version?: string }
    return last.version !== version
  } catch { return true } // Missing/corrupt diagnostic metadata requires a new check.
}
export function recordCheckedVersion(userData: string, version: string): void {
  writeFileSync(join(userData, 'startup-check-version.json'), JSON.stringify({ version }), 'utf8')
}
