/* 远程访问的入口守卫 —— 纯函数，全部可测
 *
 * 裁定见 `docs/architecture/01-架构-进程分工与传输壳.md` §10.5。这里实现其中三条：
 * **来源必须是私网 · Host 必须是 IP 字面量 · Origin 必须同源**。
 *
 * 放在 core 而不是 main，是因为这三条是整个远程面最要紧的代码，
 * 而写在 HTTP 处理函数里的东西**基本不会有人测**——
 * 要起服务器、要造请求，测起来麻烦，于是就不测了。
 * 拆成纯函数之后没有借口。
 */

import { isIP } from 'node:net'

/* ── 来源地址 ──────────────────────────────────────────────── */

/**
 * 这个对端地址算不算「私网」。
 *
 * ## 先说清楚它挡的是什么、不挡什么
 *
 * 它挡的是**公网直连**。而那本来就被 NAT ＋ 不做端口映射挡着了，
 * 所以**这一条是运维上的稳妥，不是安全上的主闸**（§10.5.1 的裁定原话）。
 *
 * **真正的暴露面是共享私网**——工地宿舍 Wi-Fi、酒店、热点：
 * 那时攻击者的源 IP 就是 `192.168.x.x`，这个函数一个都拦不住。
 * 真闸是口令 ＋ HTTPS；共享 Wi-Fi 场景的缓解手段是「远程状态可见」。
 *
 * ## `::ffff:` 前缀是个正确性陷阱
 *
 * Node 不指定 host 时监听 `::` 双栈，IPv4 客户端的 `remoteAddress`
 * 会是 `::ffff:192.168.1.5`。不归一就会把**所有人**拒掉。
 * 我们的服务器显式绑 IPv4，但这个函数不该依赖那个前提——
 * 依赖它就意味着有人哪天改了监听方式，这里会静默失效。
 */
export function isPrivatePeer(addr: string | undefined): boolean {
  const ip = normalizeIp(addr)
  if (!ip) return false
  if (ip === '127.0.0.1' || ip === '::1') return true

  if (isIP(ip) !== 4) return false
  const p = ip.split('.')
  const n = p.map(Number)
  if (n.some(x => !Number.isInteger(x) || x < 0 || x > 255)) return false
  const [a, b] = n as [number, number, number, number]

  if (a === 10) return true                          // 10/8
  if (a === 172 && b >= 16 && b <= 31) return true   // 172.16/12
  if (a === 192 && b === 168) return true            // 192.168/16
  if (a === 127) return true                         // 环回
  if (a === 169 && b === 254) return true            // 链路本地

  /* **`100.64/10` 故意不放行。** Tailscale 用这一段，
   * 但**运营商 CGNAT 用的是同一段**——预先放行等于在移动网络下开一个口子。
   * 将来真上 Tailscale 那天再显式加，不要现在图省事。 */
  return false
}

/** IPv4-mapped IPv6（点分、规范十六进制或完整形式）归一成 IPv4。 */
export function normalizeIp(addr: string | undefined): string {
  if (!addr) return ''
  const s = addr.trim().toLowerCase()
  const ip = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s
  if (isIP(ip) !== 6 || ip.includes('%')) return ip
  // 先校验 IPv6，再由 URL 做语义归一；只转换 ::ffff:0:0/96 映射前缀。
  const canonical = new URL(`https://[${ip}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(canonical)
  if (!mapped) return ip
  const high = parseInt(mapped[1]!, 16)
  const low = parseInt(mapped[2]!, 16)
  return [high >>> 8, high & 255, low >>> 8, low & 255].join('.')
}

/* ── Host 头 ───────────────────────────────────────────────── */

/**
 * Host 头白名单。只收私网 IP 字面量与精确的 localhost。
 *
 * 挡的是 DNS rebinding：一个公网网页把自己的域名解析到 `192.168.x.x`，
 * 浏览器就替攻击者向这台机器发请求。那种请求的 Host 是攻击者的域名，
 * 而浏览器的 Host 来自 URL、页面伪造不了——所以按 Host 挡得住。
 *
 * HTTPS 的证书身份校验也会阻断域名不匹配，但不能假设所有客户端
 * 都正确验证证书。保留 Host 检查，不把它当唯一防线。
 *
 * 对**非浏览器**攻击者它完全无效：那种攻击者自己就能设 Host 头。
 *
 * 所以判得**宽**：任何私网 IP 字面量 ＋ localhost 都收。
 * 精确匹配某一个 IP 会在换网络之后把用户自己关在外面，
 * 本产品仅支持私网直连，不扩展到自定义域名白名单。
 */
export function hostAllowed(host: string | undefined): boolean {
  return authorityOrigin(host) !== null
}

/** 先验证完整 authority，再归一 HTTPS 的有效端口；不让 URL 修复畸形输入。 */
function authorityOrigin(host: string | undefined): string | null {
  if (!host) return null
  const value = host.trim().toLowerCase()
  const match = /^(\[[\da-f:.]+\]|[a-z\d.]+)(?::(\d{1,5}))?$/.exec(value)
  if (!match || (match[2] !== undefined && Number(match[2]) > 65535)) return null
  const name = match[1]!
  const ip = name.startsWith('[') ? name.slice(1, -1) : name
  if (ip !== 'localhost' && (!isIP(ip) || !isPrivatePeer(ip))) return null
  try { return new URL(`https://${value}`).origin } catch { return null }
}

/* ── Origin 头 ─────────────────────────────────────────────── */

/**
 * Origin 必须与 Host 同源，或者根本没有。
 *
 * 缺失要放行：导航、部分同源 GET 和原生脚本可以没有这个头。
 * 显式空值与字符串 null 不等于缺失；不透明来源不是同源。
 *
 * 真正要挡的是「有 Origin 且指向别处」——那是跨站发来的。
 */
export function originAllowed(origin: string | undefined, host: string | undefined): boolean {
  const target = authorityOrigin(host)
  if (target === null) return false
  if (origin === undefined) return true
  // 序列化 Origin 只有协议和 authority，没有凭据、路径、查询或片段。
  const match = /^https:\/\/([^/?#\\@\s]+)$/i.exec(origin)
  return !!match && authorityOrigin(match[1]) === target
}
