import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Step } from '../types'
import type { ItemPatch } from '@core/domain/item.ts'
import { isComposing } from '../lib/ime'
import { pushEscape } from '../lib/esc-stack'
import { Icon, IconCheck } from './icons'
import '../styles/steps.css'

const EMPTY: Step[] = []
const sameSteps = (a: Step[], b: Step[]) => a.length === b.length && a.every((s, i) =>
  s.id === b[i]!.id && s.text === b[i]!.text && s.done === b[i]!.done)
type Submit = (patch: ItemPatch, label: string, options?: { acceptNoChange?: boolean }) => Promise<boolean>
type Job = { steps: Step[]; label: string; submit: Submit }
type Drag = { id: string; pointer: number; order: string[] }
const ordered = (steps: Step[], ids: string[]) => [
  ...ids.flatMap(id => steps.filter(s => s.id === id)),
  ...steps.filter(s => !ids.includes(s.id)),
]

type Snapshot = { steps: Step[]; failed: boolean }
type Session = ReturnType<typeof makeSession>
const SESSIONS = new WeakMap<object, Map<string, Session>>()

/** 队列与详情草稿存档同寿命，按事项隔离；卸载再重开也不会产生竞争队列。
 * 每笔提交捕获该事项的回调与完整数组，旧请求永远不会在新请求之后落库。
 * 成功且无人订阅的会话即释放；失败保留草稿，存档 owner 被回收时一并释放。
 */
function makeSession(steps: Step[], release: () => void, retain: (session: Session) => void) {
  let snapshot: Snapshot = { steps, failed: false }
  let confirmed: Step[] | null = steps
  const listeners = new Set<() => void>()
  const queue: Job[] = []
  let running = false
  const emit = (next: Snapshot) => { snapshot = next; for (const cb of listeners) cb() }
  const prune = () => { if (!running && !listeners.size && !snapshot.failed) release() }
  async function drain() {
    if (running) return
    running = true
    try {
      while (queue.length) {
        const job = queue.shift()!
        let ok = false
        // 失败可能发生在落库之后：此后服务端值未知，下一笔必须真实提交。
        try {
          ok = confirmed === null
            ? await job.submit({ steps: job.steps }, job.label, { acceptNoChange: true })
            : sameSteps(job.steps, confirmed) || await job.submit({ steps: job.steps }, job.label)
        } catch { /* 下方显示失败，保留草稿 */ }
        confirmed = ok ? job.steps : null
        emit({ ...snapshot, failed: !ok })
      }
    } finally { running = false; prune() }
  }
  const session = {
    read: () => snapshot,
    subscribe: (cb: () => void) => {
      retain(session)
      listeners.add(cb)
      return () => { listeners.delete(cb); prune() }
    },
    ingest: (external: Step[]) => {
      if (!running && !snapshot.failed) {
        confirmed = external
        if (external !== snapshot.steps) emit({ steps: external, failed: false })
      }
    },
    save: (next: Step[], label: string, submit: Submit) => {
      emit({ ...snapshot, steps: next })
      queue.push({ steps: next, label, submit })
      void drain()
    },
  }
  return session
}
function sessionOf(owner: object, id: string, steps: Step[]): Session {
  let byId = SESSIONS.get(owner)
  if (!byId) { byId = new Map(); SESSIONS.set(owner, byId) }
  let session = byId.get(id)
  if (!session) {
    const entries = byId
    session = makeSession(steps, () => entries.delete(id), value => entries.set(id, value))
    entries.set(id, session)
  }
  return session
}

type Area = { left: number; top: number; right: number; bottom: number }
/** 元素在屏上真正看得见的矩形：自身矩形依次与视口、每个会裁剪的祖先（overflow 非 visible）求交。
 * html/body 不参与（由视口代表）。交集为空时返回 null。 */
