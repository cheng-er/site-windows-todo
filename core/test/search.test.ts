/* 阶段 2d：搜索
 *
 * 界面用的是**客户端过滤**——全量已经在手上（1d 为了乐观计数做的决定），
 * 客户端过滤零往返、不用 debounce，比每敲一个字发一次 RPC 好。
 *
 * 但服务端那条 `items.list({search})` 不能因此就不管：
 * 阶段 4 的远程浏览器要用它。**两边搜的字段必须一致**，
 * 否则本机和远程给出不同结果，而那种不一致要等阶段 4 才暴露。
 *
 * 这组用例就是守这条一致性的。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { makeHarness } from './helpers.ts'
import type { Item } from '../src/types.ts'

/** renderer 侧的过滤逻辑（`app/src/App.tsx` 里那段），照抄一份用来对拍 */
const clientSide = (items: Item[], q: string): Item[] => {
  const s = q.trim().toLowerCase()
  return items.filter(it =>
    it.text.toLowerCase().includes(s) ||
    (it.note ?? '').toLowerCase().includes(s) ||
    it.tags.some(x => x.toLowerCase().includes(s)))
}

describe('服务端与客户端搜同样的字段', () => {
  const setup = () => {
    const h = makeHarness()
    const a = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '塔吊基础质量问题' }) as { item: { id: string } }
    const b = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '无关事项' }) as { item: { id: string } }
    const c = h.rpc.dispatch('items.create', { type: 'WORK_TASK', text: '第三条' }) as { item: { id: string } }
    h.rpc.dispatch('items.patch', { id: b.item.id, note: '备注里提到质量' })
    h.rpc.dispatch('items.patch', { id: c.item.id, tags: ['质量', '技术'] })
    return h
  }

  for (const q of ['质量', '塔吊', '技术', '无关', '不存在的词', '']) {
    test(`「${q || '(空)'}」两侧结果一致`, () => {
      const h = setup()
      const all = h.rpc.dispatch('items.list', {}) as Item[]
      const server = q
        ? (h.rpc.dispatch('items.list', { search: q }) as Item[])
        : all
      const client = q ? clientSide(all, q) : all
      assert.deepEqual(
        server.map(i => i.id).sort(),
        client.map(i => i.id).sort(),
        `服务端 ${server.length} 条 / 客户端 ${client.length} 条`)
    })
  }

  test('2 字中文能搜到 —— FTS5 trigram 做不到的正是这个', () => {
    const h = setup()
    assert.equal((h.rpc.dispatch('items.list', { search: '质量' }) as Item[]).length, 3,
      '正文 1 条 ＋ 备注 1 条 ＋ 标签 1 条')
  })

  test('搜索与类型筛选能叠加', () => {
    const h = setup()
    h.rpc.dispatch('items.create', { type: 'SITE_ISSUE', text: '质量问题一条' })
    const onlyIssue = h.rpc.dispatch('items.list', { type: 'SITE_ISSUE', search: '质量' }) as Item[]
    assert.equal(onlyIssue.length, 1)
    assert.equal(onlyIssue[0]!.type, 'SITE_ISSUE')
  })
})
