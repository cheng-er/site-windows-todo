/* 随手记小窗的纯逻辑（P1 批次 7）
 *
 * 固定业务日期（跨月、跨年都试），不依赖今天：
 *   · 默认归属三种设置 + 主窗口在「全部」时交给识别模块（side='all'）；
 *   · 识别结果 → 草稿行：拿不准的字段带原因；问题锁在工程；
 *   · 改字段：改了就不再算「拿不准」；类型改成问题 → 锁工程、分类用识别出的；
 *     改安排日时按日子算的提醒跟着换日、钟点不变，自己设的提醒不动并提示一句；
 *   · 草稿行 → items.createDrafts 的参数：记录只带日期，其余带安排日/截止/提醒；
 *   · 录制：按键 → 组合键写法；
 *   · 存盘/恢复：坏数据不炸，回空。
 */
import { describe, expect, test } from 'vitest'
import {
  comboFromKey, draftKey, editRow, newBatchId, initialSide, recognize, restoreState, retype, serializeState, toDraftInput,
  type CaptureState,
} from '../src/capture/logic'
import { businessDateTimeParts, parseReminderInstant } from '@core/domain/date.ts'

/** 2026-09-29 周二 10:00（+08:00） */
const NOW = Date.parse('2026-09-29T10:00:00+08:00')
const parts = (iso: string | null) => (iso ? businessDateTimeParts(parseReminderInstant(iso)!) : null)

describe('默认记到', () => {
  test('跟着主窗口：主窗口在哪边就记哪边；在「全部」时交给识别模块', () => {
    expect(initialSide('follow', 'work')).toBe('work')
    expect(initialSide('follow', 'daily')).toBe('daily')
    expect(initialSide('follow', 'all')).toBe('all')
    expect(initialSide('follow', undefined)).toBe('work')
  })
  test('固定工程 / 日常：不看主窗口', () => {
    expect(initialSide('work', 'daily')).toBe('work')
    expect(initialSide('daily', 'all')).toBe('daily')
  })
})

