/* 桌面体验打磨验收 —— 合成数据种子
 *
 * 往一个**隔离的 userData 目录**写一份内容确定的演示库和本地测试照片，
 * 供前后截图与隔离 Electron 验收使用。只写显式给出的目录，不碰生产数据。
 *
 *   node build/seed-fixture.mjs <userData目录>
 *
 * 日期一律相对运行当天算（今天 / 明天 / 昨天），保证两次截图的分组一致；
 * 文字内容固定，不随机。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const userData = process.argv[2] ? resolve(process.argv[2]) : ''
if (!userData || userData === ROOT || userData.length < 8) {
  console.error('用法: node build/seed-fixture.mjs <隔离userData目录>')
  process.exit(1)
}

const { openAppDb } = await import('../core/src/open-app-db.ts')
const { ItemService } = await import('../core/src/service/items.ts')
const { FilterService } = await import('../core/src/service/filters.ts')
const { todayKey, businessReminderInstant } = await import('../core/src/domain/date.ts')

const initSql = readFileSync(join(ROOT, 'core', 'schema', '001-init.sql'), 'utf8')
const dbPath = join(userData, 'data.db')
mkdirSync(userData, { recursive: true })
const { db } = openAppDb(dbPath, initSql)

const t = todayKey(Date.now())
const d = (offset) => todayKey(Date.now() + offset * 86400_000)

let n = 0
const clock = { nowMs: () => Date.now() + n++, today: () => todayKey(Date.now()) }
const ids = {
  item: () => `fx-${String(++n).padStart(2, '0')}`,
  timeline: () => `tl-fx-${String(++n).padStart(2, '0')}`,
  batch: () => `b-fx-${String(++n).padStart(2, '0')}`,
}
const svc = new ItemService({ db, clock, ids })
const filters = new FilterService(db, () => `flt-${++n}`)

const mk = (input, patch) => {
  const r = svc.create(input)
  if (patch) {
    try { svc.patch(r.item.id, patch) }
    catch (e) { if (e?.code !== 'NO_CHANGE') throw e }
  }
  return r.item.id
}

/* ── 待办 ── */
mk(
  { type: 'WORK_TASK', text: '复核三层顶板混凝土浇筑记录', dueAt: t, myDayDate: t },
  {
    priority: 'high',
    remindAt: businessReminderInstant(d(1), 8, 0),
    steps: [
      { id: 's1', text: '核对强度报告', done: true },
      { id: 's2', text: '检查养护记录', done: false },
      { id: 's3', text: '更新台账', done: false },
    ],
    note: '浇筑方量以搅拌站小票为准，与施工日志核对后签字。',
  },
)
mk({ type: 'WORK_TASK', text: '整理本周安全检查整改通知单', dueAt: t })
mk({ type: 'WORK_TASK', text: '跟进塔吊维保到期', dueAt: d(-1) })
mk({ type: 'WORK_TASK', text: '打印下周进度计划并张贴到公示栏' })
mk(
  { type: 'WORK_TASK', text: '给监理报送隐蔽工程验收申请', dueAt: d(3) },
  { priority: 'high' },
)
mk(
  {
    type: 'WORK_TASK',
    text: '协调土建与安装交叉作业的工序交接——涉及二层走廊桥架、给排水管道与消防喷淋的标高复核、工序穿插顺序和现场签证确认',
    dueAt: d(1),
  },
  {
    note: '二层走廊净高要求 2.4m，桥架贴梁底敷设。\n给排水管道与桥架交叉处需要现场再量一次，\n消防喷淋支管要等桥架定位之后才能下料。\n签证资料周五前整理齐，交监理预审。',
  },
)
mk(
  { type: 'WORK_TASK', text: '每周一现场例会纪要', dueAt: d(((8 - new Date().getDay()) % 7) || 7) },
  { repeat: { kind: 'weekly' } },
)
const doneTask = mk({ type: 'WORK_TASK', text: '基坑支护验收签字', dueAt: d(-2) })
svc.toggleDone(doneTask)

/* ── 问题 ── */
mk({ type: 'SITE_ISSUE', text: '临边防护栏杆缺失（3号楼西侧）', category: '安全' }, { severity: 'high' })
mk(
  { type: 'SITE_ISSUE', text: '混凝土养护记录不全', category: '质量' },
  { note: '二区缺少 8 月 20 日之后的养护记录，已要求补齐。' },
)
const issueFollow = svc.list({ type: 'SITE_ISSUE' }).find(i => i.text.includes('养护记录'))
if (issueFollow) svc.setStatus(issueFollow.id, 'FOLLOW_UP')
mk({ type: 'SITE_ISSUE', text: '施工电梯超载报警频发', category: '安全' }, { severity: 'high' })
const doneIssue = mk({ type: 'SITE_ISSUE', text: '配电箱接地已整改', category: '安全' }, { severity: 'low' })
svc.toggleDone(doneIssue)

/* 带三张照片的问题 */
const photoItem = mk(
  { type: 'SITE_ISSUE', text: '屋面渗水痕迹（二层卫生间顶板）', category: '质量' },
  { severity: 'mid', note: '上周雨后出现水渍，晴天再复查一次并拍照对比。' },
)

/* ── 记录 ── */
mk({ type: 'WORK_NOTE', text: '监理例会：下周塔吊拆除时间安排，周五交拆除方案' })
mk({ type: 'WORK_NOTE', text: '材料到场：HRB400 螺纹钢筋两批，已验收入库' }, { businessDate: d(-1) })
mk({ type: 'WORK_NOTE', text: '收发文台账已更新至第 14 号' }, { businessDate: d(-2) })

/* ── 保存的筛选 ── */
filters.save({ name: '高优先级事项', filter: { priority: 'high' } })

/* ── 本地测试照片（纯色 PNG，不复制任何真实照片） ── */
function crc32(buf) {
  let table = crc32.table
  if (!table) {
    table = crc32.table = new Uint32Array(256).map((_, i) => {
      let c = i
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      return c >>> 0
    })
  }
  let c = 0xffffffff
  for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function solidPng(w, h, [r, g, b]) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8; ihdr[9] = 2
  const row = Buffer.alloc(1 + w * 3)
  for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b }
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const photoDir = join(userData, '照片', t, '原图', photoItem)
mkdirSync(photoDir, { recursive: true })
const colors = [[0x8a, 0x94, 0xa6], [0x6d, 0x8f, 0x7b], [0xa0, 0x7a, 0x5a]]
const refs = colors.map((c, i) => {
  const name = `0${i + 1}.png`
  writeFileSync(join(photoDir, name), solidPng(640, 480, c))
  return `${t}/原图/${photoItem}/${name}`
})
db.run('UPDATE items SET photos = ? WHERE id = ?', JSON.stringify(refs), photoItem)

const counts = svc.list({}).length
console.log(`种子完成: ${dbPath}`)
console.log(`  事项 ${counts} 条 · 照片 ${refs.length} 张 · 保存筛选 1 个`)
if (!existsSync(dbPath)) process.exit(1)
db.close()
