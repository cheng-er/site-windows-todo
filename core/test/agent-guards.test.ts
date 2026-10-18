import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isLoopback, hostAllowed, originAbsent, tokenMatches } from '../src/agent/guards.ts'

test('AI 守卫只收回环、精确 Host，任何 Origin 都拒绝', () => {
  for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.ok(isLoopback(peer))
  for (const peer of [undefined, '192.168.1.2', '127.0.0.1.evil', '::ffff:192.168.1.2']) assert.equal(isLoopback(peer), false)
  for (const host of ['127.0.0.1:4321', 'localhost:4321']) assert.ok(hostAllowed(host, 4321))
  for (const host of [undefined, 'evil:4321', 'localhost', 'localhost:4322', 'localhost:4321.evil']) assert.equal(hostAllowed(host, 4321), false)
  assert.ok(originAbsent(undefined))
  for (const origin of ['', 'null', 'http://localhost:4321']) assert.equal(originAbsent(origin), false)
})

test('AI 口令比较接受正确 Bearer，拒绝缺失、不同长度和不同值', () => {
  const token = 'a'.repeat(43)
  assert.ok(tokenMatches(`Bearer ${token}`, token))
  for (const auth of [undefined, '', token, `bearer ${token}`, `Bearer ${'b'.repeat(43)}`, 'Bearer a']) assert.equal(tokenMatches(auth, token), false)
})
