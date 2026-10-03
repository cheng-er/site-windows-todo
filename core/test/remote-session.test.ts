/* 远程会话：口令哈希 · 会话票 · CSRF
 *
 * 口令这块最容易「看着对但其实没验」——
 * 一个总是返回 true 的 `verifyPassword` 能通过所有「正确口令能登进去」的测试。
 * 所以每一条正例都配一条反例。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { hashPassword, verifyPassword, SessionStore, safeEqual } from '../src/remote/session.ts'

describe('口令哈希（scrypt，Node 内置 —— 不引 argon2 那种原生扩展）', () => {
  test('对的能验过', async () => {
    const h = await hashPassword('工地口令 123')
    assert.equal(await verifyPassword('工地口令 123', h), true)
  })

  test('**错的验不过**', async () => {
    const h = await hashPassword('工地口令 123')
    for (const wrong of ['工地口令 124', '工地口令 12', '', '工地口令 123 ', 'WRONG']) {
      assert.equal(await verifyPassword(wrong, h), false, `「${wrong}」不该通过`)
    }
  })

  test('**每次盐都不一样**——同一个口令两次哈希必须不同', async () => {
    /* 不加盐的话，同口令产生同哈希，彩虹表直接查。 */
    const a = await hashPassword('同一个口令')
    const b = await hashPassword('同一个口令')
    assert.notEqual(a, b)
    assert.equal(await verifyPassword('同一个口令', a), true)
    assert.equal(await verifyPassword('同一个口令', b), true)
  })

  test('中文与长口令都行', async () => {
    const pw = '工地记录-很长的口令-' + 'x'.repeat(200)
    assert.equal(await verifyPassword(pw, await hashPassword(pw)), true)
  })

  test('存的串坏了就是验不过，**不能抛**', async () => {
    for (const bad of ['', 'garbage', 'scrypt$', 'scrypt$0$a$b', 'md5$1$a$b', 'scrypt$32768$$']) {
      assert.equal(await verifyPassword('x', bad), false, `${bad} 应返回 false`)
    }
  })
})

describe('会话', () => {
  const T = 1_800_000_000_000

  test('建了能取回，id 与 csrf 都够长且不相等', () => {
    const st = new SessionStore()
    const s = st.create('192.168.1.9', T)
    assert.ok(s.id.length >= 40, 'id 太短')
    assert.ok(s.csrf.length >= 24, 'csrf 太短')
    assert.notEqual(s.id, s.csrf, '**csrf 不能就是 id**，那等于没有 csrf')
    assert.equal(st.touch(s.id, T)?.id, s.id)
  })

  test('两次建出来的不一样', () => {
    const st = new SessionStore()
    assert.notEqual(st.create('a', T).id, st.create('a', T).id)
  })

  test('过期就取不到', () => {
    const st = new SessionStore()
    const s = st.create('a', T)
    assert.equal(st.touch(s.id, T + 13 * 3600_000), null)
  })

  test('只检查有效性不续期：SSE 广播与心跳不能延长会话', () => {
    const st = new SessionStore()
    const s = st.create('a', T)
    assert.ok(st.get(s.id, T + 11 * 3600_000))
    assert.equal(st.get(s.id, T + 13 * 3600_000), null)
    const active = st.create('a', T)
    assert.ok(st.touch(active.id, T + 11 * 3600_000))
    assert.ok(st.get(active.id, T + 13 * 3600_000), '普通请求仍可续期')
  })

  test('**用一下就续期**——一直在用的会话不该突然掉线', () => {
    const st = new SessionStore()
    const s = st.create('a', T)
    let at = T
    for (let i = 0; i < 10; i++) {
      at += 11 * 3600_000
      assert.ok(st.touch(s.id, at), `第 ${i} 次续期后不该过期`)
    }
  })

  test('撤销之后立刻失效；revokeAll 全清（关远程时用）', () => {
    const st = new SessionStore()
    const a = st.create('a', T)
    const b = st.create('b', T)
    st.revoke(a.id)
    assert.equal(st.touch(a.id, T), null)
    assert.ok(st.touch(b.id, T))
    st.revokeAll()
    assert.equal(st.touch(b.id, T), null)
  })

  test('会话数有上限，挤掉最旧的', () => {
    const st = new SessionStore()
    const first = st.create('a', T)
    for (let i = 1; i < 12; i++) st.create('a', T + i)
    assert.equal(st.touch(first.id, T + 12), null, '最旧的应被挤掉')
    assert.ok(st.list(T + 12).length <= 8)
  })

  test('list 给「远程状态可见」用，带来源 IP', () => {
    const st = new SessionStore()
    st.create('192.168.1.9', T)
    assert.equal(st.list(T)[0]?.peer, '192.168.1.9')
  })

  test('乱猜的 id 取不到，也不抛', () => {
    const st = new SessionStore()
    st.create('a', T)
    assert.equal(st.touch('猜的', T), null)
    assert.equal(st.touch(undefined, T), null)
  })
})

describe('恒定时间比较', () => {
  test('相等为真，任何不等为假', () => {
    assert.equal(safeEqual('abc', 'abc'), true)
    assert.equal(safeEqual('abc', 'abd'), false)
    assert.equal(safeEqual('abc', 'ab'), false)
    assert.equal(safeEqual('', ''), true)
  })
})
