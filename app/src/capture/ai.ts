import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { createClient } from '@core/client.ts'
import { resolveTarget } from '@core/ai/call.ts'
import { todayKey, businessDateTimeParts } from '@core/domain/date.ts'
import { parseCapture } from '@core/capture/parse.ts'
import { typeForSide } from '@core/domain/item-types.ts'
import type { AiSettingsView } from '@core/service/ai-gateway.ts'
import type { CaptureRecognition } from '@core/capture/ai.ts'
import { createIpcTransport } from '../lib/ipc-transport'
import { humanizeProbeError } from '../lib/ai-fail'
import { draftKey, fromDraft, retype, newBatchId, type CaptureState } from './logic'

const failureNotice = (reason?: string): string => {
  const human = humanizeProbeError(reason).text
  return `AI 没用上：${human === '测试失败' ? '出错了' : human}，按规则识别`
}

/** 凭据占位仅判断可用性，不用于请求。 */
export function captureAiAvailable(view: AiSettingsView | null): boolean {
  if (!view?.enabled || !view.routes.fast) return false
  return typeof resolveTarget({ enabled: true, providers: view.providers.map(p => ({ ...p, apiKey: p.hasKey ? 'availability-only' : undefined })),
    routes: view.routes, capabilities: {} }, view.routes.fast) !== 'string'
}

export function useCaptureAi(ready: boolean, available: boolean, s: CaptureState, setS: Dispatch<SetStateAction<CaptureState>>, composing = false) {
  const [notice, setNotice] = useState({ text: '', input: '' })
  const latest = useRef(s)
  useLayoutEffect(() => { latest.current = s }, [s])
  const running = useRef<AbortController | null>(null)
  const text = s.text
  useEffect(() => {
    if (!ready || !available || !text.trim() || composing) return
    const setStatus = (value: string): void => setNotice({ input: text, text: value })
    let alive = true
    let slow: number | undefined
    const controller = new AbortController()
    running.current = controller
    const timer = window.setTimeout(() => {
      setStatus('AI 正在识别…')
      slow = window.setTimeout(() => { if (alive) setStatus('AI 正在识别…（网络较慢）') }, 3000)
      const client = createClient(createIpcTransport(controller.signal))
      void client.request<CaptureRecognition>('capture.recognize', { text, side: latest.current.side }).then(result => {
        if (!alive || controller.signal.aborted || latest.current.text !== text) return
        if (result.source === 'rules') {
          const fail = result.fail
          setStatus(fail && fail.reason !== 'not-configured' && fail.reason !== 'aborted'
            ? failureNotice(fail.reason === 'bad-json' ? '回复格式不对' : fail.message) : '')
          return
        }
        if (latest.current.edited) { setStatus('已按你改的为准'); return }
        setStatus('')
        setS(cur => {
          if (cur.text !== text || cur.edited) return cur
          const rows = result.drafts.map(d => {
            const norm = typeForSide(cur.typeManual ? cur.type : d.type, cur.side)
            const ruleHint = typeForSide('SITE_ISSUE', 'daily').typeHint
            let row = fromDraft({ ...d, ...norm, typeHint: norm.typeHint ?? (!cur.typeManual && cur.side === 'daily' && d.typeHint === ruleHint ? ruleHint : undefined),
              typeUnsure: norm.type !== d.type ? undefined : d.typeUnsure, typeReason: norm.type !== d.type ? undefined : d.typeReason,
              domain: norm.type === 'SITE_ISSUE' ? 'work' : cur.side === 'all' ? d.domain : cur.side,
              domainUnsure: cur.side === 'all' && norm.type !== 'SITE_ISSUE' ? d.domainUnsure : undefined,
              domainReason: cur.side === 'all' && norm.type !== 'SITE_ISSUE' ? d.domainReason : undefined,
              domainLocked: norm.type === 'SITE_ISSUE', domainBy: norm.type === 'SITE_ISSUE' ? 'rule' : 'side',
            }, todayKey(Date.now()))
            if (cur.typeManual) {
              row = retype(row, norm.type, Date.now(), cur.side)
              if (norm.type === 'WORK_NOTE') {
                // 手选记录的规则上下文也必须是记录；不能只转换 AI 类型而丢掉业务日期。
                const now = Date.now(), clock = businessDateTimeParts(now)
                const rule = parseCapture(d.original, { side: cur.side, type: norm.type, typeManual: true,
                  today: todayKey(now), now: `${String(clock.hour).padStart(2, '0')}:${String(clock.minute).padStart(2, '0')}` })[0]
                if (rule?.date) {
                  row = { ...row, date: rule.date, why: { ...row.why } }
                  delete row.why.date
                  if (rule.dateUnsure) row.why.date = rule.dateReason
                }
              }
            }
            return row
          })
          return { ...cur, rows, rowsFor: draftKey(cur), batchId: cur.batchId || newBatchId(),
            ai: { provider: result.provider!, model: result.model!, duplicates: result.duplicates } }
        })
      }).catch(e => {
        if (alive && !controller.signal.aborted) setStatus(failureNotice(e instanceof Error ? e.message : undefined))
      }).finally(() => { if (slow !== undefined) window.clearTimeout(slow) })
    }, 800)
    return () => {
      alive = false; controller.abort(); window.clearTimeout(timer)
      if (slow !== undefined) window.clearTimeout(slow)
    }
  }, [ready, available, text, composing, setS])
  return { status: available && notice.input === text ? notice.text : '',
    markEdited: () => { setS(cur => ({ ...cur, edited: true })) },
    cancel: () => { running.current?.abort(); setNotice({ input: text, text: '' }) } }
}
