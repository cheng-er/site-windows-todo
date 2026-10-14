import { useEffect, useState } from 'react'
import { Row } from '../settings-ui'
import type { AppClient } from '@core/client.ts'
import { useShortcutRecorder } from './useShortcutRecorder'
import { ShortcutMsg, ShortcutRow } from './ShortcutRow'

/* 随手记（P1 批次 7）：唤起快捷键 + 默认记到。录制规则见 ./useShortcutRecorder 文件头。 */

interface CaptureSettingsView {
  accelerator: string | null
  status: 'ok' | 'all-taken' | 'taken'
  defaultSide: 'follow' | 'work' | 'daily'
}

const CAPTURE_SIDES: { v: CaptureSettingsView['defaultSide']; label: string }[] = [
  { v: 'follow', label: '跟着主窗口' }, { v: 'work', label: '工程' }, { v: 'daily', label: '日常' },
]

export function CaptureSection({ client }: { client: AppClient | null }) {
  const [view, setView] = useState<CaptureSettingsView | null>(null)
  const rec = useShortcutRecorder<CaptureSettingsView>(client, 'capture.record', v => setView(v))

  useEffect(() => {
    if (!client) return
    let alive = true
    void client.request<CaptureSettingsView>('capture.settings')
      .then(v => { if (alive) setView(v) })
      .catch(() => { /* 拿不到就显示「只在这台电脑上可调」 */ })
    return () => { alive = false }
  }, [client])

  const configure = (defaultSide: CaptureSettingsView['defaultSide']): void => {
    if (!client) return
    void client.mutate<CaptureSettingsView>('capture.configure', { defaultSide })
      .then(setView)
      .catch(() => rec.fail('默认记到没能保存'))
  }

  const hint = view?.status === 'all-taken'
    ? '默认快捷键都被占用了，请录一个'
    : view?.status === 'taken' && view.accelerator
      ? `${view.accelerator} 这次没注册上（可能被别的软件占用），请重录一个`
      : '在任何软件里按下，弹出随手记小窗'

  return (
    <section className="set-group" id="set-capture">
      <h2>随手记</h2>
      <div className="set-card">
      <Row label="唤起快捷键" hint={hint}>
        <ShortcutRow view={view} recording={rec.recording} onToggle={rec.toggle} />
      </Row>
      <ShortcutMsg msg={rec.msg} />
      <Row label="默认记到" hint="跟着主窗口当前所在的一边；问题一律归工程">
        {client && view ? (
          <span className="segment" role="group" aria-label="默认记到">
            {CAPTURE_SIDES.map(o => (
              <button key={o.v} aria-pressed={view.defaultSide === o.v} onClick={() => configure(o.v)}>{o.label}</button>
            ))}
          </span>
        ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
      </Row>
      </div>
    </section>
  )
}
