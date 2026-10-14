import { useEffect, useRef, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { captureShortcutProblem } from '@core/types.ts'
import { comboFromKey } from '../../capture/logic'

/* ── 随手记（P1 批次 7）──────────────────────────────────────────
 * 照 v3 `#set/general` 的「随手记」两行：唤起快捷键（显示 + 重新录制）、默认记到。
 * 设置存在 main 的 meta 里，只在本机、不同步；读写走 capture.settings / capture.configure /
 * capture.record（全是 local-only），做法同提醒一节。
 *
 * 录制：
 *   · 格式规矩只有一处——core 的 captureShortcutProblem（main 注册前也用它）；
 *   · 合格就立刻交给 main 试注册：成功就换，失败当场提示「X 已被别的软件占用，换一个」，
 *     旧的原样生效、继续录制；Esc 取消；
 *   · 被别的软件用系统热键拿走的组合，按下那一下根本到不了页面，main 也就没机会试注册：
 *       - 松开能收到的，松开时补认一次（keydown 已经认过的不重复发）；
 *       - 按下、松开都收不到的（实机：Ctrl+Alt+Space），页面只看得见修饰键起落——
 *         这时当场提示「只收到了 Ctrl+Alt…多半已被别的软件占用，换一个」。 */

/** 快捷键录制：试注册→成功换/失败报，全按 captureShortcutProblem 的规矩走。
 *  随手记和桌面组件共用这一个——方法名是唯一的区别。 */
export function useShortcutRecorder<V extends { accelerator: string | null; status: string }>(
  client: AppClient | null,
  method: 'capture.record' | 'widget.record',
  apply: (v: V, ticket?: number) => void,
  /** 可选：发出录制写入时领一张版本票，回包连票一起交给 apply（桌面组件节用它统一读写版本号）。 */
  begin?: () => number,
  /** 桌面组件的 RPC 写失败走全局通知；随手记沿用录制行提示。 */
  onFailure?: () => void,
) {
  const [recording, setRecording] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const seenDown = useRef(new Set<string>())
  const busy = useRef(false)
  /* apply 是调用处现写的 lambda，存 ref——不让它进 effect 依赖里反复拆装监听 */
  const applyRef = useRef(apply)
  const beginRef = useRef(begin)
  const failureRef = useRef(onFailure)
  useEffect(() => { applyRef.current = apply; beginRef.current = begin; failureRef.current = onFailure })

  useEffect(() => {
    if (!recording || !client) return
    const attempt = (combo: string): void => {
      const why = captureShortcutProblem(combo)
      if (why) { setMsg({ ok: false, text: why }); return }
      if (busy.current) return
      busy.current = true
      const ticket = beginRef.current?.()
      void client.mutate<{ ok: boolean; message?: string; settings: V }>(
        method, { accelerator: combo })
        .then(r => {
          applyRef.current(r.settings, ticket)
          if (r.ok) {
            setRecording(false)
            setMsg({ ok: true, text: `已换成 ${combo}，立即生效` })
          } else {
            setMsg({ ok: false, text: `${combo} 没注册上，换一个` })
          }
        })
        .catch(() => {
          if (failureRef.current) failureRef.current()
          else setMsg({ ok: false, text: '没录上，再试一次' })
        })
        .finally(() => { busy.current = false })
    }
    /* 这一轮（从第一个修饰键按下到全部松开）见过哪些修饰键、有没有见到普通键 */
    let mods = new Set<string>()
    let sawKey = false
    const onDown = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') { setRecording(false); setMsg(null); return }
      const mod = MOD_OF[e.key]
      if (mod) { mods.add(mod); return }
      sawKey = true
      const combo = comboFromKey(e)
      if (!combo) return
      seenDown.current.add(e.code)
      attempt(combo)
    }
    const onUp = (e: KeyboardEvent): void => {
      if (e.code && seenDown.current.has(e.code)) { seenDown.current.delete(e.code); return }
      const combo = comboFromKey(e)
      if (combo) {
        sawKey = true
        e.preventDefault()
        attempt(combo)
        return
      }
      /* 修饰键全松开了、整轮一个普通键都没见到：按下和松开都被别的软件的系统热键吞了
       * （这类组合根本到不了页面，main 也就没机会试注册）——当场说一声 */
      if (MOD_OF[e.key] && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const seen = CAPTURE_MOD_ORDER.filter(m => mods.has(m))
        if (!sawKey && (mods.has('Ctrl') || mods.has('Alt'))) {
          setMsg({ ok: false, text: `只检测到 ${seen.join('+')}。这个组合可能已被其他软件占用，请换一个。` })
        }
        mods = new Set()
        sawKey = false
      }
    }
    seenDown.current.clear()
    window.addEventListener('keydown', onDown, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      window.removeEventListener('keydown', onDown, true)
      window.removeEventListener('keyup', onUp, true)
    }
  }, [recording, client, method])

  return {
    recording,
    toggle: () => { setMsg(null); setRecording(r => !r) },
    msg,
    /* 非录制的写失败也走这条 callout（默认记到/组件设置没落库——r2-N3 恢复提示） */
    fail: (text: string) => { setMsg({ ok: false, text }) },
  }
}

/** 修饰键：KeyboardEvent.key → 组合键写法里的名字 */
const MOD_OF: Record<string, string> = { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift' }
const CAPTURE_MOD_ORDER = ['Ctrl', 'Alt', 'Shift']
