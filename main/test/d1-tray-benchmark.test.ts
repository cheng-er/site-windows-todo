// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { openDb, type Db } from '@core/db.ts'
import { inDayTodo, type DayItem } from '@core/domain/day-pools.ts'
import { dayPoolCounts } from '../src/tray.ts'
vi.mock('electron',()=>({app:{isPackaged:false},Tray:class{setImage(){}},Menu:{buildFromTemplate:(x:unknown)=>x},nativeTheme:{on(){},off(){}},nativeImage:{createEmpty:()=>({})}}))
function oldCounts(db: Db,t:string){const rows=db.all<DayItem>('SELECT canonical_type AS type,canonical_status AS status,my_day_date AS myDayDate,due_at AS dueAt FROM items');return {today:rows.filter(x=>inDayTodo(x,t,t)).length,overdue:rows.filter(x=>inDayTodo(x,t,t)&&!!x.dueAt&&x.dueAt<t).length}}
function measure(fn: () => unknown) {
  const samples: number[] = []
  let result: unknown
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    result = fn()
    samples.push(performance.now() - start)
  }
  const sorted = samples.toSorted((a, b) => a - b)
  return { result, samplesMs: samples, medianMs: sorted[2], worstMs: sorted[4] }
}
test('独立 50000 条计时，记录建库和各次查询；只测数据层',()=>{
  const db=openDb(':memory:')
  try{
    db.exec(readFileSync(new URL('../../core/schema/001-init.sql',import.meta.url),'utf8'))
    let seed=0xc0143d1
    const rnd=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296}
    const pick=<T,>(xs:T[])=>xs[Math.floor(rnd()*xs.length)]!
    const dates=[null,'','2026-09-20','2026-09-29','2026-09-30','2026-10-01','2026-10-05']
    const start=performance.now()
    db.tx(()=>{for(let i=0;i<50000;i++){
      const type=pick(['WORK_TASK','WORK_TASK','SITE_ISSUE','WORK_NOTE'])
      db.run('INSERT INTO items(id,canonical_type,canonical_status,text,business_date,created_at_ms,updated_at_ms,status_updated_at_ms,domain,due_at,my_day_date,repeat_rule) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',`bench-${i}`,type,pick(['OPEN','FOLLOW_UP','DONE']),'同名事项','2026-09-30',1,1,1,type==='SITE_ISSUE'?'work':pick(['work','daily']),pick(dates),pick(dates),i%3?'{}':'{"kind":"daily"}')
    }})
    const seedMs=performance.now()-start
    const older=measure(()=>oldCounts(db,'2026-09-30')),newer=measure(()=>dayPoolCounts(db,'2026-09-30'))
    expect(newer.result).toEqual(older.result)
    console.log('[D1 50000 benchmark]',JSON.stringify({seed:'0xc0143d1',rows:50000,seedMs,older,newer,totalMeasuredMs:performance.now()-start}))
  }finally{db.close()}
},60000)
