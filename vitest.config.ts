import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const at = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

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
    include: ['./app/test/**/*.test.{ts,tsx}', './main/test/**/*.test.{ts,tsx}'],
  },
})
