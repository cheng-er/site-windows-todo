/* 目验远程访问 —— 用真实打包产物起一个远程服务器
 *
 *   node --experimental-strip-types build/preview-remote.ts
 *
 * **用临时库，不碰任何真数据。** 目的是在浏览器里看登录页、
 * 看远程 transport 与 SSE 真的通。跑完 Ctrl+C。
 *
 * 口令固定 `preview-12345678`，只在这个临时库里有效。
 */

import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../core/src/db.ts'
import { todayKey } from '../core/src/domain/date.ts'
import { ItemService } from '../core/src/service/items.ts'
import { FilterService } from '../core/src/service/filters.ts'
import { TemplateService } from '../core/src/service/templates.ts'
import { Rpc } from '../core/src/rpc.ts'
import { RemoteServer } from '../core/src/remote/server.ts'
import { saveRemote } from '../core/src/remote/settings.ts'
import { hashPassword } from '../core/src/remote/session.ts'

const PW = 'preview-12345678'
const PORT = 8443
const WEB = join(process.cwd(), 'dist', 'renderer')

if (!existsSync(join(WEB, 'index.html'))) {
  console.error(`没有打包产物：${WEB}\n先跑 npm run build`)
  process.exit(2)
}

const dir = mkdtempSync(join(tmpdir(), 'remote-preview-'))
const db = openDb(join(dir, 'data.db'))
db.exec(readFileSync(join(process.cwd(), 'core', 'schema', '001-init.sql'), 'utf8'))

let n = 0
const clock = { nowMs: () => Date.now(), today: () => todayKey(Date.now()) }
const ids = {
  item: () => `pv-${Date.now().toString(36)}-${(n++).toString(36)}`,
  batch: () => `b-${(n++).toString(36)}`,
  timeline: () => `t-${(n++).toString(36)}`,
}
const svc = new ItemService({ db, clock, ids })
const filters = new FilterService(db, () => `f-${n++}`)
const templates = new TemplateService(db, () => `tpl-${n++}`)

for (const [type, text] of [
  ['SITE_ISSUE', '目验用：模板拼缝漏浆'],
  ['WORK_TASK', '目验用：交底签字'],
  ['WORK_NOTE', '目验用：监理巡场记录'],
] as const) svc.create({ type, text })

const rpc = new Rpc({ items: svc, filters, templates, sync: null, saveFile: null, remote: null },
  rev => srv.broadcast(rev))

const srv = new RemoteServer({
  db, rpc: () => rpc, webRoot: WEB, stateDir: dir,
})

saveRemote(db, { enabled: true, port: PORT, passwordHash: await hashPassword(PW) })
await srv.start(PORT)

const st = srv.status
console.log(`\n远程预览已启动（临时库 ${dir}）`)
console.log(`口令：${PW}`)
for (const u of [`https://127.0.0.1:${PORT}/`, ...st.urls]) console.log(`  ${u}`)
console.log(`指纹：${st.fingerprint.slice(0, 23)}…\n浏览器会报「不安全」——自签证书，点继续。\nCtrl+C 结束。`)
