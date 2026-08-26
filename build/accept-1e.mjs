/* 阶段 1e 出口验收
 *
 *   npm run accept
 *
 * 验 `设计\01-架构` §5.2 那一条：
 *   打开应用，左栏 问题 4 · 待办 0 · 记录 6 · 全部 10 · 已闭环 86；
 *   点进去是真数据；改一条能落库、重启还在。
 *   **必须在 packaged app 上验**，且用每次重新复制的验收库。
 *
 * 三条设计上的讲究：
 *
 * 1. **每次重新复制验收库。** 不复制的话，前一次跑留下的写操作会改变计数，
 *    下一次判「4 ≠ 3」失败，然后去查一个不存在的 bug。文档专门点了这条。
 *
 * 2. **不碰生产库。** 用 Electron 原生的 `--user-data-dir` 把整个数据目录切走。
 *    数据库路径仍然是 `<userData>\data.db` 派生的，§3.5「路径不给用户选」不破。
 *
 * 3. **重启用同一个验收目录、且不带 SELFTEST**，第二趟**纯读**。
 *    这样「还在」才是真的持久化，而不是同一次进程里的缓存。
 *
 *    第一版这里有个洞：截图和「点按钮」都挂在 SHOT 上，
 *    于是第二趟名为纯读、实则自己又改了一遍再改回来。
 *    那样即使持久化坏了也可能蒙混过关。现已拆成两个开关。
 *
 * 为什么是 .mjs 不是 .ps1：第一版写的 PowerShell，反引号被当转义符
 * 把内嵌 JS 拆了，而且 PS 5.1 按 ANSI 读脚本、中文全成乱码。
 * 用 Node 一次消掉编码和转义两类问题。
 */

import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const EXE = join(ROOT, 'release', 'win-unpacked', '工程记录.exe')
const SEED = join(ROOT, 'core', 'work', 'new.db')
const ACC = join(process.env['TEMP'] ?? '/tmp', 'gcjl-accept-1e')
const PROD = join(process.env['APPDATA'] ?? '', '工程记录', 'data.db')

