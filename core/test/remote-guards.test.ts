/* 远程入口守卫
 *
 * 这几条是整个远程面最要紧的代码。测它们的意义不只是「验对不对」——
 * 是**把每条守卫挡什么、不挡什么钉下来**，
 * 免得将来有人看到「HTTPS 都有了为什么还要 Host 白名单」就顺手删掉。
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { isPrivatePeer, hostAllowed, originAllowed, normalizeIp } from '../src/remote/guards.ts'
import { LoginBackoff } from '../src/remote/backoff.ts'

describe('来源必须是私网', () => {
  test('三段私网 ＋ 环回 ＋ 链路本地放行', () => {
    for (const ip of [
      '10.0.0.1', '10.255.255.254',
      '172.16.0.1', '172.31.255.254',
      '192.168.1.5', '192.168.0.1',
      '127.0.0.1', '::1',
      '169.254.1.1',
    ]) assert.equal(isPrivatePeer(ip), true, `${ip} 应放行`)
  })

  test('公网一律拒', () => {
    for (const ip of [
      '8.8.8.8', '1.1.1.1', '203.0.113.9',
      '172.15.0.1', '172.32.0.1',      // 12 位掩码的边界外
      '192.169.0.1', '11.0.0.1',
    ]) assert.equal(isPrivatePeer(ip), false, `${ip} 应拒`)
  })

  test('**`::ffff:` 前缀要归一**——不归一会把所有人拒掉', () => {
    /* Node 监听 `::` 双栈时，IPv4 客户端的 remoteAddress 长这样。
     * 我们显式绑 IPv4，但这个函数不该依赖那个前提。 */
    assert.equal(normalizeIp('::ffff:192.168.1.5'), '192.168.1.5')
    assert.equal(isPrivatePeer('::ffff:192.168.1.5'), true)
    assert.equal(isPrivatePeer('::ffff:8.8.8.8'), false)
  })

  test('IPv4 映射地址的浏览器规范形式与点分形式遵守相同白名单', () => {
    const typed = 'https://[::ffff:192.168.1.5]:8443'
    const canonical = new URL(typed).origin
    assert.equal(canonical, 'https://[::ffff:c0a8:105]:8443')
    for (const addr of ['::ffff:192.168.1.5', '::ffff:c0a8:105', '[::ffff:c0a8:105]',
      '0:0:0:0:0:ffff:c0a8:105']) {
      assert.equal(normalizeIp(addr), '192.168.1.5')
      assert.equal(isPrivatePeer(addr), true)
    }
    for (const authority of ['[::ffff:192.168.1.5]:8443', '[::ffff:c0a8:105]:8443']) {
      assert.equal(hostAllowed(authority), true)
      assert.equal(originAllowed(canonical, authority), true)
      assert.equal(originAllowed(typed, authority), true)
    }
    assert.equal(normalizeIp('::ffff:808:808'), '8.8.8.8')
    assert.equal(isPrivatePeer('::ffff:808:808'), false)
    assert.equal(hostAllowed('[::ffff:808:808]:8443'), false)
    assert.equal(originAllowed('https://[::ffff:808:808]:8443', '[::ffff:c0a8:105]:8443'), false)
    assert.equal(isPrivatePeer('::c0a8:105'), false, 'IPv4-compatible 地址不能冒充 IPv4-mapped')
  })

  test('**`100.64/10` 故意不放行**（Tailscale 与运营商 CGNAT 同段）', () => {
    /* 预先放行等于在移动网络下开一个口子。
     * 真上 Tailscale 那天再显式加——这条注释就是给那天看的。 */
    assert.equal(isPrivatePeer('100.64.0.1'), false)
    assert.equal(isPrivatePeer('100.100.100.100'), false)
  })

  test('畸形输入不放行也不炸', () => {
    for (const v of ['', undefined, 'abc', '1.2.3', '1.2.3.4.5', '999.1.1.1', '-1.0.0.1', '10.0.0',
      '::ffff:c0a8:105%eth0', '[::ffff:gggg:105]']) {
      assert.equal(isPrivatePeer(v as string | undefined), false, `${String(v)} 应拒`)
    }
  })
})

describe('Host 白名单：只收 IP 字面量', () => {
  test('私网 IP 与 localhost 放行，带端口也认', () => {
    for (const h of ['192.168.1.5', '192.168.1.5:8443', 'localhost', 'localhost:8443', '127.0.0.1:1', '[::1]:8443']) {
      assert.equal(hostAllowed(h), true, `${h} 应放行`)
    }
  })

  test('**任何域名都拒 —— 这就是防 DNS rebinding 的那一下**', () => {
    /* 公网网页把自己的域名解析到 192.168.x.x，浏览器就替攻击者发请求。
     * 那种请求的 Host 是攻击者的域名，而浏览器的 Host 来自 URL、页面伪造不了。 */
    for (const h of ['evil.example', 'evil.example:8443', 'pc.local', 'my-nas', '工地.local']) {
      assert.equal(hostAllowed(h), false, `${h} 应拒`)
    }
  })

  test('公网 IP 也拒', () => {
    assert.equal(hostAllowed('8.8.8.8:8443'), false)
  })

  test('空的拒', () => {
    assert.equal(hostAllowed(undefined), false)
    assert.equal(hostAllowed(''), false)
  })

  test('畸形 Host authority 拒绝，合法地址不靠宽松 Number 转换', () => {
    for (const host of ['[::1]evil', '[::1]:8443evil', '127.0.0.1:bad', '127.0.0.1:65536',
      '127.0.0.1:', '192.168..1', '192.168.0x1.1', '192.168.1.1/path', 'localhost:443:8443']) {
      assert.equal(hostAllowed(host), false, `${host} 应拒`)
    }
    for (const host of ['localhost:443', '169.254.1.1:8443', '[::ffff:192.168.1.5]:8443']) {
      assert.equal(hostAllowed(host), true, `${host} 应放行`)
    }
  })
})

