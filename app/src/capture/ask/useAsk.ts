import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { ClientError } from '@core/client.ts'
import type { AskResult, AskSide } from '@core/ask/contracts.ts'
import type { Item } from '@core/types.ts'
import { humanizeProbeError } from '../../lib/ai-fail'

export type AskClientFactory = (signal?: AbortSignal) => AppClient
export type AskViewResult = AskResult & { itemsGone?: boolean }
export const askFailureText = (raw?: string): string => {
  const s = (raw ?? '').trim()
  /* 内部校验直出的通用句原样给用户（A54）；取消句保留 */
  if (s === '操作没有完成，请重试。') return s
  if (s === '识别已取消' || s === '问答已取消') return '问答已取消'
  /* 旧的「问答/识别请求编号不合格」这类内部校验串也不该漏到界面（A54） */
  if (/编号不合格|参数不对|method 无效|拒绝/.test(s)) return '操作没有完成，请重试。'
  const { text } = humanizeProbeError(raw)
  return text === '测试失败' ? '操作没有完成，请重试。' : text
}
export interface AskHandle {
  edit: (value: string) => void
  run: () => void
  cancel: () => void
  readonly thinking: boolean
}
export function useAsk(clientFor: AskClientFactory, side: AskSide, onText?: (value: string) => void) {
  const client = useMemo(() => clientFor(), [clientFor])
  const [text, setText] = useState(''), [result, setResult] = useState<AskViewResult | null>(null)
  const [thinking, setThinking] = useState(false), [error, setError] = useState('')
  const [previousSide, setPreviousSide] = useState(side)
  if (side !== previousSide) { setPreviousSide(side); setResult(null); setError(''); setThinking(false) }
  const running = useRef<AbortController | null>(null), alive = useRef(true), refreshSequence = useRef(0)
  const cancel = useCallback(() => { running.current?.abort(); running.current = null; setThinking(false) }, [])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; running.current?.abort(); running.current = null }
  }, [])
  useEffect(() => { running.current?.abort(); running.current = null; refreshSequence.current++ }, [side])
  const run = async (expand = false, searchOnly = false): Promise<void> => {
    if (running.current) { cancel(); return }
    const question = text.trim()
    if (!question) return
    refreshSequence.current++
    const controller = new AbortController(); running.current = controller
    setThinking(true); setResult(null); setError('')
    try {
      const response = await clientFor(controller.signal).request<AskResult>('ask.run', { text: question, side, expand, searchOnly })
      if (alive.current && running.current === controller && !controller.signal.aborted) setResult(response)
    } catch (e) {
      if (alive.current && running.current === controller && !controller.signal.aborted)
        setError(`没查成：${askFailureText(e instanceof Error ? e.message : undefined)}`)
    } finally {
      if (alive.current && running.current === controller) { running.current = null; setThinking(false) }
    }
  }
  const updateItem = (item: Item): void => {
    refreshSequence.current++
    setResult(r => r ? { ...r, items: r.items.map(it => it.id === item.id ? item : it) } : r)
  }
  const visible = useRef(result)
  useEffect(() => { visible.current = result }, [result])
  // 广播只刷新本机显示内容，绝不自动再问 AI。
  useEffect(() => client.subscribe(reason => {
    if (reason === 'resubscribe') return
    const snapshot = visible.current
    if (!snapshot) return
    const sequence = ++refreshSequence.current
    void Promise.allSettled(snapshot.items.map(it => client.request<Item>('items.get', { id: it.id }))).then(outcomes => {
      if (!alive.current || sequence !== refreshSequence.current || visible.current !== snapshot) return
      const items: Item[] = [], failures: unknown[] = []
      outcomes.forEach((outcome, i) => {
        if (outcome.status === 'fulfilled') items.push(outcome.value)
        else if (!(outcome.reason instanceof ClientError && outcome.reason.code === 'NOT_FOUND')) {
          items.push(snapshot.items[i]!); failures.push(outcome.reason)
        }
      })
      const ids = new Set(items.map(it => it.id)), failure = failures[0]
      setError(failures.length ? `没查成：${askFailureText(failure instanceof Error ? failure.message : undefined)}` : '')
      setResult(r => {
        if (r !== snapshot || sequence !== refreshSequence.current) return r
        const sources = r.sources.filter(s => ids.has(s.id))
        return { ...r, items, sources, itemsGone: r.itemsGone || (r.mode === 'answer'
          ? sources.length === 0 : snapshot.items.length > 0 && items.length === 0) }
      })
    })
  }), [client])
  return { client, text, result, thinking, error, cancel, run, updateItem,
    edit: (value: string) => { refreshSequence.current++; cancel(); setText(value); setResult(null); setError(''); onText?.(value) } }
}