let bad = 0
const pass = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`)
const fail = (m) => { bad++; console.log(`  \x1b[31m✗\x1b[0m ${m}`) }
const eq = (label, got, want) =>
  got === want ? pass(`${label}：${got}`) : fail(`${label}：期望 ${want}，实得 ${got}`)

if (!existsSync(EXE)) { console.error(`打包产物不存在，先跑 npm run pack：\n  ${EXE}`); process.exit(2) }
if (!existsSync(SEED)) { console.error(`验收库源不存在：${SEED}`); process.exit(2) }

console.log('\n══ 阶段 1e 出口验收 ══')
console.log(`  打包产物  ${EXE}`)
console.log(`  验收目录  ${ACC}（每次重建）\n`)

rmSync(ACC, { recursive: true, force: true })
mkdirSync(ACC, { recursive: true })
cpSync(SEED, join(ACC, 'data.db'))
/* 照片协议 smoke 只用验收目录里的 1×1 PNG；不读生产照片，也不连云盘。 */
const smokePhoto = join(ACC, '照片', '2026-08-13', '原图', 'sj-1', '01.png')
mkdirSync(dirname(smokePhoto), { recursive: true })
writeFileSync(smokePhoto, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
))

/** 跑一次打包产物，等它写完自检报告再关掉。 */
function runApp(env, label) {
  return new Promise((done) => {
    console.log(`  → 启动（${label}）`)
    const child = spawn(EXE, [`--user-data-dir=${ACC}`], {
      stdio: 'inherit',
      env: {
        // 剥掉 PATH：逼近「没装过开发工具的机器」
        PATH: `${process.env['SystemRoot']}\\system32;${process.env['SystemRoot']}`,
        SystemRoot: process.env['SystemRoot'],
        APPDATA: process.env['APPDATA'],
        LOCALAPPDATA: process.env['LOCALAPPDATA'],
        TEMP: process.env['TEMP'], TMP: process.env['TMP'],
        USERPROFILE: process.env['USERPROFILE'],
        ...env,
      },
    })
    // 自检 + 冒烟跑完需要点时间；到点就关，报告已经落盘了
    setTimeout(() => {
      try { child.kill() } catch { /* 已经退了 */ }
      setTimeout(done, 1500)
    }, env['SHOT'] ? 22_000 : 12_000)
  })
}

const q = (dbPath, sql) => {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}
const one = (dbPath, sql) => q(dbPath, sql)[0]
const accDb = join(ACC, 'data.db')
const report = () => JSON.parse(readFileSync(join(ACC, 'startup-check.json'), 'utf8'))

/* ── 第一趟：读 ＋ 改一条，**不还原** ───────────────────────── */
await runApp({ SHOT: '1', SELFTEST: '1', KEEP: '1' }, '第一趟：读 ＋ 改一条')

const r1 = report()
console.log('')
if (r1.ok) pass(`启动自检全过（${r1.checks.length} 项，packaged=${r1.env.packaged}）`)
else fail(`启动自检有失败：${r1.checks.filter(c => !c.ok).map(c => c.name).join(', ')}`)

const ipc1 = r1.checks.find(c => c.name.startsWith('IPC 往返'))
if (ipc1?.detail?.includes('问题 4') && ipc1.detail.includes('待办 0')
  && ipc1.detail.includes('记录 6') && ipc1.detail.includes('全部 10')
  && ipc1.detail.includes('已闭环 86')) {
  pass(`左栏起始计数正确：${ipc1.detail}`)
} else {
  fail(`左栏起始计数不对：${ipc1?.detail ?? '（没这条检查）'}`)
}

const c1 = one(accDb, "SELECT SUM(canonical_status<>'DONE') o FROM items WHERE canonical_type='SITE_ISSUE'")
eq('改动已落库（未闭环问题 4 → ?）', c1.o, 3)

const a1 = one(accDb, `SELECT (SELECT COUNT(*) FROM timeline) tl,
  (SELECT COUNT(*) FROM edit_log) el, (SELECT COUNT(*) FROM sync_outbox) ob`)
if (a1.tl > 198) pass(`时间线已追加（198 → ${a1.tl}）`)
else fail(`时间线没追加：${a1.tl}`)
if (a1.el > 17) pass(`审计已追加（17 → ${a1.el}）`)
else fail(`edit_log 没追加：${a1.el}`)
if (a1.ob > 0) pass(`发件箱已排队（${a1.ob} 条待上行）`)
else fail('outbox 是空的')

/* ── 第二趟：重启纯读，验「还在」──────────────────────────── */
console.log('')
await runApp({ SHOT: '1' }, '第二趟：重启纯读')

const c2 = one(accDb, "SELECT SUM(canonical_status<>'DONE') o FROM items WHERE canonical_type='SITE_ISSUE'")
console.log('')
eq('重启后改动仍在（未闭环问题）', c2.o, 3)

const r2 = report()
const ipc2 = r2.checks.find(c => c.name.startsWith('IPC 往返'))
console.log(`  · 重启后 IPC 读到：${ipc2?.detail}`)
if (ipc2?.detail?.includes('问题 3')) pass('左栏计数跟着改动走（问题 3）')
else fail(`左栏计数没跟上：${ipc2?.detail}`)

/* ── 生产库一根汗毛都没动 ─────────────────────────────────── */
if (existsSync(PROD)) {
  const t = ['items', 'timeline', 'edit_log', 'sync_outbox']
  const n = (p) => t.map(x => one(p, `SELECT COUNT(*) n FROM ${x}`).n).join('/')
  const got = n(PROD), want = n(SEED)
  if (got === want) pass(`生产库未被触碰（${got}）`)
  else fail(`生产库被改了：${got} ≠ 参照 ${want}`)
}

console.log('')
if (bad === 0) {
  console.log('\x1b[32m✓ 阶段 1e 出口验收通过\x1b[0m')
  console.log('  截图：' + join(ACC, 'shot-*.png'))
  console.log('')
} else {
  console.log(`\x1b[31m✗ ${bad} 项失败 —— 1e 不通过\x1b[0m\n`)
  process.exit(1)
}
