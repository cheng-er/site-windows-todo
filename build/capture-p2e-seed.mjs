// 会显示桌面窗口的集中驱动专用预置，本轮只写不跑。仅由 capture-p2e-drive.mjs 调用：在产品启动前，用产品自己的建库代码在隔离 userData 里建库，并写入本地假 AI 与专用快捷键。
// 不经界面、不连调试协议。只碰传入的隔离目录。
import { mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { dirname } from 'node:path'
import {markMorningShown,morningDue} from '../core/src/reminders.ts'
import {todayKey} from '../core/src/domain/date.ts'
import { META_CAPTURE_STATE } from '../core/src/types.ts'
import {openDb} from '../core/src/db.ts'

export const SEED_CAPTURE_TEXT = '测试原话 r7'

/** 与随手记 serializeState / restoreState 同一份 JSON 形状。 */
export function seedCaptureState(text = SEED_CAPTURE_TEXT) {
  return JSON.stringify({
    v: 1,
    text,
    type: 'WORK_TASK',
    typeManual: false,
    side: 'work',
    sideManual: false,
    phase: 'input',
    rows: [],
    rowsFor: '',
    batchId: '',
  })
}

export function readSeedCapture(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const o = JSON.parse(raw)
    if (!o || o.v !== 1 || typeof o.text !== 'string' || !o.text) return null
    return { text: o.text }
  } catch {
    return null
  }
}

export const REPLICA = resolve(dirname(fileURLToPath(import.meta.url)),'..')
export const SHOT_ACCEL = 'Ctrl+Alt+Shift+F9'

export function assertSeedBusinessDay(seed,nowMs=Date.now()) {
  if(seed.reminders?.businessDay!==todayKey(nowMs))throw Error('已跨业务日，必须重新生成隔离计划')
  if(seed.reminders.morningLast!==seed.reminders.businessDay||seed.reminders.morningDue!==false)throw Error('已提醒预置读回不符')
}

/** 产品和助手退出后、删隔离目录之前，只读统计，绝不迁移或建库。 */
export function readIsolatedItemCount(plan) {
  const part=relative(resolve(plan.dir),resolve(plan.dbPath))
  if(!part||part==='..'||part.startsWith(`..${sep}`)||isAbsolute(part)||!/agent-tmp[\\/]p2e[\\/]/i.test(plan.dir)||!existsSync(plan.dbPath))throw Error('只读统计路径不在已有隔离库')
  const db=openDb(plan.dbPath,{readonly:true})
  try{
    const count=db.get('SELECT count(*) AS n FROM items')?.n
    if(!Number.isSafeInteger(count)||count<0)throw Error('事项数统计失败')
    return count
  }finally{db.close()}
}

export async function seedIsolatedDb(plan, port) {
  const inside = p => { const r = relative(plan.dir, resolve(p)); return !!r && r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r) }
  if (!inside(plan.dbPath) || !/agent-tmp[\\/]p2e[\\/]/i.test(plan.dir)) throw Error('预置库路径不在隔离目录')
  if (existsSync(plan.dbPath)) throw Error('隔离库已存在，拒绝覆盖')
  mkdirSync(plan.userData, { recursive: true })
  const { openAppDb } = await import(pathToFileURL(join(REPLICA, 'core/src/open-app-db.ts')).href)
  const { db, fresh } = openAppDb(plan.dbPath, readFileSync(join(REPLICA, 'core/schema/001-init.sql'), 'utf8'))
  try {
    if (!fresh) throw Error('预置库不是新建的')
    const settings = {
      enabled: true,
      providers: [{ id: 'fixture', presetId: null, name: '本地截图假服务', format: 'openai', baseUrl: `http://127.0.0.1:${port}`, models: ['shot-model', 'text-model'] }],
      routes: { fast: { providerId: 'fixture', model: 'text-model' }, deep: null, vision: { providerId: 'fixture', model: 'shot-model' } },
      capabilities: {},
      content: { title: true, steps: true, note: true, timeline: true },
    }
    const put = (k, v) => db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v)
    put('ai_settings', JSON.stringify(settings))
    put('capture_shortcut', SHOT_ACCEL)
    const nowMs=Date.now()
    markMorningShown(db,nowMs)
    const reminders={businessDay:todayKey(nowMs),morningLast:db.get('SELECT v FROM meta WHERE k = ?','reminder_morning_last')?.v,morningDue:morningDue(db,nowMs)}
    assertSeedBusinessDay({reminders},nowMs)
    put(META_CAPTURE_STATE, seedCaptureState())
    const capture = readSeedCapture(db.get('SELECT v FROM meta WHERE k = ?', META_CAPTURE_STATE)?.v)
    if (!capture || capture.text !== SEED_CAPTURE_TEXT) throw Error('暂存预置读回不符')
    const back = db.get("SELECT v FROM meta WHERE k = 'ai_settings'")?.v, accel = db.get("SELECT v FROM meta WHERE k = 'capture_shortcut'")?.v
    const urls = JSON.stringify(JSON.parse(back)).match(/https?:\/\/[^"]+/g) ?? []
    if (accel !== SHOT_ACCEL || urls.length !== 1 || urls[0] !== `http://127.0.0.1:${port}`) throw Error('预置读回不符')
    return { dbPath: plan.dbPath, urls, accel, reminders, capture, itemCount:db.get('SELECT count(*) AS n FROM items').n, schema: db.get("SELECT v FROM meta WHERE k = 'schema_version'")?.v }
  } finally { db.close() }
}
