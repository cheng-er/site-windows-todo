import { useEffect, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import type { AskResult } from '@core/ask/contracts.ts'
import type { Item } from '@core/types.ts'
import { askFailureText } from './useAsk'
import { batchFailureText } from '../../lib/errors'

export interface AskToast { text: string; undo?: () => Promise<void> }
/** 完成撤销只能由第二阶段注入主窗已有机制；缺省不给撤销。 */
export function useAskActions(client: AppClient, result: AskResult | null, updateItem: (item: Item) => void,
  undoDone?: (item: Item) => Promise<void>) {
  const [toast, setToast] = useState<AskToast | null>(null), [busy, setBusy] = useState(false)
  const lock = useRef(false), alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const notify = (next: AskToast): void => { if (alive.current) setToast(next) }
  const perform = async (action: () => Promise<void>): Promise<void> => {
    if (lock.current) return
    lock.current = true; setBusy(true)
    try { await action() } catch (e) { notify({ text: `操作失败：${askFailureText(e instanceof Error ? e.message : undefined)}` }) }
    finally { lock.current = false; if (alive.current) setBusy(false) }
  }
  const done = (item: Item): Promise<void> => perform(async () => {
    const current = await client.request<Item>('items.get', { id: item.id })
    if (!alive.current) return
    if (current.status === 'DONE') {
      updateItem(current); notify({ text: '这件事已经完成了' }); return
    }
    const outcome = await client.mutate<{ item: Item }>('items.toggleDone', { id: item.id })
    if (alive.current) updateItem(outcome.item)
    notify({ text: outcome.item.status === 'DONE' ? '已完成' : '已完成一次', ...(undoDone && outcome.item.status === 'DONE' ? { undo: () => perform(async () => {
      await undoDone(current); if (alive.current) updateItem(await client.request<Item>('items.get', { id: item.id })); notify({ text: '已撤销完成' })
    }) } : {}) })
  })
  const today = (item: Item, date: string): Promise<void> => perform(async () => {
    const { provider, model } = result?.usage ?? {}
    if (!provider || !model || result?.mode !== 'answer') throw new Error('找不到这次回答的服务商或模型')
    const opId = crypto.randomUUID()
    const outcome = await client.mutate<{ done: string[]; failed: { id: string; code: string }[] }>('items.batch', {
      ids: [item.id], op: 'myDay', __ai: { opId, provider, model },
    })
    if (!outcome.done.includes(item.id)) { notify({ text: `加到今天失败：${outcome.failed[0] ? batchFailureText(outcome.failed[0].code) : '事项未写入'}` }); return }
    if (alive.current) updateItem({ ...item, myDayDate: date })
    const undo = (): Promise<void> => perform(async () => {
      const outcome = await client.mutate<{ undone: number; skipped: { reason?: string }[]; alreadyUndone?: boolean }>('ai.undo', { opId })
      const skipped = outcome.skipped.length
      notify({ text: outcome.alreadyUndone ? '这次操作已撤销' : `已撤销 ${outcome.undone} 条${skipped ? `，${skipped} 处已有修改，未撤销` : ''}`,
        ...(skipped ? { undo } : {}) })
      if (alive.current) {
        try { updateItem(await client.request<Item>('items.get', { id: item.id })) }
        catch (e) { notify({ text: `撤销结果：${outcome.undone} 条；刷新失败：${askFailureText(e instanceof Error ? e.message : undefined)}`, ...(skipped ? { undo } : {}) }) }
      }
    })
    notify({ text: '已按 AI 建议加到今天', undo })
  })
  return { toast, busy, done, today, dismiss: () => setToast(null) }
}
