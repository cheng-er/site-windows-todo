import { normalizeCaptureFragment } from './fragment.ts'
import { isDateKey } from '../domain/date.ts'

export interface TimeEvidence { planDate: boolean; due: boolean; remind: boolean; date: boolean }
// 有限语法白名单。只证明原话有依据，不替模型计算日期，也不改变规则解析。
const NUMBER = String.raw`[一二两三四五六七八九十]{1,3}|\d{1,3}`
const CALENDAR = new RegExp(`大后天|后天|明天|今天|今晚|明晚|(?:下|本)?(?:周|星期)[一二三四五六日天]|月底|(?<!\\d)\\d{1,2}月\\d{1,2}[日号]|(?<!\\d)\\d{4}-\\d{2}-\\d{2}(?!\\d)|(?:${NUMBER})天后`, 'g')
const CLOCK = /(?<!\d)(?:[01]?\d|2[0-3]):[0-5]\d(?!\d)|(?<![\d一二两三四五六七八九十])(?:早上|上午|中午|下午|晚上|傍晚)?(?:[01]?\d|2[0-3]|[一二两三四五六七八九]|十[一二三四五六七八九]?|二十[一二三]?|零)点(?:半|(?:[0-5]?\d|[一二三四五]十[一二三四五六七八九]?|[一二两三四五六七八九])分)?(?!建议|意见|要求|事项|内容)/g

export function scanTimeEvidence(original: string): TimeEvidence {
  const text = normalizeCaptureFragment(original)
  const out: TimeEvidence = { planDate:false, due:false, remind:false, date:false }
  // 否定、引语、旧资料或“周五的图纸”等归属表达无法可靠当成排期，保守拒绝增量。
  if (/不要|别安排|不安排|无需|不用|取消|引用|旧资料|[“”「」『』"]|(?:今天|明天|后天|(?:下|本)?(?:周|星期)[一二三四五六日天])的/.test(text)) return out
  for (const m of text.matchAll(CALENDAR)) {
    const before = text.slice(0, m.index), after = text.slice(m.index + m[0].length)
    if(/^\d{4}-/.test(m[0])&&!isDateKey(m[0]))continue
    if(/(?:周|星期)/.test(m[0])&&(/[每一两几上\d]$/.test(before)||/^次|^常/.test(after)))continue
    if(before.endsWith('第'))continue
    const deadline = /^(?:之前|以前|前(?![往台门期面])|截止)/.test(after) || /截止(?:日期|时间|到|至)?\s*[:：]?\s*$/.test(before)
    out.date = true
    if (deadline) out.due = true
    else out.planDate = true
  }
  out.remind = [...text.matchAll(CLOCK)].some(m => {
    const before=text.slice(0,m.index),after=text.slice(m.index+m[0].length).trimStart()
    if(before.endsWith('第')||/^(?:建议|意见|要求|事项|内容|问题|原因|注意|儿|点|几)/.test(after))return false
    return m[0].includes(':')||/早上|上午|中午|下午|晚上|傍晚|半|分/.test(m[0])||after.startsWith('钟')
      ||/^(?:联系|开会|开工|验收|出发|集合|提交|交接|值班|吃饭|起床|提醒|去|来)/.test(after)
      ||/(?:提醒(?:我)?|定于|时间|约|在|到)\s*$/.test(before)
  })
  return out
}