describe('识别 → 草稿行', () => {
  test('一句话：安排日、提醒、归属都出来，标题去掉时间词', () => {
    const rows = recognize('明天下午三点给监理回电话', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    expect(rows).toHaveLength(1)
    const r = rows[0]!
    expect(r.title).toBe('给监理回电话')
    expect(r.type).toBe('WORK_TASK')
    expect(r.domain).toBe('work')
    expect(r.planDate).toBe('2026-09-30')
    expect(parts(r.remindAt)).toEqual({ date: '2026-09-30', hour: 15, minute: 0 })
    expect(r.remindBy).toBe('rule')
    expect(r.checked).toBe(true)
  })

  test('side 跟着传：日常', () => {
    const r = recognize('周五前交电费', { side: 'daily', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(r.domain).toBe('daily')
    expect(r.dueAt).toBe('2026-10-02')
  })

  test('主窗口在「全部」：识别模块判断，拿不准的带原因', () => {
    const r = recognize('明天买菜', { side: 'all', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(r.domain).toBe('daily')
    const u = recognize('明天把这个弄一下', { side: 'all', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(u.domain).toBe('work')
    expect(u.why.domain).toMatch(/看不出/)
  })

  test('问题一律归工程：即使选了日常', () => {
    const r = recognize('三楼卫生间渗水', { side: 'daily', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(r.type).toBe('SITE_ISSUE')
    expect(r.domain).toBe('work')
    expect(r.domainLocked).toBe(true)
    expect(r.category).toBe('质量')
  })

  test('用户选过的类型识别不改（typeManual）', () => {
    const r = recognize('三楼卫生间渗水', { side: 'work', type: 'WORK_NOTE', typeManual: true }, NOW)[0]!
    expect(r.type).toBe('WORK_NOTE')
    expect(r.date).toBe('2026-09-29')
  })

  test('拿不准的字段带原因（“下午”没说几点）', () => {
    const r = recognize('后天下午提醒我约质监站验收', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(r.why.remind).toMatch(/没说几点/)
  })

  test('一次记多条：逐条列出、默认全勾', () => {
    const rows = recognize('王工：\n明天上午把闭水试验记录发我\n周五前报下周劳务人数',
      { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    expect(rows).toHaveLength(2)
    expect(rows.every(r => r.checked)).toBe(true)
  })

  test('跨年：12 月 31 日说“明天”是下一年 1 月 1 日', () => {
    const eve = Date.parse('2026-12-31T21:00:00+08:00')
    const r = recognize('明天上午十点开会', { side: 'work', type: 'WORK_TASK', typeManual: false }, eve)[0]!
    expect(r.planDate).toBe('2027-01-01')
    expect(parts(r.remindAt)).toEqual({ date: '2027-01-01', hour: 10, minute: 0 })
  })

  test('空白不识别', () => {
    expect(recognize('   ', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)).toEqual([])
  })
})

describe('改字段', () => {
  const base = () => recognize('明天下午三点给监理回电话', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)[0]!

  test('改安排日：按日子算的提醒跟着换日、钟点不变', () => {
    const r = editRow(base(), { field: 'plan', value: '2026-10-08' })
    expect(r.planDate).toBe('2026-10-08')
    expect(parts(r.remindAt)).toEqual({ date: '2026-10-08', hour: 15, minute: 0 })
    expect(r.remindStale).toBe(false)
  })

  test('自己设的提醒不动，旁边提示一句', () => {
    const own = editRow(base(), { field: 'remind', value: '2026-09-30 17:30:00' })
    expect(own.remindBy).toBe('user')
    const r = editRow(own, { field: 'plan', value: '2026-10-08' })
    expect(parts(r.remindAt)).toEqual({ date: '2026-09-30', hour: 17, minute: 30 })
    expect(r.remindStale).toBe(true)
  })

  test('清空安排日：提醒不动', () => {
    const r = editRow(base(), { field: 'plan', value: null })
    expect(r.planDate).toBeNull()
    expect(parts(r.remindAt)).toEqual({ date: '2026-09-30', hour: 15, minute: 0 })
  })

  test('改过的字段不再算拿不准', () => {
    const u = recognize('后天下午提醒我约质监站验收', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(u.why.remind).toBeTruthy()
    const r = editRow(u, { field: 'remind', value: '2026-10-01 14:30:00' })
    expect(r.why.remind).toBeUndefined()
  })

  test('归属：问题锁在工程，改不动', () => {
    const q = recognize('外架连墙件缺了两处', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(editRow(q, { field: 'domain', value: 'daily' }).domain).toBe('work')
    const t = base()
    expect(editRow(t, { field: 'domain', value: 'daily' }).domain).toBe('daily')
  })

  test('类型改成问题：锁工程、分类用识别出的；改回待办解锁', () => {
    const daily = recognize('明天给外架补连墙件', { side: 'daily', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(daily.domain).toBe('daily')
    const q = retype(daily, 'SITE_ISSUE', NOW)
    expect(q.type).toBe('SITE_ISSUE')
    expect(q.domain).toBe('work')
    expect(q.domainLocked).toBe(true)
    expect(q.category).toBe('安全')
    const back = retype(q, 'WORK_TASK', NOW)
    expect(back.domainLocked).toBe(false)
    expect(back.category).toBeUndefined()
  })

  test('类型改成记录：日期默认安排日（没有就今天）', () => {
    expect(retype(base(), 'WORK_NOTE', NOW).date).toBe('2026-09-30')
  })

  test('标题可改', () => {
    expect(editRow(base(), { field: 'title', value: '回监理电话' }).title).toBe('回监理电话')
  })
})

describe('草稿行 → 保存参数', () => {
  test('待办：类型、标题、归属、安排日、截止、提醒', () => {
    const r = recognize('明天下午三点给监理回电话，周五前', { side: 'daily', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    const d = toDraftInput(r)
    expect(d).toMatchObject({ type: 'WORK_TASK', domain: 'daily', planDate: '2026-09-30', dueAt: null })
    expect(parts(d.remindAt ?? null)).toEqual({ date: '2026-09-30', hour: 15, minute: 0 })
  })

  test('问题：带分类、归工程', () => {
    const r = recognize('三楼卫生间渗水', { side: 'daily', type: 'WORK_TASK', typeManual: false }, NOW)[0]!
    expect(toDraftInput(r)).toMatchObject({ type: 'SITE_ISSUE', category: '质量', domain: 'work' })
  })

  test('记录：只带日期，不带安排日/截止/提醒', () => {
    const r = recognize('明天下午三点开完了例会', { side: 'work', type: 'WORK_NOTE', typeManual: true }, NOW)[0]!
    const d = toDraftInput(r)
    expect(d).toEqual({ type: 'WORK_NOTE', text: r.title, domain: 'work', businessDate: '2026-09-30' })
  })
})

describe('录制：按键 → 组合键', () => {
  const k = (code: string, m: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>>) =>
    comboFromKey({ code, key: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...m })
  test('字母、数字、F 键、空格', () => {
    expect(k('KeyN', { ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+N')
    expect(k('Digit7', { altKey: true })).toBe('Alt+7')
    expect(k('F9', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+F9')
    expect(k('Space', { ctrlKey: true, altKey: true })).toBe('Ctrl+Alt+Space')
  })
  test('code 缺了（系统热键吞掉按下、只放过松开时实测如此）→ 按 key 认', () => {
    expect(k('', { ctrlKey: true, altKey: true, key: 'y' } as never)).toBe('Ctrl+Alt+Y')
    expect(k('', { ctrlKey: true, key: ' ' } as never)).toBe('Ctrl+Space')
    expect(k('', { altKey: true, key: 'F7' } as never)).toBe('Alt+F7')
    expect(k('', { altKey: true, key: 'Alt' } as never)).toBeNull()
  })
  test('只按了修饰键、或别的键 → 还没录完', () => {
    expect(k('ControlLeft', { ctrlKey: true })).toBeNull()
    expect(k('AltLeft', { altKey: true })).toBeNull()
    expect(k('Enter', { ctrlKey: true })).toBeNull()
  })
})

describe('存盘与恢复', () => {
  test('来回一趟不走样', () => {
    const rows = recognize('明天下午三点给监理回电话', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    const s: CaptureState = {
      text: '明天下午三点给监理回电话', type: 'WORK_TASK', typeManual: false,
      side: 'work', sideManual: true, phase: 'draft', rows, rowsFor: 'k', batchId: 'cb-1',
    }
    expect(restoreState(serializeState(s))).toEqual(s)
  })
  test('r1：输入阶段也能带着草稿存（返回修改后）；旧存盘没有 rowsFor → 空串，下次按 Enter 重新识别', () => {
    const rows = recognize('明天开会', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    const s: CaptureState = {
      text: '明天开会', type: 'WORK_TASK', typeManual: false, side: 'work', sideManual: false,
      phase: 'input', rows, rowsFor: draftKey({ text: '明天开会', side: 'work', type: 'WORK_TASK', typeManual: false }), batchId: 'cb-2',
    }
    expect(restoreState(serializeState(s))).toEqual(s)
    const legacy = JSON.parse(serializeState(s)) as Record<string, unknown>
    delete legacy['rowsFor']
    expect(restoreState(JSON.stringify(legacy))?.rowsFor).toBe('')
  })
  test('draftKey：原话首尾空白不算变，边或类型变了算变', () => {
    const base = { text: '明天开会', side: 'work' as const, type: 'WORK_TASK' as const, typeManual: false }
    expect(draftKey({ ...base, text: ' 明天开会 ' })).toBe(draftKey(base))
    expect(draftKey({ ...base, side: 'daily' })).not.toBe(draftKey(base))
    expect(draftKey({ ...base, type: 'SITE_ISSUE', typeManual: true })).not.toBe(draftKey(base))
  })
  test('坏数据 → null，不炸', () => {
    for (const bad of [null, '', '{', '[]', '{"text":1}', '{"v":99}']) expect(restoreState(bad)).toBeNull()
  })
})

describe('r2 F1：批次 ID', () => {
  test('旧存盘有草稿却没批次 → 恢复时补一个；没草稿就是空串', () => {
    const rows = recognize('明天开会', { side: 'work', type: 'WORK_TASK', typeManual: false }, NOW)
    const legacy = JSON.stringify({ v: 1, text: '明天开会', type: 'WORK_TASK', typeManual: false, side: 'work', sideManual: false, phase: 'draft', rows })
    expect(restoreState(legacy)?.batchId).toMatch(/^cb-.+/)
    const empty = JSON.stringify({ v: 1, text: 'x', type: 'WORK_TASK', typeManual: false, side: 'work', sideManual: false, phase: 'input', rows: [] })
    expect(restoreState(empty)?.batchId).toBe('')
  })
  test('每次生成的都不一样，长度在 64 以内', () => {
    const a = newBatchId(), b = newBatchId()
    expect(a).not.toBe(b)
    expect(a.length).toBeLessThanOrEqual(64)
  })
})
