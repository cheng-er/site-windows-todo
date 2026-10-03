import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ClientError } from '@core/client.ts'
import { checkSession, createHttpTransport, login, setCsrf } from '../src/lib/http-transport'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => { vi.stubGlobal('fetch', fetchMock); setCsrf('') })
afterEach(() => { vi.unstubAllGlobals(); fetchMock.mockReset() })

describe('远程 fetch transport', () => {
  test('产品前端以同源 fetch 登录，并将返回的 CSRF 用于 RPC', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, csrf: 'session-ticket' }))
    expect(await login('合成口令')).toEqual({ ok: true, message: '' })
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/login', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: '合成口令' }),
    })
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, value: { n: 3 } }))
    expect(await createHttpTransport().send('items.counts', {}, 'request-1')).toEqual({ n: 3 })
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/api/rpc', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF': 'session-ticket' },
      body: JSON.stringify({ method: 'items.counts', params: {}, requestId: 'request-1' }),
    })
  })

  test.each([
    { status: 403, body: 'bad origin', message: '请求来源被拒绝，请从设置页提供的 HTTPS 地址打开' },
    { status: 421, body: 'bad host', message: '访问地址被拒绝，请使用设置页提供的局域网地址' },
  ])('登录 $status $body 显示入口拒绝原因', async ({ status, body, message }) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status }))
    expect(await login('合成口令')).toEqual({ ok: false, message })
  })

  test.each([
    { status: 403, body: 'bad origin', message: '请求来源被拒绝，请从设置页提供的 HTTPS 地址打开' },
    { status: 421, body: 'bad host', message: '访问地址被拒绝，请使用设置页提供的局域网地址' },
  ])('RPC $status $body 显示入口拒绝原因', async ({ status, body, message }) => {
    fetchMock.mockResolvedValueOnce(new Response(body, { status }))
    await expect(createHttpTransport().send('items.counts', {})).rejects.toMatchObject({
      name: 'ClientError', code: 'FORBIDDEN', message,
    })
  })

  test('RPC CSRF 失败仍提示没有权限', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'CSRF 校验失败' }, { status: 403 }))
    await expect(createHttpTransport().send('items.counts', {})).rejects.toEqual(new ClientError('FORBIDDEN', '没有权限'))
  })

  test('普通登录 403 保留没有权限提示，不误报来源或重启', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'CSRF 校验失败' }, { status: 403 }))
    expect(await login('合成口令')).toEqual({ ok: false, message: '没有权限' })
  })

  test('登录 503 remote stopped 明确提示关闭或重启', async () => {
    fetchMock.mockResolvedValueOnce(new Response('remote stopped', { status: 503 }))
    expect(await login('合成口令')).toEqual({
      ok: false, message: '远程访问已关闭或正在重启，请稍后重试',
    })
  })

  test('RPC 503 remote stopped 抛标准 ClientError 而非 JSON 解码错误', async () => {
    fetchMock.mockResolvedValueOnce(new Response('remote stopped', { status: 503 }))
    await expect(createHttpTransport().send('items.counts', {})).rejects.toEqual(
      new ClientError('INTERNAL', '远程访问已关闭或正在重启，请稍后重试'))
  })

  test('checkSession 遇到 503 仍返回 false，正常恢复后继续取得 CSRF', async () => {
    fetchMock.mockResolvedValueOnce(new Response('remote stopped', { status: 503 }))
    expect(await checkSession()).toBe(false)
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, csrf: 'restored-ticket' }))
    expect(await checkSession()).toBe(true)
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true, value: 3 }))
    expect(await createHttpTransport().send('items.counts', {})).toBe(3)
    expect(fetchMock.mock.calls[2]?.[1]?.headers).toEqual({
      'Content-Type': 'application/json', 'X-CSRF': 'restored-ticket',
    })
  })

  test('其他 503 JSON 业务错误继续保留原提示', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: '合成服务暂不可用' }, { status: 503 }))
    expect(await login('合成口令')).toEqual({ ok: false, message: '合成服务暂不可用' })
    fetchMock.mockResolvedValueOnce(Response.json({ ok: false, code: 'INTERNAL', message: '合成服务暂不可用' }, { status: 503 }))
    await expect(createHttpTransport().send('items.counts', {})).rejects.toEqual(
      new ClientError('INTERNAL', '合成服务暂不可用'))
  })

  test('错误口令、退避与会话过期保留各自提示', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: '口令不对' }, { status: 401 }))
    expect(await login('错口令')).toEqual({ ok: false, message: '口令不对' })
    fetchMock.mockResolvedValueOnce(Response.json({ error: '请等 2 秒再试' }, {
      status: 429, headers: { 'Retry-After': '2' },
    }))
    expect(await login('合成口令')).toEqual({ ok: false, message: '太频繁了，请等 2 秒' })
    fetchMock.mockResolvedValueOnce(Response.json({ error: '未登录' }, { status: 401 }))
    await expect(createHttpTransport().send('items.counts', {})).rejects.toMatchObject({ message: '会话已过期，请重新登录' })
  })

  test('真正的 fetch 网络失败继续显示连不上服务器', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await login('合成口令')).toEqual({ ok: false, message: '连不上服务器' })
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(createHttpTransport().send('items.counts', {})).rejects.toMatchObject({ code: 'INTERNAL', message: '连不上服务器' })
  })
})
