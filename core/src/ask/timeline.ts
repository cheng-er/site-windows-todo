import type { AiContentScope } from '../service/ai-gateway.ts'
import type { Item, SearchHit, TimelineAction, TimelineEntry } from '../types.ts'
import { itemHits } from '../service/search.ts'
import { isDateKey } from '../domain/date.ts'

/** 新增 TimelineAction 必须先决定外发类别；未知运行时值一律不发。 */
export const ASK_TIMELINE_ACTION_CATEGORY = {
  create: 'timeline', status: 'timeline', note: 'timeline', append_photo: 'never',
  due: 'timeline', remind: 'timeline', delay: 'timeline',
} as const satisfies Record<TimelineAction, keyof AiContentScope | 'never'>

// 任一正文权限关闭时只认结构文案及按自身类别授权的固定编辑标记。
// 槽位是日期、枚举或有界整数，不接受自由文字；领域写入联动回归发现文案变化。
const DATE = String.raw`\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])`
const INSTANT = `${DATE}T(?:[01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d\\.\\d{3}Z`
const EVERY_DAYS = String.raw`(?:[1-9]\d{0,2}|[12]\d{3}|3[0-5]\d{2}|36[0-4]\d|3650)`
const DUE = `(?:截止改为 ${DATE}|清除截止)`
const REMIND = `(?:提醒改为 ${INSTANT}|清除提醒)`
const FIXED_CONTENT_MARKERS = new Map<string, 'title' | 'steps' | 'note'>([
  ['改标题', 'title'], ['清除标题', 'title'], ['改步骤', 'steps'], ['清除步骤', 'steps'], ['改备注', 'note'], ['清除备注', 'note'],
])
const PATCH = `(?:分类改为 (?:安全|质量|进度|协调)|严重度改为 (?:high|mid|low)|优先级改为 (?:high|normal)`
  + `|${DUE}|${REMIND}|重复改为(?:每天|每周|每月|每年|每 ${EVERY_DAYS} 天)|业务日改为 ${DATE}`
  + `|改标签|清除(?:严重度|优先级|重复|标签|业务日)|${[...FIXED_CONTENT_MARKERS.keys()].join('|')})`
const STRUCTURAL_TEMPLATES = {
  create: /^创建$/,
  status: /^(?:闭环|撤销闭环|状态改为(?:OPEN|FOLLOW_UP)|切换归档：自动闭环（原状态：(?:未处理 OPEN|跟进中 FOLLOW_UP)）)$/,
  note: new RegExp(`^(?:加入我的一天|移出我的一天|(?:哪天做|安排日)改为 ${DATE}|取消哪天做|改为不安排|归属改为(?:工程|日常)|删除|${PATCH}(?:、${PATCH})*)$`),
  due: new RegExp(`^(?:完成一次，下次 ${DATE}|${DUE})$`),
  remind: new RegExp(`^${REMIND}$`),
  delay: new RegExp(`^\\{"fromDue":"${DATE}","toDue":(?:"${DATE}"|null),"reason":"(?:等材料|等别人回复|天气|图纸变更|插了急事)","note":"","trigger":"due"\\}$`),
} as const satisfies Record<Exclude<TimelineAction, 'append_photo'>, RegExp>

/** 零宽、字连接符和 BOM。先拆掉再认照片，避免夹在字母中间漏过去。 */
const PHOTO_INVISIBLE = new Set<number>([0x200b, 0x200c, 0x200d, 0xfeff, 0x2060])

/** 只收紧照片扫描：全角和零宽先折成普通字形。不改结构模板，也不把普通分数当路径。 */
function photoScanText(content: string): string {
  let out = ''
  for (const ch of content.normalize('NFKC')) {
    const code = ch.codePointAt(0)
    if (code !== undefined && !PHOTO_INVISIBLE.has(code)) out += ch
  }
  return out
}
function hasPhotoOrPath(content: string): boolean {
  const text = photoScanText(content)
  return /照片|图片|photo/i.test(text)
    || /\b(?:jpe?g|png|heic|webp|gif)\b/i.test(text)
    || /\b[a-z]:/i.test(text) || text.includes('\\\\')
    || /\\[^\\\r\n]*\.[a-z0-9]+\b/i.test(text)
    || /\/[^/\r\n]*\.[a-z0-9]+\b/i.test(text)
}
export function allowedAskTimeline(entry: TimelineEntry, scope: AiContentScope): boolean {
  if (!scope.timeline || !Object.hasOwn(ASK_TIMELINE_ACTION_CATEGORY, entry.action)) return false
  const category = ASK_TIMELINE_ACTION_CATEGORY[entry.action]
  if (category === 'never' || !scope[category] || hasPhotoOrPath(entry.content)) return false
  if (scope.title && scope.steps && scope.note) return true
  const template = STRUCTURAL_TEMPLATES[entry.action as keyof typeof STRUCTURAL_TEMPLATES]
  // JS 的 $ 也接受末尾换行；必须确认匹配覆盖完整原文，再校验实际日历日期。
  return template.exec(entry.content)?.[0] === entry.content
    && [...entry.content.matchAll(/\d{4}-\d{2}-\d{2}/g)].every(([date]) => isDateKey(date))
    && entry.content.split('、').every(part => {
      const field = FIXED_CONTENT_MARKERS.get(part)
      return field === undefined || scope[field]
    })
}

/** SearchHit 没有动作/id：用同一个命中函数找到原条目再过滤。
 * 同毫秒、同片段有多条来源时必须全部允许，避免照片或关闭类别借歧义外发。 */
export function askTimelineHits(item: Item, hits: SearchHit[], entries: TimelineEntry[], keywords: readonly string[], scope: AiContentScope) {
  return hits.filter(hit => {
    if (hit.field !== 'timeline') return false
    const origins = entries.filter(entry => entry.atMs === hit.atMs && keywords.some(keyword =>
      itemHits(item, [entry], keyword, null).some(h => h.field === 'timeline' && h.snippet === hit.snippet)))
    return origins.length > 0 && origins.every(entry => allowedAskTimeline(entry, scope))
  }).map(hit => ({ content: hit.snippet, atMs: hit.atMs }))
}
