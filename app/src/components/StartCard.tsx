import { useEffect, useState } from 'react'
import type { AppClient } from '@core/client.ts'
import { Icon } from './icons'

/* 「开始使用」上手提示卡（5.3）：首次使用时挂在「我的一天」空态下方、添加框上方。
 * 快捷键读 capture.settings / widget.settings 里实际生效的值，不写死；
 * 注册失败（taken / all-taken / 拿不到设置）时换成不依赖快捷键的说法。 */

interface ShortcutView {
  accelerator: string | null
  status: 'ok' | 'all-taken' | 'taken'
}

export function StartCard({ client, onOpenCaptureSettings, onOpenSync, onOpenWidget, onDismiss }: {
  /** 远程页/假后端没有 client 时，两行快捷键提示都退到不依赖快捷键的说法 */
  client: AppClient | null
  onOpenCaptureSettings: () => void
  onOpenSync: () => void
  onOpenWidget: () => void
  onDismiss: () => void
}) {
  const [capture, setCapture] = useState<ShortcutView | null>(null)
  const [widget, setWidget] = useState<ShortcutView | null>(null)

  useEffect(() => {
    if (!client) return
    let live = true
    let subscribing = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = (): void => {
      client.request<ShortcutView>('capture.settings')
        .then(v => { if (live) setCapture(v) }).catch(() => {})
      client.request<ShortcutView>('widget.settings')
        .then(v => { if (live) setWidget(v) }).catch(() => {})
    }
    /* 设置页录制快捷键走 capture.record / widget.record（写方法），
     * 订阅建立期间的初始失效并入建立后的唯一首读；后续通知合并到 300ms 重读。
     * 不清空旧状态，避免无关事项变化让快捷键文案闪回。 */
    const off = client.subscribe(reason => {
      if (!live || subscribing) return
      if (timer !== null) clearTimeout(timer)
      timer = null
      if (reason === 'resubscribe') load()
      else timer = setTimeout(() => { timer = null; load() }, 300)
    })
    subscribing = false
    load()
    return () => { live = false; off(); if (timer !== null) clearTimeout(timer) }
  }, [client])

  const captureOk = !!capture && capture.status === 'ok' && !!capture.accelerator
  const widgetOk = !!widget && widget.status === 'ok' && !!widget.accelerator

  return (
    <aside className="onboard" aria-label="开始使用">
      <h4>开始使用<button type="button" className="tbb" onClick={onDismiss}>知道了</button></h4>
      <div className="ob-row">
        <span className="ob-ic"><Icon name="pencil" size="s" /></span>
        <div className="ob-tx"><b>随手记</b>
          <span>{captureOk
            ? <>在任何软件里按 <kbd>{capture!.accelerator}</kbd>，随时记一件事。</>
            : '随手记的快捷键还没设置好。'}</span>
        </div>
        <button type="button" className="b sm" onClick={onOpenCaptureSettings}>
          {captureOk ? '更改快捷键' : '去设置'}
        </button>
      </div>
      <div className="ob-row">
        <span className="ob-ic"><Icon name="grid" size="s" /></span>
        <div className="ob-tx"><b>桌面组件</b>
          <span>{widgetOk
            ? <>按 <kbd>{widget!.accelerator}</kbd>，在桌面上显示四象限和月历。</>
            : '可以从托盘菜单打开桌面组件。'}</span>
        </div>
        <button type="button" className="b sm" onClick={onOpenWidget}>打开桌面组件</button>
      </div>
      <div className="ob-row">
        <span className="ob-ic"><Icon name="phone" size="s" /></span>
        <div className="ob-tx"><b>与手机同步</b>
          <span>填写 123 云盘账号后，手机和电脑可以互相同步。</span>
        </div>
        <button type="button" className="b sm" onClick={onOpenSync}>设置同步</button>
      </div>
    </aside>
  )
}
