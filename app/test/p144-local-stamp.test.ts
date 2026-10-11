import { test, expect } from 'vitest'
import { createMockTransport } from '../src/lib/mock-transport'
import type { Item } from '../src/types'

test('mock 纯本地 patch 保留共享戳，最近修改时间与审计更新；混合编辑仍抬共享戳', async () => {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today: () => '2026-09-30' })
  const before = (await transport.send('items.list', {}) as Item[])[0]!
  const local = (await transport.send('items.patch', { id: before.id, note: '只改本地', text: before.text }) as { item: Item }).item
  expect(local.updatedAtMs).toBe(before.updatedAtMs)
  expect(local.localUpdatedAtMs).toBeGreaterThan(before.updatedAtMs)
  expect(local.timeline.at(-1)!.content).toBe('备注改为 只改本地')
  const mixed = (await transport.send('items.patch', { id: before.id, text: '同步正文', tags: ['本地标签'] }) as { item: Item }).item
  expect(mixed.updatedAtMs).toBeGreaterThan(local.updatedAtMs)
  expect(mixed.note).toBe('只改本地')
})

test('mock 批量优先级不抬共享戳；无变化仍明确拒绝 NO_CHANGE', async () => {
  const transport = createMockTransport({ scenario: 'normal', net: 'instant', today: () => '2026-09-30' })
  const before = (await transport.send('items.list', {}) as Item[]).find(i => i.priority !== 'high')!
  const result = await transport.send('items.batch', { ids: [before.id], op: 'priority', priority: 'high' }) as { done: string[] }
  expect(result.done).toEqual([before.id])
  const after = await transport.send('items.get', { id: before.id }) as Item
  expect(after.updatedAtMs).toBe(before.updatedAtMs)
  expect(after.priority).toBe('high')
  await expect(transport.send('items.patch', { id: before.id, priority: 'high' })).rejects.toMatchObject({ code: 'NO_CHANGE' })
})
