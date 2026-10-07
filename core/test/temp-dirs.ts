import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import assert from 'node:assert/strict'

/** 只登记本次调用创建的精确路径；不枚举、不清理历史目录。 */
export function createTestTempDirs() {
  const owned = new Map<string, { parent: string; prefix: string; createdAt: number }>()
  return {
    make(prefix: string): string {
      const path = mkdtempSync(prefix)
      owned.set(resolve(path), { parent: resolve(dirname(prefix)), prefix: basename(prefix), createdAt: statSync(path).birthtimeMs })
      return path
    },
    cleanup(): void {
      for (const [path, record] of owned) {
        assert.equal(dirname(path), record.parent)
        assert.ok(basename(path).startsWith(record.prefix))
        if (existsSync(path)) {
          assert.equal(statSync(path).birthtimeMs, record.createdAt, '目录已被其他调用替换，拒绝删除')
          rmSync(path, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
        }
        assert.equal(existsSync(path), false, `测试目录未清理：${path}`)
        owned.delete(path)
      }
    },
  }
}
