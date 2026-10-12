import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

/* 业务日跟随本机时区（1.4.5）：测试默认固定东八区，老断言里的 +08:00 原样成立。
 * 外部已设 TZ 时以外部为准（抽查用 PowerShell `$env:TZ='America/Los_Angeles'`；Git Bash 会吞掉 TZ）。
 * 必须保持 forks 池：threads 池里运行时改 TZ 不生效。与 core/test/tz-default.ts 同一默认值。 */
process.env.TZ ??= 'Asia/Shanghai'

const at = (p: string): string => fileURLToPath(new URL(p, import.meta.url))
const timingSensitive = ['./main/test/p143fixc-tray-refresh.test.ts', './main/test/db-upgrade.test.ts']

export default defineConfig({
  // worktree 共用依赖时仍将 Vitest/Vite 缓存隔离到临时目录。
  cacheDir: join(tmpdir(), 'gongcheng-jilu-vitest', createHash('sha256').update(at('.')).digest('hex').slice(0, 16)),
  plugins: [react()],
  resolve: {
    alias: [{ find: '@core', replacement: at('./core/src') }],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./app/test/setup.ts'],
    projects: [
      { extends: true, test: { name: 'parallel',
        include: ['./app/test/**/*.test.{ts,tsx}', './main/test/**/*.test.{ts,tsx}'],
        exclude: timingSensitive, sequence: { groupOrder: 0 } } },
      // 真 HTTP 摄取与升级备份在其余测试完成后串行运行，原时效断言不放宽。
      { extends: true, test: { name: 'timing-sensitive', include: timingSensitive,
        fileParallelism: false, maxWorkers: 1, sequence: { groupOrder: 1 } } },
    ],
  },
})
