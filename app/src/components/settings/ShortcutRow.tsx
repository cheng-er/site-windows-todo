/** 录制行内 UI：kbd 显示当前键 + 重新录制按钮 + 消息。两节共用。
 *  msg 摆在 Row 外面（set-callout 本来就是整行 callout），不在 value 区里挤。 */
export function ShortcutRow({ view, recording, onToggle }: {
  view: { accelerator: string | null } | null
  recording: boolean
  onToggle: () => void
}) {
  return view ? (
    <>
      {recording && <span className="set-value">请按下新的组合键…（Esc 取消）</span>}
      {view.accelerator && (
        <span className="set-chips" aria-label={`当前快捷键 ${view.accelerator}`}>
          <span className="ch">{view.accelerator.split('+').map(k => <kbd key={k}>{k}</kbd>)}</span>
        </span>
      )}
      <button className="btn" onClick={onToggle}>
        {recording ? '取消' : '重新录制'}
      </button>
    </>
  ) : <span className="set-value set-muted">只在这台电脑上可调</span>
}

export function ShortcutMsg({ msg }: { msg: { ok: boolean; text: string } | null }) {
  if (!msg) return null
  return <div className={`set-callout${msg.ok ? '' : ' err'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>
}
