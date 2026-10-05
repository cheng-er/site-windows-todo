import type { AiGateway, AiSettingsView } from '../service/ai-gateway.ts'
import type { ItemService } from '../service/items.ts'
import { todayKey } from '../domain/date.ts'
import { ISSUE_CATEGORIES } from '../types.ts'
import { askScopeName, type AskInput, type AskResult } from './contracts.ts'
import { checkedQuery, fallbackQuery, QUERY_SCHEMA, QUERY_SYSTEM } from './query.ts'
import { findAskItems } from './find.ts'
import { askPayload, checkedAnswer, ANSWER_SCHEMA, ANSWER_SYSTEM } from './answer.ts'

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) { const e = new Error('问答已取消'); e.name = 'AbortError'; throw e }
}
/** 一个 RPC 贯穿两步、查库与同一 AbortSignal；AI 原始查询从不越过 RPC。 */
export async function askRun(input: AskInput, svc: Pick<ItemService, 'search' | 'list' | 'get'>,
  gateway: (AiGateway & { settings?: () => AiSettingsView }) | null | undefined, nowMs = Date.now(), signal?: AbortSignal): Promise<AskResult> {
  checkCancelled(signal)
  const question = input.text.trim(), today = todayKey(nowMs), expanded = !!input.expand && input.side !== 'all'
  const result: AskResult = { mode: 'not-found', question, expanded, query: fallbackQuery(input.side, expanded, question),
    answer: '', sources: [], items: [], usage: { count: 0, categories: [] } }
  const configured = !!gateway?.available('fast') && !!gateway?.available('deep')
  const describeTarget = (purpose: 'fast' | 'deep'): void => {
    if (!gateway?.settings) return
    const settings = gateway.settings(), target = settings.routes[purpose]
    const provider = settings.providers.find(p => p.id === target?.providerId)
    if (target && provider) { result.usage.provider = provider.name; result.usage.model = target.model }
  }
  if (configured && !input.searchOnly) {
    describeTarget('fast')
    const first = await gateway!.complete('fast', { system: QUERY_SYSTEM, schema: QUERY_SCHEMA, signal,
      messages: [{ role: 'user', content: JSON.stringify({ question, today,
        weekday: `星期${'日一二三四五六'[new Date(`${today}T00:00:00Z`).getUTCDay()]}`,
        side: askScopeName(result.query.domain), categories: ISSUE_CATEGORIES,
      }) }] })
    checkCancelled(signal)
    if (first.ok) {
      result.query = checkedQuery(first.json, input.side, expanded, question)
      result.usage.provider = first.provider; result.usage.model = first.model
    }
    else {
      if (first.reason === 'aborted') { const e = new Error('问答已取消'); e.name = 'AbortError'; throw e }
      result.queryFail = first
    }
  }
  const matches = findAskItems(svc, result.query, today)
  result.items = matches.map(m => m.item)
  if (!configured || input.searchOnly) {
    result.mode = 'search'; result.searchReason = input.searchOnly ? 'user-choice' : 'not-configured'; return result
  }
  if (!matches.length) return result
  checkCancelled(signal)
  const payload = askPayload(matches, result.query.keywords, gateway!.contentScope(), svc, today)
  result.usage = payload.usage
  // 配置视图只有显示名与模型，无凭据；失败时也能说明这次发向何处。
  describeTarget('deep')
  const second = await gateway!.complete('deep', { system: ANSWER_SYSTEM, schema: ANSWER_SCHEMA, signal,
    messages: [{ role: 'user', content: JSON.stringify({ question, items: payload.items }) }] })
  checkCancelled(signal)
  if (!second.ok) {
    if (second.reason === 'aborted') { const e = new Error('问答已取消'); e.name = 'AbortError'; throw e }
    result.mode = 'fallback'; result.fail = second; return result
  }
  result.usage.provider = second.provider; result.usage.model = second.model
  const answer = checkedAnswer(second.json, new Set(matches.map(m => m.item.id)))
  if (!answer) { result.mode = 'fallback'; result.fail = { ok: false, reason: 'bad-json', message: '回复格式不对' }; return result }
  result.mode = answer.notFound ? 'not-found' : 'answer'; result.answer = answer.answer; result.sources = answer.sources
  return result
}
