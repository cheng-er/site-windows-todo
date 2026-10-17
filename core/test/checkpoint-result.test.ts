import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkpointCompleted } from '../src/db.ts'

test('TRUNCATE 检查点必须 busy=0、两项计数非负且相等，-1 哨兵不能通过', () => {
  assert.equal(checkpointCompleted({ busy: 0, log: 0, checkpointed: 0 }), true)
  for (const result of [undefined, { busy: 1, log: 0, checkpointed: 0 },
    { busy: 0, log: -1, checkpointed: -1 }, { busy: 0, log: -1, checkpointed: 0 },
    { busy: 0, log: 0, checkpointed: -1 }, { busy: 0, log: 10, checkpointed: 9 }]) {
    assert.equal(checkpointCompleted(result), false)
  }
})
