/* 假数据 + 场景生成。
 * 所有"极端数据"都从这里出，组件里不许再造数据。
 * 条数与类型分布照着生产库来（问题 51 / 待办 39 / 记录 6，照片 58/96）。 */

import type { Item, IssueCategory, Severity } from '../types'
import { addDays, today } from '../lib/date'
import { businessReminderInstant, todayKey } from '../lib/business-date'

export type Scenario = 'normal' | 'empty' | 'bulk' | 'longtext' | 'manyphotos'

export const SCENARIO_LABEL: Record<Scenario, string> = {
  normal: '正常',
  empty: '空',
  bulk: '500 条',
  longtext: '超长标题',
  manyphotos: '20 张照片',
}

let n = 0
const id = (p: string) => `${p}-${(n++).toString(36).padStart(3, '0')}`
const ms = (dayOffset: number) => Date.now() + dayOffset * 864e5

function mk(p: Partial<Item> & Pick<Item, 'type' | 'text'>): Item {
  const created = ms(p.businessDate ? 0 : -3)
  return {
    id: id(p.type === 'WORK_NOTE' ? 'record' : 'pc'),
    status: 'OPEN',
    createdBy: 'pc',
    businessDate: todayKey(created),
    createdAtMs: created,
    updatedAtMs: created,
    statusUpdatedAtMs: created,
    photos: [],
    tags: [],
    manualUrgent: false,
    domain: 'work',
    timeline: [{ id: id('t'), atMs: created, action: 'create', content: '创建' }],
    ...p,
  }
}

/** 照片用占位色，原型不引任何二进制资产 */
export const PHOTO_TINTS = ['a', 'b', 'c', 'd']
const photos = (k: number) => Array.from({ length: k }, (_, i) => `ph-${i}`)

function normal(): Item[] {
  const t = today()
  return [
    // ── 问题 ──
    mk({ type: 'SITE_ISSUE', text: '三层脚手架连墙件缺失，东侧 2 处', category: '安全', severity: 'high',
         dueAt: addDays(t, -3), priority: 'high', photos: photos(3), tags: ['东区'],
         note: '已口头通知架子班，明日复查。' }),
    mk({ type: 'SITE_ISSUE', text: 'B 区柱混凝土蜂窝，需凿除重浇', category: '质量', severity: 'mid',
         dueAt: addDays(t, 1), photos: photos(2) }),
    mk({ type: 'SITE_ISSUE', text: '塔吊司机证件复印件未上墙', category: '安全', severity: 'low' }),
    // 手机端会发 FOLLOW_UP 过来，界面必须显示得出、也改得动
    mk({ type: 'SITE_ISSUE', text: '南侧基坑积水，已通知抽排', category: '进度', severity: 'mid',
         status: 'FOLLOW_UP', dueAt: addDays(t, 3), photos: photos(1) }),
    mk({ type: 'SITE_ISSUE', text: '外架安全网破损未及时更换', category: '安全', severity: 'high',
         dueAt: t, myDayDate: t, photos: photos(1) }),
    mk({ type: 'SITE_ISSUE', text: '钢筋进场未见质保书', category: '质量', severity: 'mid',
         status: 'DONE', photos: photos(1) }),
    mk({ type: 'SITE_ISSUE', text: '临边防护栏杆高度不足', category: '安全', severity: 'high',
         status: 'DONE', photos: photos(2) }),
    mk({ type: 'SITE_ISSUE', text: '施工电梯限位器失灵', category: '安全', severity: 'high', status: 'DONE' }),

    // ── 待办 ──
    mk({ type: 'WORK_TASK', text: '补测 B 区 3 层混凝土回弹', dueAt: t, priority: 'high', myDayDate: t,
         steps: [{ id: 's1', text: '联系检测单位', done: false },
                 { id: 's2', text: '准备回弹仪', done: false }] }),
    mk({ type: 'WORK_TASK', text: '整理本周监理例会纪要', dueAt: t, myDayDate: t }),
    mk({ type: 'WORK_TASK', text: '每周安全巡检', dueAt: addDays(t, 2), repeat: { kind: 'weekly' } }),
    mk({ type: 'WORK_TASK', text: '提交 8 月进度款报审表', dueAt: addDays(t, 1) }),
    mk({ type: 'WORK_TASK', text: '核对钢筋下料单与图纸', dueAt: addDays(t, 5), tags: ['技术'] }),
    mk({ type: 'WORK_TASK', text: '催甲方确认外墙涂料样板', status: 'FOLLOW_UP' }),
    mk({ type: 'WORK_TASK', text: '安全教育台账补签', status: 'DONE' }),
    mk({ type: 'WORK_TASK', text: '联系水电班组进场时间', status: 'DONE' }),

    // ── 安排日（P1 批次 4）：便签、别的日子、做完了、提醒 ──
    /* 昨天排的没做完 → 「之前安排、还没做完」便签；这条没逾期，「都挪到今天」能挪 */
    mk({ type: 'WORK_TASK', text: '整理隐蔽验收影像归档', myDayDate: addDays(t, -1) }),
    /* 前天排的没做完、截止日已过 → 便签里带「挪过来要先写延期说明」 */
    mk({ type: 'WORK_TASK', text: '塔吊维保联系单回传', myDayDate: addDays(t, -2), dueAt: addDays(t, -1) }),
    /* 排在明天 → 月历有安排的日子，「看别的日子」有内容 */
    mk({ type: 'WORK_TASK', text: '报下周劳务实名制人数', myDayDate: addDays(t, 1) }),
    /* 今天 15:00 的提醒 → 导语「15:00 要 给监理回电话」 */
    mk({ type: 'WORK_TASK', text: '给监理回电话', myDayDate: t, remindAt: businessReminderInstant(t, 15, 0) }),
    /* 安排在今天、已做完 → 「做完了」那行 */
    mk({ type: 'WORK_TASK', text: '三层回弹报告发给技术部', myDayDate: t, status: 'DONE' }),

    // ── 记录 ──
    mk({ type: 'WORK_NOTE', text: 'B 区 3 层顶板浇筑完成，实测标高正常', businessDate: t, photos: photos(3) }),
    mk({ type: 'WORK_NOTE', text: '今日进场螺纹钢 12 吨，卸货于北侧堆场', businessDate: t, photos: photos(2) }),
    mk({ type: 'WORK_NOTE', text: '监理巡场记录：模板支撑间距抽查合格', businessDate: addDays(t, -1), photos: photos(1) }),
    mk({ type: 'WORK_NOTE', text: '雨后现场排水情况', businessDate: addDays(t, -2), photos: photos(2) }),
    mk({ type: 'WORK_NOTE', text: '临时用电箱重新编号并挂牌', businessDate: addDays(t, -4) }),

    // ── 日常归属：放最后——测试常抓「第一条某类型」，别抢前面的位置 ──
    mk({ type: 'WORK_TASK', text: '买打印纸和墨盒', domain: 'daily', myDayDate: t }),
    mk({ type: 'WORK_TASK', text: '给车续保询价', domain: 'daily', dueAt: addDays(t, 6) }),
    mk({ type: 'WORK_NOTE', text: '家里宽带报修，已约周六上午上门', domain: 'daily', businessDate: t }),
  ]
}

