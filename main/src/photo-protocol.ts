/* 照片自定义协议 —— 让 renderer 能显示本地照片
 *
 * renderer 开着 `sandbox: true` ＋ `contextIsolation: true`，
 * 拿不到 `file://`，也不该拿到——那等于把整个磁盘开给页面。
 *
 * 所以注册一个自定义协议 `photo://`，**由 main 决定哪些路径能读**。
 *
 * ## 这是一个安全边界，不是便利层
 *
 * 页面里的一个 `<img src="photo://...">` 就是一次读文件请求。
 * 若不校验，一个 `photo://../../../Windows/System32/config/SAM` 就能把
 * 任意文件读进页面，再由页面发到任何地方。
 *
 * 校验**复用 `core/src/sync/photos.ts` 的同一份规则**——
 * 那份是「双端对称」的契约规则，这里再写一份就必然会漂。
 */

import { protocol, net } from 'electron'
import { pathToFileURL } from 'node:url'
import { join, resolve, sep } from 'node:path'
import { checkPhoto } from '@core/sync/photos.ts'

export const PHOTO_SCHEME = 'photo'

/** 必须在 app ready **之前**调。Electron 的硬要求。 */
export function registerPhotoScheme(): void {
  protocol.registerSchemesAsPrivileged([{
    scheme: PHOTO_SCHEME,
    privileges: {
      /* `standard: true` 让它按标准 URL 解析（有 host / path），
       * 不然 `photo://2026-08-13/原图/...` 会被当成 opaque 字符串。
       * `secure: true` 让页面能在 https/file 上下文里加载它。 */
      standard: true, secure: true, supportFetchAPI: true, bypassCSP: false,
    },
  }])
}

/**
 * @param root 照片根目录。所有解析出来的路径**必须落在它下面**。
 */
export function installPhotoProtocol(root: string): void {
  const rootAbs = resolve(root)

  protocol.handle(PHOTO_SCHEME, (request) => {
    const rel = decodeRelative(request.url)
    if (!rel) return new Response('bad path', { status: 400 })

    /* 第一道：契约的照片路径规则。
     * 这里不传 businessDate / recordId —— 那两个是**发送时**的约束
     * （create 事件要求记录目录等于 item_id）；读取时我们只有路径本身，
     * 能校验的是形态：4 段、第 2 段是「原图」、无相对段、无协议头。 */
    const check = checkPhoto(rel, dateOf(rel))
    if (!check.ok || !check.path) {
      return new Response(`rejected: ${check.reason}`, { status: 403 })
    }

    /* 第二道：**解析后必须仍在 root 之下**。
     *
     * 第一道已经拦了 `..`，但那是字符串层面的。
     * 符号链接、盘符前缀、Windows 的 8.3 短名都可能绕过字符串检查。
     * 用 resolve 之后比前缀，是唯一可靠的一道。 */
    const abs = resolve(join(rootAbs, check.path))
    if (abs !== rootAbs && !abs.startsWith(rootAbs + sep)) {
      return new Response('outside root', { status: 403 })
    }

    return net.fetch(pathToFileURL(abs).toString())
  })
}

/**
 * `photo://2026-08-13/原图/sj-1/a.jpg` → `2026-08-13/原图/sj-1/a.jpg`
 *
 * 注意 host 那一段：标准 URL 里 `photo://2026-08-13/x` 的 host 是 `2026-08-13`，
 * path 是 `/x`。要把两截拼回来。
 */
function decodeRelative(url: string): string | null {
  try {
    const u = new URL(url)
    const host = decodeURIComponent(u.hostname)
    const path = decodeURIComponent(u.pathname).replace(/^\/+/, '')
    const rel = host ? `${host}/${path}` : path
    return rel || null
  } catch {
    return null
  }
}

/** 从相对路径的第一段取业务日，用来喂给契约校验。 */
function dateOf(rel: string): string {
  const first = rel.split('/')[0] ?? ''
  return /^\d{4}-\d{2}-\d{2}$/.test(first) ? first : ''
}
