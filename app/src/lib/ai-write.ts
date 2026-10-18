/* AI 写入的信封与撤销保留，供 agent 写入使用，不依赖内置模型服务。 */
import { type AppClient } from '@core/client.ts'
import { batchFailureText, rpcErrorText } from './errors'
import type { ToastFn } from './toast'

export interface AiAttribution { provider: string; model: string }
interface AiUndoResult { undone: number; skipped: unknown[]; alreadyUndone?: boolean }
interface BatchLike { done?: string[]; failed?: { id: string; code: string }[] }

async function undoAiOp(client: AppClient, opId: string, toast: ToastFn): Promise<void> {
  try {
    const r = await client.mutate<AiUndoResult>('ai.undo', { opId })
    if (r.alreadyUndone) toast('已经撤销过了')
    else if (r.undone > 0 && r.skipped.length > 0) {
      /* 部分成功要说清两头：撤了几处、几处因为被改过没动（D-6） */
      toast(`已撤销 ${r.undone} 处；${r.skipped.length} 处已经被改过，没动`)
    }
    else if (r.skipped.length > 0) toast('已经被改过，没动')
    else if (r.undone > 0) toast('已撤销')
    else toast('没有可撤销的改动')
  } catch (e) {
    toast(rpcErrorText(e, '撤销没能完成'), { tone: 'error' })
  }
}

/** 一次点击 = 一个新 opId。method/args 由调用点给死，这里不猜语义：
 *  · 加到今天   → items.batch  { ids: [id], op: 'myDay' }
 *  · 标为重要   → items.patch  { id, priority }
 *  · 安排到某天 → items.setPlanDate { id, date }（日期不能早于今天，服务层拒） */
export async function aiWrite(
  client: AppClient,
  attr: AiAttribution,
  method: 'items.batch' | 'items.patch' | 'items.setPlanDate',
  args: Record<string, unknown>,
  label: string,
  title: string,
  toast: ToastFn,
): Promise<boolean> {
  const opId = crypto.randomUUID()
  let r: BatchLike | undefined
  try {
    r = await client.mutate<BatchLike>(method, {
      ...args,
      __ai: { opId, provider: attr.provider, model: attr.model },
    })
  } catch (e) {
    toast(rpcErrorText(e, `${label}没能完成`), { tone: 'error' })
    return false
  }
  /* items.batch 逐条报失败（M-2）：有人没动成不装成功；
   * NO_CHANGE 不算失败（它本来就在目标态）。 */
  const real = (r?.failed ?? []).filter(f => f.code !== 'NO_CHANGE')
  if (real.length) {
    const n = r?.done?.length ?? 0
    toast(`${label}：${n} 条已处理，${real.length} 条未处理：${batchFailureText(real[0]!.code)}`,
      n > 0 ? { sub: '按 AI 建议', undo: () => { void undoAiOp(client, opId, toast) }, tone: 'error' } : { tone: 'error' })
    return n > 0
  }
  toast(`已${label}：${title}`, {
    sub: '按 AI 建议',
    undo: () => { void undoAiOp(client, opId, toast) },
  })
  return true
}