describe('Origin 同源', () => {
  test('**没有 Origin 要放行**', () => {
    /* 同源 GET 导航、EventSource 都不带 Origin。
     * 拒掉的话页面自己就打不开——这是个很容易写反的地方。 */
    assert.equal(originAllowed(undefined, '192.168.1.5:8443'), true)
  })

  test('显式空 Origin 与不透明来源 null 拒绝', () => {
    for (const origin of ['', ' ', 'null']) {
      assert.equal(originAllowed(origin, '192.168.1.5:8443'), false)
    }
  })

  test('同源放行', () => {
    assert.equal(originAllowed('https://192.168.1.5:8443', '192.168.1.5:8443'), true)
    assert.equal(originAllowed('https://LOCALHOST:8443', 'localhost:8443'), true)
    assert.equal(originAllowed('https://169.254.1.1:8443', '169.254.1.1:8443'), true)
    assert.equal(originAllowed('https://[::1]:8443', '[::1]:8443'), true)
  })

  test('HTTPS 默认端口 443 按有效端口比较', () => {
    assert.equal(originAllowed('https://192.168.1.5', '192.168.1.5:443'), true)
    assert.equal(originAllowed('https://192.168.1.5:443', '192.168.1.5'), true)
    assert.equal(originAllowed('https://192.168.1.5', '192.168.1.5:8443'), false)
  })

  test('相同 host 的 HTTP 与其他协议 Origin 拒绝', () => {
    for (const scheme of ['http', 'ftp', 'ws', 'wss']) {
      assert.equal(originAllowed(`${scheme}://192.168.1.5:8443`, '192.168.1.5:8443'), false)
    }
  })

  test('可解析 URL 不等于合法 Origin：凭据、路径、查询、片段与反斜杠拒绝', () => {
    for (const origin of ['https://user@192.168.1.5:8443', 'https://192.168.1.5:8443/',
      'https://192.168.1.5:8443/path', 'https://192.168.1.5:8443?x=1',
      'https://192.168.1.5:8443#x', 'https://192.168.1.5:8443' + String.fromCharCode(92)]) {
      assert.equal(originAllowed(origin, '192.168.1.5:8443'), false, `${origin} 应拒`)
    }
  })

  test('跨站拒', () => {
    assert.equal(originAllowed('https://evil.example', '192.168.1.5:8443'), false)
    assert.equal(originAllowed('https://192.168.1.5:9999', '192.168.1.5:8443'), false, '端口不同也是跨源')
  })

  test('畸形 Origin 拒', () => {
    assert.equal(originAllowed('不是个URL', '192.168.1.5:8443'), false)
  })
})

describe('登录退避：指数延迟，不硬锁', () => {
  const T = 1_800_000_000_000

  test('第一次不用等', () => {
    const b = new LoginBackoff()
    assert.equal(b.waitMs('1.1.1.1', T), 0)
  })

  test('连着失败，等待时间递增且封顶 30 秒', () => {
    const b = new LoginBackoff()
    const seen: number[] = []
    for (let i = 0; i < 8; i++) {
      b.fail('a', T)
      seen.push(b.waitMs('a', T))
    }
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i]! >= seen[i - 1]!, '不该回落')
    assert.equal(Math.max(...seen), 30_000, '封顶 30 秒')
  })

  test('**永远不会真的锁死**——等够了就能再试', () => {
    /* 硬锁的问题不是严格，是会被卡死：坏掉的重试循环锁上之后，
     * 你正好在工地要用，而解锁的办法是「等」或者「回办公室」。 */
    const b = new LoginBackoff()
    for (let i = 0; i < 20; i++) b.fail('a', T)
    assert.equal(b.waitMs('a', T + 30_000), 0, '等满上限之后必须放行')
  })

  test('**按源 IP 分开**——别人的坏标签页不该钉住你的手机', () => {
    const b = new LoginBackoff()
    for (let i = 0; i < 5; i++) b.fail('192.168.1.9', T)
    assert.ok(b.waitMs('192.168.1.9', T) > 0)
    assert.equal(b.waitMs('192.168.1.77', T), 0, '另一个 IP 不受影响')
  })

  test('成功之后清账', () => {
    const b = new LoginBackoff()
    for (let i = 0; i < 5; i++) b.fail('a', T)
    b.succeed('a')
    assert.equal(b.waitMs('a', T), 0)
  })

  test('久了自动遗忘', () => {
    const b = new LoginBackoff()
    for (let i = 0; i < 5; i++) b.fail('a', T)
    assert.equal(b.waitMs('a', T + 31 * 60_000), 0)
  })

  test('**键数有上限**——扫段的攻击者不该把内存撑爆', () => {
    const b = new LoginBackoff()
    for (let i = 0; i < 3000; i++) b.fail(`10.0.${(i / 256) | 0}.${i % 256}`, T + i)
    // 最近的那些还在，早的被挤掉了；关键是没有无限增长
    assert.ok(b.totalFails(T + 3000) <= 1000)
  })

  test('totalFails 给「远程状态可见」用', () => {
    const b = new LoginBackoff()
    b.fail('a', T); b.fail('a', T); b.fail('b', T)
    assert.equal(b.totalFails(T), 3)
  })
})
