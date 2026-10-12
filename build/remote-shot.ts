/* 远程界面目验 —— 用 Electron 自己当浏览器，因为别的浏览器不肯收自签证书
 *
 *   npm run remote:shot
 *
 * ## 为什么要专门写这个
 *
 * 远程那条链路（`isRemotePage()` → `checkSession()` → 登录页 → `login()` →
 * `createHttpTransport()` → 走 HTTP 的 `items.list` → SSE）**服务端每个端点都测过**，
 * 但「页面在浏览器里长得对不对、登进去之后数据真的出来没有」一直没验过——
 * 内置浏览器不接受自签证书，点不了「继续」。
 *
 * Electron 能用 `setCertificateVerifyProc` **只对这一个 host 放行这一张证书**，
 * 于是可以真的把页面渲染出来、真的输口令、真的截图。
 *
 * **全程临时库，不碰任何真数据。**
 */

import { app, BrowserWindow, session } from 'electron'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '@core/db.ts'
import { todayKey } from '@core/domain/date.ts'
import { ItemService } from '@core/service/items.ts'
import { FilterService } from '@core/service/filters.ts'
import { TemplateService } from '@core/service/templates.ts'
import { Rpc } from '@core/rpc.ts'
import { RemoteServer } from '@core/remote/server.ts'
import { saveRemote } from '@core/remote/settings.ts'
import { hashPassword } from '@core/remote/session.ts'
import initSql from '../core/schema/001-init.sql'

