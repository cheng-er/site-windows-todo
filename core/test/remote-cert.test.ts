/* 自签证书 —— 手写 DER 拼出来的东西，必须让真解析器认
 *
 * 手写编码最危险的失败方式是「**看着生成了，浏览器不认**」。
 * 所以这组测试不验中间产物，直接把结果喂给 Node 的 `X509Certificate`——
 * 它用的是 OpenSSL，和浏览器同一条路。解析得开、验得过签名、SAN 读得出来，
 * 才算这份编码是对的。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { makeSelfSigned, certUsable, keyLoadable } from '../src/remote/cert.ts'

const NOW = Date.parse('2026-08-23T00:00:00Z')

describe('OpenSSL 认不认', () => {
  const c = makeSelfSigned(['192.168.1.5', '10.0.0.7'], NOW)
  const x = new X509Certificate(c.cert)

  test('解析得开', () => {
    assert.ok(x.subject.includes('gongcheng-jilu'))
    assert.equal(x.issuer, x.subject, '自签：issuer 必须等于 subject')
  })

  test('**签名验得过**（手写 DER 最容易在这里露馅）', () => {
    assert.equal(x.verify(x.publicKey), true)
  })

  test('**SAN 必须带上每个 IP** —— 现代浏览器完全忽略 CN', () => {
    const san = x.subjectAltName ?? ''
    assert.ok(san.includes('192.168.1.5'), san)
    assert.ok(san.includes('10.0.0.7'), san)
    assert.ok(san.includes('127.0.0.1'), '环回要在，本机自己也要能连')
    assert.ok(san.toLowerCase().includes('localhost'), san)
  })

  test('有效期十年，且往前挪了一天容忍时钟偏差', () => {
    assert.ok(Date.parse(x.validFrom) < NOW, '生效时间要早于现在')
    assert.ok(Date.parse(x.validTo) > NOW + 9 * 365 * 24 * 3600_000)
  })

  test('指纹与浏览器显示的一致', () => {
    assert.equal(x.fingerprint256, c.fingerprint)
    assert.match(c.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
  })

  test('私钥读得回来', () => {
    assert.equal(keyLoadable(c.key), true)
    assert.equal(keyLoadable('不是 PEM'), false)
  })

  test('两次生成的证书不一样（序列号是随机的）', () => {
    const a = new X509Certificate(makeSelfSigned(['192.168.1.5'], NOW).cert)
    const b = new X509Certificate(makeSelfSigned(['192.168.1.5'], NOW).cert)
    assert.notEqual(a.serialNumber, b.serialNumber)
  })
})

describe('什么时候该重新生成', () => {
  test('IP 没覆盖到就得重来', () => {
    const c = makeSelfSigned(['192.168.1.5'], NOW)
    assert.equal(certUsable(c, ['192.168.1.5'], NOW), true)
    /* 换了网段（DHCP 换 IP、从办公室到工地）：SAN 对不上，
     * 浏览器会报「证书对不上」——那个报错和「不受信任」长得不一样，
     * 会让人以为是别的问题。所以宁可重新生成、重新报一次警。 */
    assert.equal(certUsable(c, ['10.0.0.9'], NOW), false)
  })

  test('快过期了就得重来（提前一个月）', () => {
    const c = makeSelfSigned(['192.168.1.5'], NOW)
    assert.equal(certUsable(c, ['192.168.1.5'], c.notAfterMs - 60 * 24 * 3600_000), true)
    assert.equal(certUsable(c, ['192.168.1.5'], c.notAfterMs - 10 * 24 * 3600_000), false)
  })

  test('没有证书当然要生成', () => {
    assert.equal(certUsable(null, ['192.168.1.5'], NOW), false)
  })
})
