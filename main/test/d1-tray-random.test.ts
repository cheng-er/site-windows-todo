// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { openDb, type Db } from '@core/db.ts'
import { inDayTodo, type DayItem } from '@core/domain/day-pools.ts'
import { todayKey } from '@core/domain/date.ts'
import { AppTray, dayPoolCounts } from '../src/tray.ts'
const h = vi.hoisted(() => {
  let labels: string[] = []
  class Image { addRepresentation() {} isEmpty() { return false } getScaleFactors() { return [1,2] } setTemplateImage() {} }
  class Tray { setImage() {} setToolTip() {} on() {} destroy() {} setContextMenu(menu: {label?:string}[]) { labels = menu.map(x => x.label ?? '') } }
  return { Image, Tray, build: (menu: { label?: string }[]) => { labels = menu.map(x => x.label ?? ''); return menu }, labels: () => labels }
})
vi.mock('electron', () => ({ app: { isPackaged: false }, Tray: h.Tray,
  Menu: { buildFromTemplate: h.build }, nativeTheme: { on() {}, off() {} },
  nativeImage: { createEmpty: () => new h.Image() } }))
const dbs: Db[] = []
const trays: AppTray[] = []
afterEach(() => { trays.forEach(t => t.destroy()); dbs.forEach(db => db.close()); trays.length=0; dbs.length=0; vi.restoreAllMocks() })
const newDb = () => { const db=openDb(':memory:'); db.exec(readFileSync(new URL('../../core/schema/001-init.sql', import.meta.url),'utf8')); dbs.push(db); return db }
function oldCounts(db: Db, t: string) {
  const rows=db.all<DayItem>('SELECT canonical_type AS type,canonical_status AS status,my_day_date AS myDayDate,due_at AS dueAt FROM items')
  return {today:rows.filter(x=>inDayTodo(x,t,t)).length,overdue:rows.filter(x=>inDayTodo(x,t,t)&&!!x.dueAt&&x.dueAt<t).length}
}
const sql='INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,due_at,my_day_date,repeat_rule,archived) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)'

test('独立固定种子随机 6000 条，12 个今天值，逐条及汇总新旧对拍',()=>{
  const db=newDb()
  let seed=0x143d1
  const rnd=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296}
  const pick=<T,>(xs:T[])=>xs[Math.floor(rnd()*xs.length)]!
  const dates=[null,'','2024-02-28','2024-02-29','2024-03-01','2026-09-29','2026-09-30','2026-10-01','2026-12-31','2027-01-01']
  const days=['2024-02-27','2024-02-28','2024-02-29','2024-03-01','2026-09-28','2026-09-29','2026-09-30','2026-10-01','2026-10-02','2026-12-30','2026-12-31','2027-01-01']
  db.tx(()=>{for(let i=0;i<6000;i++){
    const type=pick(['WORK_TASK','WORK_NOTE','SITE_ISSUE']),status=pick(['OPEN','FOLLOW_UP','DONE'])
    const domain=type==='SITE_ISSUE'?'work':pick(['work','daily'])
    db.run(sql,`random-${i}`,type,status,'同名重复事项','2026-09-30',1,1,1,domain,pick(dates),pick(dates),pick([null,'{"kind":"daily"}','{"kind":"weekly"}','{"kind":"monthly"}']),pick([0,1]))
  }})
  const results=days.map(t=>{
    const mismatches=db.all<{id:string,type:string,status:string,myDayDate:string|null,dueAt:string|null,sqlToday:number,sqlOverdue:number}>(
      `SELECT id,canonical_type AS type,canonical_status AS status,my_day_date AS myDayDate,due_at AS dueAt,
       CASE WHEN canonical_type <> 'WORK_NOTE' AND canonical_status <> 'DONE' AND (my_day_date = ?1 OR (due_at <> '' AND due_at <= ?1)) THEN 1 ELSE 0 END AS sqlToday,
       CASE WHEN canonical_type <> 'WORK_NOTE' AND canonical_status <> 'DONE' AND (my_day_date = ?1 OR (due_at <> '' AND due_at <= ?1)) AND due_at <> '' AND due_at < ?1 THEN 1 ELSE 0 END AS sqlOverdue FROM items`,t)
      .filter(x=>x.sqlToday!==Number(inDayTodo(x,t,t)) || x.sqlOverdue!==Number(inDayTodo(x,t,t)&&!!x.dueAt&&x.dueAt<t))
    expect(mismatches).toEqual([])
    const newer=dayPoolCounts(db,t),older=oldCounts(db,t)
    expect(newer).toEqual(older)
    return {todayKey:t,newer,older,perRowMismatches:mismatches.length}
  })
  expect(results).toHaveLength(12)
  console.log('[独立随机对拍]',JSON.stringify({rows:6000,days:12,rowChecks:72000,mismatches:0,results}))
})

test('真实 AppTray 调用：+08:00 午夜前后 1ms、跨月/跨年/闰日；重复规则不展开、不去重',()=>{
  const db=newDb()
  const days=['2024-02-28','2024-02-29','2024-03-01','2026-09-30','2026-10-01','2026-12-31','2027-01-01']
  db.tx(()=>{days.forEach((day,i)=>{
    db.run(sql,`plan-${i}`,'WORK_TASK','OPEN','重复标题',day,1,1,1,'daily',null,day,'{"kind":"daily"}',0)
    db.run(sql,`due-${i}`,'WORK_TASK','FOLLOW_UP','重复标题',day,1,1,1,'work',day,null,'{"kind":"weekly"}',1)
    db.run(sql,`done-${i}`,'WORK_TASK','DONE','重复标题',day,1,1,1,'daily',day,day,'{"kind":"monthly"}',0)
  })})
  const instants=['2024-02-28T15:59:59.999Z','2024-02-28T16:00:00.000Z','2024-02-29T15:59:59.999Z','2024-02-29T16:00:00.000Z','2026-09-30T15:59:59.999Z','2026-09-30T16:00:00.000Z','2026-12-31T15:59:59.999Z','2026-12-31T16:00:00.000Z']
  const now=vi.spyOn(Date,'now')
  for(const instant of instants){
    now.mockReturnValue(Date.parse(instant))
    const day=todayKey(Date.now()),expected=oldCounts(db,day)
    expect(dayPoolCounts(db,day)).toEqual(expected)
    const tray=new AppTray({db,getWindow:()=>undefined,showWindow(){},syncNow(){},quit(){},taskbarTone:{readSync:()=> 'light',read:async()=> 'light',debounceMs:300}})
    trays.push(tray);tray.create()
    expect(h.labels()).toContain(`今天 ${expected.today}${expected.overdue ? ` · 已逾期 ${expected.overdue}` : ''}`)
    tray.destroy();trays.pop()
    console.log('[业务日边界]',JSON.stringify({instant,day,expected}))
  }
})
