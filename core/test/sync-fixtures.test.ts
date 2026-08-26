/* 金标副本与原件的对拍
 *
 * `core/test/fixtures/README.md` 一直写着「`core/test/sync-fixtures.test.ts`
 * 会核对副本与原件是否一致（原件可达时）」——**但这个文件此前并不存在**。
 * 于是副本可以在没有任何提示的情况下与契约漂开，而漂开的表现是
 * 「本地测试全绿、手机端对不上」，正是 fixture 机制本来要防的那件事。
 *
 * ## 为什么是「可达时才比」而不是「必须能比」
 *
 * 测试**默认必须能在干净 clone 上跑通**——指向隔壁仓的绝对路径一旦成为硬依赖，
 * 换台机器就跑不了测试了（README 里复制副本的理由就是这条）。
 * 所以原件不在时跳过，不算失败；在时必须逐字节一致，不许「差不多」。
 *
 * 这也是手机仓 `ContractDriftTest` 该有的形态：**自带副本，原件可达时对拍**，
 * 而不是把绝对路径当成必需品。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

/** 原件目录。**只用于对拍，任何测试逻辑都不许依赖它存在。** */
const ORIGIN = String.raw`D:\CCSwitch\claude\site-windows-r2\设计\契约\金标`

const fixturesDir = fileURLToPath(new URL('./fixtures/', import.meta.url))

/** 副本里哪些是金标（README.md 不是）。 */
const goldenNames = (): string[] =>
  readdirSync(fixturesDir).filter(n => n.endsWith('.json')).toSorted()

describe('金标副本与原件对拍', () => {
  test('副本目录里的金标文件一个都不少', () => {
    const names = goldenNames()
    assert.ok(names.length >= 5, `副本至少应有 5 份金标，实际 ${names.length} 份`)
    for (const must of ['上行-全能力.json', '下行-全事件.json', 'update-delete-v1.1.json']) {
      assert.ok(names.includes(must), `缺少金标副本 ${must}`)
    }
  })

  test('原件可达时，副本必须与原件逐字节一致', (t) => {
    if (!existsSync(ORIGIN)) {
      /* 干净 clone、别人的机器、CI —— 都会走到这里。**跳过不是失败。** */
      t.skip(`原件不可达（${ORIGIN}），跳过对拍；副本自身的用例照常跑`)
      return
    }

    const drifted: string[] = []
    for (const name of goldenNames()) {
      const originPath = join(ORIGIN, name)
      /* 副本里有、原件里没有的（比如本仓自己造的兼容用例）不算漂移。
       * README 里 `上行-legacy对端.json` / `上行-旧APK残留-兼容.json`
       * 就属于这类：它们描述的是**对端的历史行为**，不是契约条文。 */
      if (!existsSync(originPath)) continue

      const copy = readFileSync(join(fixturesDir, name))
      const origin = readFileSync(originPath)
      if (!copy.equals(origin)) drifted.push(name)
    }

    assert.deepEqual(
      drifted, [],
      '副本与契约原件已漂开。**不要改副本让这条过去**——'
      + '先确认原件是不是有意改的，再按 fixtures/README.md 的改动纪律同步过来。',
    )
  })
})
