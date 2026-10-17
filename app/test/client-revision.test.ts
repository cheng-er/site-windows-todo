import { describe, expect, test, vi } from 'vitest'
import { createClient, type Transport } from '@core/client.ts'

describe('客户端广播版本透传', () => {
  test('连续与跳号携带真实 revision，旧的单参数订阅者保持兼容', () => {
    let emit!: (revision: number) => void
    const transport: Transport = { send: async () => null, onChange: cb => { emit = cb; return () => {} } }
    const client = createClient(transport), seen = vi.fn(), reasons: string[] = []
    client.subscribe(seen)
    client.subscribe(reason => reasons.push(reason))
    emit(1); emit(4)
    client.invalidate('manual')
    expect(seen.mock.calls).toEqual([['resubscribe', undefined], ['change', 1], ['gap', 4], ['manual', undefined]])
    expect(reasons).toEqual(['resubscribe', 'change', 'gap', 'manual'])
  })
})