const PW = 'remote-shot-12345678'
const PORT = 8443
const HOST = '127.0.0.1'

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function run(): Promise<number> {
  /* 用 cwd 不用 `app.getAppPath()`：这个脚本是从 `dist/` 里被 electron 拉起的，
   * getAppPath 会给到 `dist/`，再拼一次就成了 `dist/dist/renderer`。 */
  const web = join(process.cwd(), 'dist', 'renderer')
  if (!existsSync(join(web, 'index.html'))) {
    console.error(`没有打包产物：${web}\n先跑 npm run build`)
    return 2
  }

  const dir = mkdtempSync(join(tmpdir(), 'remote-shot-'))
  const shots = join(process.cwd(), 'release', '远程截图')
  const db = openDb(join(dir, 'data.db'))
  db.exec(initSql)

  let n = 0
  const svc = new ItemService({
    db,
    clock: { nowMs: () => Date.now(), today: () => todayKey(Date.now()) },
    ids: {
      item: () => `pv-${(n++).toString(36)}`,
      batch: () => `b-${(n++).toString(36)}`,
      timeline: () => `t-${(n++).toString(36)}`,
    },
  })
  for (const [type, text] of [
    ['SITE_ISSUE', '目验用：模板拼缝漏浆，已取证'],
    ['WORK_TASK', '目验用：交底签字'],
    ['WORK_NOTE', '目验用：监理巡场记录'],
  ] as const) svc.create({ type, text })

  const rpc = new Rpc({
    items: svc,
    filters: new FilterService(db, () => `f-${n++}`),
    templates: new TemplateService(db, () => `tpl-${n++}`),
    sync: null, saveFile: null, remote: null,
  }, rev => srv.broadcast(rev))

  const srv = new RemoteServer({ db, rpc: () => rpc, webRoot: web, stateDir: dir })
  saveRemote(db, { enabled: true, port: PORT, passwordHash: await hashPassword(PW) })
  await srv.start(PORT)
  if (!srv.actualPort) { console.error('服务器没起来'); return 1 }

  /* **只对这一个 host 放行。** 不是全局关掉证书校验——
   * 那样这个脚本就不能证明「证书确实是我们那一张」了。 */
  const wantPem = srv.certPem.replace(/\s+/g, '')
  session.defaultSession.setCertificateVerifyProc((req, cb) => {
    /* **比 PEM 不比指纹**：指纹的字符串格式各家不一样——
     * Electron 给的是 `sha256/BASE64`，我们自己算的是冒号分隔十六进制。
     * 第一版就栽在这儿，表现是 `ERR_FAILED`，看着像服务器没起来。 */
    const ours = req.hostname === HOST
      && req.certificate.data.replace(/\s+/g, '') === wantPem
    cb(ours ? 0 : -2)          // 0 = 通过；-2 = 拒
  })

  const win = new BrowserWindow({
    width: 1280, height: 820, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })

  const shot = async (name: string): Promise<void> => {
    const img = await win.webContents.capturePage()
    const p = join(shots, `${name}.png`)
    writeFileSync(p, img.toPNG())
    console.log(`  截图 ${p}`)
  }
  const js = async <T>(expr: string): Promise<T> =>
    await win.webContents.executeJavaScript(expr) as T

  const results: string[] = []
  try {
    require('node:fs').mkdirSync(shots, { recursive: true })
    await win.loadURL(`https://${HOST}:${PORT}/`)
    await wait(1200)

    // ── 1. 登录页 ──
    const label = await js<string>(`document.querySelector('input[type=password]')?.getAttribute('aria-label') ?? '(没有)'`)
    const heading = await js<string>(`document.querySelector('h1')?.textContent ?? '(没有)'`)
    results.push(`登录页：标题「${heading}」· 口令框「${label}」`
      + ` —— ${label === '访问口令' ? '✓' : '✗ 没渲染出登录页'}`)
    await shot('1-登录页')

    // ── 2. 输错口令 ──
    await js(`(() => { const i = document.querySelector('input[type=password]');
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(i, '错的口令'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    await wait(200)
    await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('进入'))?.click()`)
    await wait(1500)
    const err = await js<string>(`document.querySelector('[role=alert]')?.textContent ?? ''`)
    results.push(`错口令：提示「${err}」 —— ${err.includes('口令') || err.includes('等') ? '✓ 挡住了' : '✗ 没挡住'}`)
    await shot('2-口令错')

    // ── 3. 正确口令 ──
    // 上一步失败已经进退避，等它过去
    await wait(1200)
    await js(`(() => { const i = document.querySelector('input[type=password]');
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(i, ${JSON.stringify(PW)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`)
    await wait(200)
    await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('进入'))?.click()`)
    await wait(3000)

    const body = await js<string>(`document.body.innerText`)
    const loggedIn = !body.includes('访问口令')
    const hasData = body.includes('模板拼缝漏浆') || body.includes('交底签字')
    results.push(`登录后：离开登录页=${loggedIn} · 真实数据出现=${hasData}`
      + ` —— ${loggedIn && hasData ? '✓ 整条链路通（HTTP transport 真的在取数据）' : '✗ 没通'}`)
    await shot('3-登录后')

    // ── 4. SSE：本机改一条，远程页面该自己刷 ──
    if (loggedIn && hasData) {
      /* **必须走 `rpc.dispatch`，不能直接调 `svc.create`。**
       * 广播挂在 Rpc 的 onChange 上（写方法返回之后才触发，
       * 那时事务已经 commit —— §3.3 要求的顺序）。
       * 绕过 rpc 去写库，等于绕过广播：第一版就这么写的，
       * 结果报「广播没到」，而产品其实是好的。**测试骗人比 bug 更糟。** */
      rpc.dispatch('items.create',
        { type: 'WORK_TASK', text: '目验用：SSE 推过来的新条目' }, 'local', 'shot-sse')
      await wait(2500)
      const after = await js<string>(`document.body.innerText`)
      const pushed = after.includes('SSE 推过来的新条目')
      results.push(`SSE：本机新建后远程自己刷出来=${pushed} —— ${pushed ? '✓' : '✗ 广播没到'}`)
      await shot('4-SSE推送后')
    }
  } catch (e) {
    results.push(`✗ 出错：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    console.log('\n══ 远程界面目验 ══')
    for (const r of results) console.log('  ' + r)
    console.log('══ 完 ══\n')
    win.destroy()
    await srv.stop()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return results.every(r => !r.includes('✗')) ? 0 : 1
}

void app.whenReady().then(async () => {
  const code = await run()
  app.exit(code)
})