function visibleArea(el: HTMLElement): Area | null {
  const r = el.getBoundingClientRect()
  const view = document.documentElement
  const area: Area = {
    left: Math.max(r.left, 0), top: Math.max(r.top, 0),
    right: Math.min(r.right, window.innerWidth || view.clientWidth),
    bottom: Math.min(r.bottom, window.innerHeight || view.clientHeight),
  }
  for (let p = el.parentElement; p && p !== document.body && p !== view; p = p.parentElement) {
    const style = getComputedStyle(p)
    if ([style.overflow, style.overflowX, style.overflowY].every(v => !v || v === 'visible')) continue
    const c = p.getBoundingClientRect()
    area.left = Math.max(area.left, c.left); area.top = Math.max(area.top, c.top)
    area.right = Math.min(area.right, c.right); area.bottom = Math.min(area.bottom, c.bottom)
  }
  return area.left < area.right && area.top < area.bottom ? area : null
}

export function Steps({ steps = EMPTY, onPatch, owner, itemId }: {
  steps?: Step[]
  onPatch: Submit
  owner: object
  itemId: string
}) {
  const [session] = useState(() => sessionOf(owner, itemId, steps))
  const { steps: value, failed } = useSyncExternalStore(session.subscribe, session.read, session.read)
  const list = useRef<HTMLElement>(null)
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<Drag | null>(null)

  useEffect(() => { session.ingest(steps) }, [session, steps])

  function save(next: Step[], label: string) {
    session.save(next, label, onPatch)
  }
  function move(id: string, delta: number) {
    const next = [...session.read().steps]
    const from = next.findIndex(s => s.id === id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= next.length) return
    const [s] = next.splice(from, 1)
    next.splice(to, 0, s!)
    save(next, '调整步骤顺序')
  }
  function dragMove(e: React.PointerEvent) {
    const d = drag.current
    if (!d || e.pointerId !== d.pointer) return
    if (e.pointerType === 'mouse' && e.buttons === 0) { finish(e, true); return }
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-step-id]') ?? [])]
    const target = rows.find(row => {
      const rect = row.getBoundingClientRect()
      return e.clientY >= rect.top && e.clientY < rect.bottom
    })?.dataset.stepId
    if (!target || target === d.id) return
    const order = [...d.order]
    const from = order.indexOf(d.id), to = order.indexOf(target)
    if (from < 0 || to < 0) return
    order.splice(from, 1); order.splice(to, 0, d.id)
    drag.current = { ...d, order }
    setPreview({ ...d, order })
  }
  function finish(e: React.PointerEvent, cancel: boolean) {
    const d = drag.current
    if (!d || e.pointerId !== d.pointer) return
    drag.current = null
    setPreview(null)
    // 1.4.4 F2（上屏次要-10）：松手点在步骤列表外（拖出页面、拖到别处）一律算取消，不提交最后一次预览位置。
    // 返工 r1：只认列表真正看得见的部分——列表矩形 ∩ 视口 ∩ 各级滚动容器的可见区；长列表被裁掉或超出窗口的部分不算。
    const area = list.current ? visibleArea(list.current) : null
    const outside = !area || e.clientX < area.left || e.clientX >= area.right || e.clientY < area.top || e.clientY >= area.bottom
    if (!cancel && !outside) {
      const latest = session.read().steps
      const next = ordered(latest, d.order)
      if (next.some((s, i) => s.id !== latest[i]?.id)) save(next, '调整步骤顺序')
    }
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
  }
  // 1.4.4 F2（上屏次要-10）：拖动中按 Esc 取消——回到原位、不写库。走共享 Esc 栈：这一下只取消拖动，不连带关详情。
  const dragging = preview !== null
  useEffect(() => {
    if (!dragging) return
    return pushEscape(() => {
      const d = drag.current
      if (!d) return
      drag.current = null
      setPreview(null)
      // 先清 drag 再放 capture：随之而来的 lostpointercapture 看到没有拖动，什么也不做。
      if (list.current?.hasPointerCapture?.(d.pointer)) list.current.releasePointerCapture(d.pointer)
    })
  }, [dragging])

  const shown = preview ? ordered(value, preview.order) : value
  return (
    <section ref={list} className="steps" aria-label="步骤"
      onPointerMove={dragMove} onPointerUp={e => finish(e, false)} onPointerCancel={e => finish(e, true)}
      onLostPointerCapture={e => {
        // 子手柄的隐式 capture 释放会冒泡，忽略它；section 自身丢失则取消。
        if (e.target === e.currentTarget && drag.current?.pointer === e.pointerId) {
          finish(e, true)
        }
      }}>
      {shown.map(s => (
        <div key={s.id} data-step-id={s.id} tabIndex={0} className={`step-row${s.done ? ' done' : ''}${preview?.id === s.id ? ' dragging' : ''}`}
          onPointerDown={e => {
            // 触屏先点步骤即可显现操作，再抓手柄；无需先勾选才能获得焦点。
            if (e.pointerType === 'touch' && !(e.target as Element).closest('button')) e.currentTarget.focus()
          }}
          onKeyDown={e => {
            if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault(); e.stopPropagation(); move(s.id, e.key === 'ArrowUp' ? -1 : 1)
            }
          }}>
          <button className="step-grip" aria-label={`移动步骤：${s.text}`} title="拖动排序，或 Alt+↑/↓"
            onPointerDown={e => {
              if (e.button !== 0 || drag.current) return
              e.preventDefault()
              const d = { id: s.id, pointer: e.pointerId, order: session.read().steps.map(x => x.id) }
              drag.current = d; setPreview(d)
              // section 不参与 keyed 行重排，Chromium 摘下步骤行也不会清掉它的 capture。
              list.current?.setPointerCapture?.(e.pointerId)
            }}>
            <svg className="step-grip-wide" viewBox="0 0 12 16" width="12" height="16" aria-hidden="true" fill="currentColor">
              {[3, 8, 13].flatMap(y => [3, 8].map(x => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" />))}
            </svg>
            <svg className="step-grip-narrow" viewBox="0 0 6 10" width="6" height="10" aria-hidden="true" fill="currentColor">
              {[1, 5, 9].flatMap(y => [1, 5].map(x => <circle key={`${x}-${y}`} cx={x} cy={y} r="1" />))}
            </svg>
          </button>
          <button className={`step-box${s.done ? ' on' : ''}`} aria-label={s.done ? '取消完成' : '完成这一步'} aria-pressed={s.done}
            onClick={() => save(session.read().steps.map(x => x.id === s.id ? { ...x, done: !x.done } : x), '修改步骤')}>
            <IconCheck />
          </button>
          <span className="step-text">{s.text}</span>
          <button className="step-delete" aria-label={`删除步骤：${s.text}`} title="删除步骤"
            onClick={() => save(session.read().steps.filter(x => x.id !== s.id), '删除步骤')}><Icon name="x" size="xs" /></button>
        </div>
      ))}
      <div className="step-row step-adder" title="步骤只保存在电脑上">
        <span className="step-add" aria-hidden="true"><Icon name="plus" size="xs" /></span>
        <input placeholder="添加步骤" aria-label="添加步骤" maxLength={500}
          onKeyDown={e => {
            // 输入法组词 Enter 只选字；普通回车清空输入，焦点留在原处。
            if (e.key !== 'Enter' || isComposing(e)) return
            e.preventDefault()
            const text = e.currentTarget.value.trim()
            if (!text) return
            save([...session.read().steps, { id: `s${Date.now()}-${crypto.randomUUID()}`, text, done: false }], '添加步骤')
            e.currentTarget.value = ''
          }} />
        <span className="step-add-hint" aria-hidden="true">↵ 添加</span>
      </div>
      {failed && <div className="steps-failed" role="status">步骤未保存
        <button onClick={() => save(session.read().steps, '修改步骤')} aria-label="重试保存步骤">重试</button>
      </div>}
    </section>
  )
}
