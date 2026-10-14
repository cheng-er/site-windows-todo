import { useState } from 'react'
import { Row, Toggle } from '../settings-ui'
import type { ReminderSettingsView } from '../../lib/queries'

/** 提醒（批次 6）：真设置，存 meta、只在本机、不同步（从 SettingsView 原样搬出）。
 *  reminder 为 null（远程页/还没拉回来）时整节禁用——不留「点了没反应」的假开关。 */
export function RemindSection({ reminder, onReminderConfigure }: {
  reminder?: ReminderSettingsView | null
  onReminderConfigure?: (patch: Record<string, unknown>) => void
}) {
  /* 「稍后」预设的编辑区：平时只显示一排小标，点「改」展开。
   * 编辑结果整组提交——预设之间的顺序就是数字键位，不能单条乱换。 */
  const [editSnooze, setEditSnooze] = useState(false)

  const commitSnooze = (i: number, patch: { minutes?: number; hour?: number; minute?: number }): void => {
    if (!reminder) return
    onReminderConfigure?.({ snooze: reminder.snooze.map((o, k) => (k === i ? { ...o, ...patch } : o)) })
  }
  const commitSnoozeTime = (i: number, v: string): void => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(v)
    if (m) commitSnooze(i, { hour: Number(m[1]), minute: Number(m[2]) })
  }

  return (
        <section className="set-group" id="set-remind">
          <h2>提醒</h2>
          <div className="set-callout">
            以下设置只对这台电脑生效。手机端的提醒需要在手机上单独设置。
          </div>
          <div className="set-card">
          <Row label="没理会时再响"
            hint="提醒卡片弹出后没理会，就隔一会儿再弹一次；弹满次数还没理会就标「提醒没回应」，托盘上挂小点">
            {reminder ? (
              <span className="set-inline">
                每
                <input className="set-input" type="number" min={1} max={1440}
                  defaultValue={reminder.renotifyEveryMin} key={`e${reminder.renotifyEveryMin}`}
                  onBlur={e => onReminderConfigure?.({ renotifyEveryMin: Number(e.target.value) })} />
                分钟，最多
                <input className="set-input" type="number" min={1} max={10}
                  defaultValue={reminder.renotifyMax} key={`m${reminder.renotifyMax}`}
                  onBlur={e => onReminderConfigure?.({ renotifyMax: Number(e.target.value) })} />
                次
              </span>
            ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          <Row label="「稍后」选项" hint="提醒卡片上按 1～5 选；改完立即生效">
            {reminder ? (
              <span className="set-actions">
                <span className="set-chips">
                  {reminder.snoozeLabels.map((l, i) => (
                    <span className="ch" key={`${i}:${l}`}><kbd>{i + 1}</kbd>{l}</span>
                  ))}
                </span>
                <button className="btn" onClick={() => setEditSnooze(v => !v)}>
                  {editSnooze ? '收起' : '改'}
                </button>
              </span>
            ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          {editSnooze && reminder && (
            <div className="set-edit">
              {reminder.snooze.map((o, i) => (
                <div className="snz" key={i}>
                  <kbd>{i + 1}</kbd>
                  {o.kind === 'minutes' ? (
                    <>再过
                      <input className="set-input" type="number" min={1} max={43200}
                        defaultValue={o.minutes} key={`${i}-m${o.minutes}`}
                        onBlur={e => commitSnooze(i, { minutes: Number(e.target.value) })} />
                      分钟</>
                  ) : (
                    <>{o.kind === 'todayAt' ? '今天' : '明天'}
                      <input className="set-input" type="time"
                        defaultValue={`${String(o.hour ?? 0).padStart(2, '0')}:${String(o.minute ?? 0).padStart(2, '0')}`}
                        key={`${i}-t${o.hour}:${o.minute}`}
                        onBlur={e => commitSnoozeTime(i, e.target.value)} /></>
                  )}
                  <span className="set-muted">卡片上显示「{reminder.snoozeLabels[i]}」</span>
                </div>
              ))}
            </div>
          )}
          <Row label="早上汇总" hint="每天到点弹一条汇总卡：今天的事、今天的提醒、之前没做完的">
            {reminder ? (
              <>
                <input className="set-input" type="time"
                  defaultValue={reminder.morningAt} key={`a${reminder.morningAt}`}
                  onBlur={e => { if (e.target.value) onReminderConfigure?.({ morningAt: e.target.value }) }} />
                <Toggle on={reminder.morningOn} label="早上汇总"
                  onChange={v => onReminderConfigure?.({ morningOn: v })} />
              </>
            ) : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          <Row label="系统通知" hint="弹提醒卡片的同时发一条 Windows 通知；点通知会把卡片叫到最前。关了它只弹卡片">
            {reminder
              ? <Toggle on={reminder.osNotify} label="系统通知"
                  onChange={v => onReminderConfigure?.({ osNotify: v })} />
              : <span className="set-value set-muted">只在这台电脑上可调</span>}
          </Row>
          </div>
        </section>
  )
}
