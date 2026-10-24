/* 「关于」里的第三方许可声明（1.7 W4）。
 *
 * 声明文本由 build/third-party-notices.mjs 在正式构建时生成，和页面一起落在
 * dist/renderer/third-party-notices.txt；这里用相对路径 fetch，开发模式没有这个文件时
 * 显示固定提示，不把异常原文上屏。
 *
 * 焦点与关闭沿用设置页现有约定：Esc 关、焦点在关闭按钮上、关闭后回到触发按钮
 * （useModalFocus 记录 opener）。 */
import { useEffect, useRef, useState } from 'react'
import { pushEscape } from '../../lib/esc-stack'
import { useModalFocus } from '../../lib/modal-focus'

type NoticesState =
  | { status: 'loading' }
  | { status: 'ready'; text: string }
  | { status: 'error' }

export function ThirdPartyNotices({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<NoticesState>({ status: 'loading' })
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  useModalFocus(dialogRef, closeRef)
  useEffect(() => pushEscape(onClose), [onClose])

  useEffect(() => {
    let alive = true
    void fetch('./third-party-notices.txt')
      .then(response => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.text()
      })
      .then(text => { if (alive) setState({ status: 'ready', text }) })
      .catch(error => {
        console.warn('第三方声明读取失败：', error)
        if (alive) setState({ status: 'error' })
      })
    return () => { alive = false }
  }, [])

  return (
    <div className="dim" onClick={onClose}>
      <div ref={dialogRef} tabIndex={-1} className="dlg notices-dlg" role="dialog" aria-modal="true"
        aria-label="第三方声明" aria-busy={state.status === 'loading'}
        onClick={event => event.stopPropagation()}>
        <h3>第三方声明</h3>
        {state.status === 'loading' && <p className="sub">正在读取…</p>}
        {state.status === 'error' && <p className="sub">开发版未生成第三方声明，正式版构建时生成</p>}
        {state.status === 'ready' && <pre className="notices-text">{state.text}</pre>}
        <div className="acts">
          <button type="button" className="b ghost lg" ref={closeRef} onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  )
}
