import { afterAll } from 'vitest'
import { createTestTempDirs } from '../../core/test/temp-dirs.ts'

const dirs = createTestTempDirs()
export const testTempDir = dirs.make
afterAll(() => dirs.cleanup())
