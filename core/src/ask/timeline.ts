import type { AiContentScope } from '../service/ai-gateway.ts'
import type { Item, SearchHit, TimelineAction, TimelineEntry } from '../types.ts'
import { itemHits } from '../service/search.ts'

/** 新增 TimelineAction 必须先决定外发类别；未知运行时值一律不发。 */
export const ASK_TIMELINE_ACTION_CATEGORY = {
  create: 'timeline', status: 'timeline', note: 'timeline', append_photo: 'never',
  due: 'timeline', remind: 'timeline', delay: 'timeline',
} as const satisfies Record<TimelineAction, keyof AiContentScope | 'never'>

// note 同时承载结构变化、用户追加文字和字段修改；按完整原文识别修改类别，
// 不能从搜索截断后的片段推断。混合修改必须允许所有涉及的类别。
const CONTENT_CHANGES = [
  ['title', /(?:^|、)(?:改标题|清除标题|标题改为)/],
  ['steps', /(?:^|、)(?:改步骤|清除步骤|步骤改为)/],
  ['note', /(?:^|、)(?:改备注|清除备注|备注改为)/],
] as const
export function allowedAskTimeline(entry: TimelineEntry, scope: AiContentScope): boolean {
  if (!scope.timeline || !Object.hasOwn(ASK_TIMELINE_ACTION_CATEGORY, entry.action)) return false
  const category = ASK_TIMELINE_ACTION_CATEGORY[entry.action]
  if (category === 'never' || !scope[category]) return false
  if (entry.action === 'note') {
    if (/(?:^|、)(?:photos改为|改照片|照片改为|清除照片)/.test(entry.content)) return false
    if (CONTENT_CHANGES.some(([key, pattern]) => pattern.test(entry.content) && !scope[key])) return false
  }
  return true
}

/** SearchHit 没有动作/id：用同一个命中函数找回原条目再过滤。
 * 同毫秒、同片段有多条来源时必须全部允许，避免照片或关闭类别借歧义外发。 */
export function askTimelineHits(item: Item, hits: SearchHit[], entries: TimelineEntry[], keywords: readonly string[], scope: AiContentScope) {
  return hits.filter(hit => {
    if (hit.field !== 'timeline') return false
    const origins = entries.filter(entry => entry.atMs === hit.atMs && keywords.some(keyword =>
      itemHits(item, [entry], keyword, null).some(h => h.field === 'timeline' && h.snippet === hit.snippet)))
    return origins.length > 0 && origins.every(entry => allowedAskTimeline(entry, scope))
  }).map(hit => ({ content: hit.snippet, atMs: hit.atMs }))
}
