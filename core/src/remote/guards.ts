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

  const p = ip.split('.')
  if (p.length !== 4) return false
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

/** `::ffff:192.168.1.5` → `192.168.1.5`；其余原样返回。 */
export function normalizeIp(addr: string | undefined): string {
  if (!addr) return ''
  const s = addr.trim()
  return s.toLowerCase().startsWith('::ffff:') ? s.slice(7) : s
}

/* ── Host 头 ───────────────────────────────────────────────── */

/**
 * Host 头白名单。**只收 IP 字面量，不收任何域名。**
 *
 * 挡的是 DNS rebinding：一个公网网页把自己的域名解析到 `192.168.x.x`，
 * 浏览器就替攻击者向这台机器发请求。那种请求的 Host 是攻击者的域名，
 * 而浏览器的 Host 来自 URL、页面伪造不了——所以按 Host 挡得住。
 *
 * **但它不是主闸。** 强制 HTTPS 之后 rebinding 已经死在 TLS 握手上
 * （攻击者域名对不上我们的自签证书）。这一条的残余价值只剩
 * 「万一将来开了 HTTP 模式」。五行代码，留着不亏——但别把它当唯一防线。
 *
 * 对**非浏览器**攻击者它完全无效：那种攻击者自己就能设 Host 头。
 *
 * 所以判得**宽**：任何私网 IP 字面量 ＋ localhost 都收。
 * 精确匹配某一个 IP 会在换网络之后把用户自己关在外面，
 * 而它的安全收益≈0，不值得那个支持成本。
 */
export function hostAllowed(host: string | undefined): boolean {
  if (!host) return false
  const h = stripPort(host.trim().toLowerCase())
  if (h === 'localhost') return true
  return isPrivatePeer(h)
}

/** 去掉端口。IPv6 字面量在 Host 头里写作 `[::1]:8443`。 */
function stripPort(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return end < 0 ? host : host.slice(1, end)
  }
  const i = host.lastIndexOf(':')
  return i > 0 && !host.slice(i + 1).includes(':') ? host.slice(0, i) : host
}

/* ── Origin 头 ─────────────────────────────────────────────── */

/**
 * Origin 必须与 Host 同源，或者根本没有。
 *
 * **「没有」要放行**：同源的 GET 导航、`EventSource`、以及很多正常请求
 * 都不带 Origin。拒掉的话页面自己就打不开了。
 *
 * 真正要挡的是「有 Origin 且指向别处」——那是跨站发来的。
 */
export function originAllowed(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || origin === 'null') return true
  if (!host) return false
  try {
    const u = new URL(origin)
    return u.host.toLowerCase() === host.trim().toLowerCase()
  } catch {
    // Origin 解不开就是畸形的，拒
    return false
  }
}
