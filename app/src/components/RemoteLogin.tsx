/* 远程登录页 —— 只在远程浏览器里出现
 *
 * 本机窗口走 IPC，根本到不了这里（`isRemotePage()` 判的是「没有
 * contextBridge ＋ 页面是 https」）。
 *
 * 刻意做得很朴素：这一页唯一的职责是**把口令换成一个会话**。
 * 不放「记住我」「忘记口令」之类——前者削弱 `SameSite=Strict` 的意义，
 * 后者在单人局域网应用里没有可实现的语义（没有邮箱、没有找回通道）。
 */

import { useState } from 'react'
import { login } from '../lib/http-transport'

export function RemoteLogin({ onDone }: { onDone: () => void }) {
  const [pwd, setPwd] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = (): void => {
    if (busy || !pwd) return
    setBusy(true)
    setErr('')
    void login(pwd).then(r => {
      setBusy(false)
      if (r.ok) { setPwd(''); onDone() }
      else {
        /* **失败时把口令留在框里**：多半是打错一个字符，
         * 清空只会逼人整条重打，而重打更容易再错——
         * 那又会把退避推长一级。 */
        setErr(r.message)
      }
    })
  }

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      minHeight: '100vh', padding: 24,
    }}>
      <div style={{ width: 320, maxWidth: '100%' }}>
        <h1 style={{ fontSize: 20, marginBottom: 4 }}>工程记录</h1>
        <div style={{ opacity: 0.65, fontSize: 13, marginBottom: 20 }}>
          远程访问 —— 请输入访问口令
        </div>

        <input
          className="set-input"
          type="password"
          autoFocus
          value={pwd}
          disabled={busy}
          placeholder="访问口令"
          aria-label="访问口令"
          style={{ width: '100%', marginBottom: 10 }}
          onChange={e => setPwd(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') submit() }}
        />

        <button className="btn" style={{ width: '100%' }}
          disabled={busy || !pwd} onClick={submit}>
          {busy ? '验证中…' : '进入'}
        </button>

        {err && (
          <div role="alert" style={{ marginTop: 12, fontSize: 13, color: '#c0392b' }}>
            {err}
          </div>
        )}

        <div style={{ marginTop: 24, fontSize: 12, opacity: 0.55, lineHeight: 1.7 }}>
          浏览器提示「不安全」是自签证书的正常现象，点继续即可。
          <b>但如果以后又报一次警，说明证书变了</b>，那时该问一句为什么。
        </div>
      </div>
    </div>
  )
}
