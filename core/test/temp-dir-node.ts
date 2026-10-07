import { after } from 'node:test'
import { createTestTempDirs } from './temp-dirs.ts'

const dirs = createTestTempDirs()
export const testTempDir = dirs.make
// 文件级 after 在本文件各测试的数据库/服务器收尾之后执行。
after(() => dirs.cleanup())
