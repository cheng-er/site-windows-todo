/** Disposable fixture generator, bundled by perf-bench; never shipped. */
import { mkdirSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { openAppDb } from '../core/src/app-db.ts'
import { ItemService } from '../core/src/service/items.ts'
import { todayKey } from '../core/src/domain/date.ts'

export function seed(dir: string, count: number, widget: boolean) {
  mkdirSync(dir, { recursive: true })
  const { db } = openAppDb(join(dir, 'data.db'))
  const day = todayKey(Date.now())
  let serial = 0, now = Date.now() - 30 * 86400_000
  const svc = new ItemService({ db, clock: { nowMs: () => now++, today: () => day }, ids: {
    item: () => `perf-${serial++}`, timeline: () => `perf-tl-${serial++}`, batch: () => `perf-b-${serial++}`,
  } })
  for (let i = 0; i < count; i++) {
    const type = i % 10 < 6 ? 'WORK_TASK' : i % 10 < 8 ? 'SITE_ISSUE' : 'WORK_NOTE'
    const date = new Date(`${day}T12:00:00`); date.setDate(date.getDate() + (i % 15) - 7)
    const it = svc.create({ type, text: `性能样本 ${i + 1} · ${type} · 巡检、跟进和验收`,
      ...(i % 2 === 0 && type !== 'WORK_NOTE' ? { dueAt: todayKey(date.getTime()) } : {}),
      ...(i % 3 === 0 && type !== 'WORK_NOTE' ? { myDayDate: day } : {}),
    }).item
    const patch = { priority: i % 4 === 0 ? 'high' as const : 'normal' as const,
      ...(i % 3 === 0 ? { tags: ['性能', `分组${i % 7}`] } : {}),
      ...(i % 4 === 0 && type !== 'WORK_NOTE' ? { steps: [{ id: `s-${i}-1`, text: '检查现场', done: true }, { id: `s-${i}-2`, text: '提交结果', done: false }] } : {}),
      ...(i % 5 === 0 ? { note: '这是隔离压测生成的备注。'.repeat(12) } : {}),
      ...(type === 'WORK_NOTE' ? { businessDate: todayKey(date.getTime()) } : {}),
    }
    if (Object.entries(patch).some(([key, value]) => JSON.stringify(it[key as keyof typeof it]) !== JSON.stringify(value))) svc.patch(it.id, patch)
    if (i % 7 === 1 && type !== 'SITE_ISSUE') svc.setDomain(it.id, 'daily')
    if (i % 3 === 1 && type !== 'WORK_NOTE') svc.toggleDone(it.id)
    // There is no public attachment-write service. Only this fixture field uses the core DB adapter.
    if (i % 10 === 0) db.run('UPDATE items SET photos = ? WHERE id = ?', JSON.stringify(['perf/fixture.png']), it.id)
  }
  db.run('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', 'widget_prefs',
    JSON.stringify({ open: widget, view: 'quad', domain: 'all', pinned: false, bounds: { x: 20, y: 20, width: 460, height: 660 } }))
  mkdirSync(join(dir, '照片', 'perf'), { recursive: true })
  writeFileSync(join(dir, '照片', 'perf', 'fixture.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1cAAAAASUVORK5CYII=', 'base64'))
  const fixture = {
    count, widget, day,
    stampRepairMarked: !!db.get("SELECT 1 FROM meta WHERE k='p144_stamp_repair_r2'"),
    statuses: db.all('SELECT canonical_type AS type, canonical_status AS status, COUNT(*) AS count FROM items GROUP BY 1,2'),
    timeline: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM timeline')!.n,
    editLog: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM edit_log')!.n,
    photos: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM items WHERE photos <> '[]'")!.n,
  }
  db.close()
  writeFileSync(join(dir, 'ui-state.json'), JSON.stringify({ version: 1, window: { width: 1440, height: 900, maximized: false },
    prefs: { page: 'myday', view: 'all', domain: 'all', mydayView: 'list', startCardDismissed: true } }))
  return { ...fixture, databaseBytes: statSync(join(dir, 'data.db')).size }
}
