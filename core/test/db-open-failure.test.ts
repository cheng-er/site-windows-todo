import { testTempDir as mkdtempSync } from './temp-dir-node.ts'
/* 损坏 / 不可用的库必须**打不开**，不许降级成空库
 *
 * R4 的出口是「打开失败进入持久错误页，绝不挂载业务查询」。那条红线成立的前提，
 * 是底层打开动作遇到坏文件时**抛错**——一旦它悄悄给出一个能用的空库，
 * 上层就没有任何机会判断出错了，界面会显示「一条都没有」。
 *
 * **「空库」和「打不开」在界面上长得一模一样，但含义相反**：
 * 前者是「你还没记过东西」，后者是「你的东西还在，但我读不到」。
 * 把后者渲染成前者，用户第一反应是数据没了。
 *
 * ## 为什么测的是 `openDb` 而不是 `openAppDb`
 *
 * `app-db.ts` 用 `import initSql from '../schema/001-init.sql'` 拿建表语句，
 * 那是 **esbuild 的文本导入**，`node --test` 加载不了这个扩展名。
 * 所以这里测的是它下面那一层——「坏文件必须抛」这条性质本来就住在那里。
 * `openAppDb` 自己的 schema 版本闸由**打包态目验**覆盖，见验收矩阵。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db.ts'

const scratch = (): string => mkdtempSync(join(tmpdir(), 'gj-dbfail-'))

/* 先关闭数据库，再删除本次自建目录；清理失败也是测试失败。 */
const cleanup = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}

/** `openAppDb` 判「是不是空库」用的就是这一句。坏文件必须让它抛，而不是回 0。 */
const probe = (path: string): number => {
  const db = openDb(path)
  try {
    return db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'items'",
    )!.n
  } finally {
    try { db.close() } catch { /* 已经坏了，关不上也无所谓 */ }
  }
}

describe('数据库打开失败', () => {
  test('文件不是 SQLite 库时必须抛错，绝不能回「0 张表」', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      /* 一段不是 SQLite 头的字节。真实来源：同步软件写坏、掉电留下半截、
       * 或者用户手滑把别的文件改成了这个名字。 */
      writeFileSync(path, 'this is definitely not a sqlite database\n'.repeat(64))

      assert.throws(
        () => probe(path),
        '坏文件回 0 会被上层当成空库，然后**建表写进用户的坏文件里**',
      )
    } finally {
      cleanup(dir)
    }
  })

  test('路径其实是个目录时必须抛错', () => {
    const dir = scratch()
    try {
      const path = join(dir, 'data.db')
      mkdirSync(path)
      assert.throws(() => probe(path))
    } finally {
      cleanup(dir)
    }
  })

  test('父目录不存在时必须抛错，不许悄悄建在别处', () => {
    const dir = scratch()
    try {
      assert.throws(() => probe(join(dir, '不存在的目录', 'data.db')))
    } finally {
      cleanup(dir)
    }
  })

  test('全新路径才允许是空库（0 张表），这是唯一该回 0 的情形', () => {
    const dir = scratch()
    try {
      assert.equal(probe(join(dir, 'data.db')), 0)
    } finally {
      cleanup(dir)
    }
  })
})