const CATS: IssueCategory[] = ['安全', '质量', '进度', '协调']
const SEVS: Severity[] = ['high', 'mid', 'low']

function bulk(): Item[] {
  const t = today()
  const out: Item[] = []
  for (let i = 0; i < 500; i++) {
    const kind = i % 10
    if (kind < 5) {
      out.push(mk({ type: 'SITE_ISSUE', text: `批量问题 ${i + 1}：某部位某项检查不合格`,
        category: CATS[i % 4], severity: SEVS[i % 3],
        dueAt: i % 3 === 0 ? addDays(t, (i % 21) - 7) : undefined,
        status: i % 4 === 0 ? 'DONE' : 'OPEN', photos: i % 5 === 0 ? photos(2) : [] }))
    } else if (kind < 9) {
      out.push(mk({ type: 'WORK_TASK', text: `批量待办 ${i + 1}：需要跟进的一件事`,
        dueAt: i % 2 === 0 ? addDays(t, (i % 30) - 5) : undefined,
        priority: i % 7 === 0 ? 'high' : undefined,
        status: i % 3 === 0 ? 'DONE' : 'OPEN' }))
    } else {
      out.push(mk({ type: 'WORK_NOTE', text: `批量记录 ${i + 1}：现场随手记`,
        businessDate: addDays(t, -(i % 30)), photos: i % 2 === 0 ? photos(1) : [] }))
    }
  }
  return out
}

const LONG =
  '东区三号楼四层至五层结构施工期间，发现悬挑脚手架连墙件设置间距超出专项方案要求，' +
  '且部分卸荷钢丝绳未按图预紧，经与架子班组现场复核确认后要求立即停工整改，' +
  '整改完成前该区域禁止上人作业，整改后须报监理复验合格方可恢复施工'

function longtext(): Item[] {
  const t = today()
  return [
    mk({ type: 'SITE_ISSUE', text: LONG, category: '安全', severity: 'high',
         dueAt: addDays(t, -2), priority: 'high', photos: photos(3), note: LONG }),
    mk({ type: 'WORK_TASK', text: LONG, dueAt: t,
         steps: [{ id: 's1', text: LONG.slice(0, 40), done: false }] }),
    mk({ type: 'WORK_NOTE', text: LONG, businessDate: t, photos: photos(2) }),
    ...normal().slice(0, 6),
  ]
}

function manyphotos(): Item[] {
  const t = today()
  return [
    mk({ type: 'WORK_NOTE', text: '整层顶板钢筋隐蔽验收留档', businessDate: t, photos: photos(20) }),
    mk({ type: 'SITE_ISSUE', text: '多处模板拼缝漏浆，逐一取证', category: '质量', severity: 'mid',
         dueAt: t, photos: photos(12) }),
    ...normal().slice(0, 6),
  ]
}

export function seed(s: Scenario): Item[] {
  n = 0
  switch (s) {
    case 'empty': return []
    case 'bulk': return bulk()
    case 'longtext': return longtext()
    case 'manyphotos': return manyphotos()
    default: return normal()
  }
}
