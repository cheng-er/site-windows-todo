import { Fragment, useEffect, useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent } from 'react'
import { showDangerSettings } from '../lib/dev-flags'
import { SettingsView } from './SettingsView'
import { Icon, type IconName } from './icons'
import { pushEscape } from '../lib/esc-stack'
import { useModalFocus } from '../lib/modal-focus'

export type SettingsSection = 'general' | 'capture' | 'widget' | 'remind' | 'ai' | 'sync' | 'remote' | 'backup' | 'templates' | 'status' | 'danger'

const SETTINGS_SECTIONS: { key: SettingsSection; label: string; icon: IconName; cls?: string }[] = [
  { key: 'general', label: '常规', icon: 'gear' },
  { key: 'capture', label: '随手记', icon: 'pencil' },
  { key: 'widget', label: '桌面组件', icon: 'pin' },
  { key: 'remind', label: '提醒与系统', icon: 'bell' },
  { key: 'ai', label: 'AI', icon: 'spark', cls: 'ai' },
  { key: 'sync', label: '与手机同步', icon: 'phone' },
  { key: 'remote', label: '用手机浏览器打开', icon: 'wifi' },
  { key: 'backup', label: '备份与导出', icon: 'cloud' },
  { key: 'templates', label: '模板', icon: 'all' },
  { key: 'status', label: '运行状态', icon: 'folder' },
  { key: 'danger', label: '危险操作', icon: 'warn', cls: 'danger' },
]

type SettingsDialogProps = ComponentProps<typeof SettingsView> & {
  /** 由宿主保存在本次运行的内存里，初值 general；同步入口传 sync。 */
  section: SettingsSection
  onSectionChange: (section: SettingsSection) => void
  onClose: () => void
}

export function SettingsDialog({ section, onSectionChange, onClose, ...settings }: SettingsDialogProps) {
  const sections = SETTINGS_SECTIONS.filter(group => group.key !== 'danger' || showDangerSettings())
  const currentSection = sections.some(group => group.key === section) ? section : 'general'
  const dialogRef = useRef<HTMLDivElement>(null)
  const currentNavButtonRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, currentNavButtonRef)
  useEffect(() => pushEscape(onClose), [onClose])
  useLayoutEffect(() => { if (scrollRef.current) scrollRef.current.scrollTop = 0 }, [section])

  const moveNavFocus = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(index + step + buttons.length) % buttons.length].focus()
  }

  return (
    <div className="dim" onClick={onClose}>
      <div ref={dialogRef} className="set-dlg" role="dialog" aria-modal="true"
        aria-labelledby="set-title" data-section={currentSection} tabIndex={-1}
        onClick={event => event.stopPropagation()}>
        <nav className="set-nav" aria-label="设置分组" onKeyDown={moveNavFocus}>
          <h2>设置</h2>
          {sections.map(group => (
            <Fragment key={group.key}>
              {/* 分隔线在「运行状态」前 —— 按 key 钉，不按下标钉，
                  加节才不会让线悄悄挪走（P2 线 A 加 AI 时踩过这个坑） */}
              {group.key === 'status' && <div className="sep" />}
              <button type="button" ref={currentSection === group.key ? currentNavButtonRef : undefined}
                className={`sn${currentSection === group.key ? ' on' : ''}${group.cls ? ` ${group.cls}` : ''}`}
                aria-current={currentSection === group.key ? 'true' : undefined}
                onClick={() => onSectionChange(group.key)}>
                <Icon name={group.icon} size="s" /><span className="label">{group.label}</span>
              </button>
            </Fragment>
          ))}
        </nav>
        <div className="set-main">
          <div className="set-head">
            <h3 id="set-title">{sections.find(group => group.key === currentSection)!.label}</h3>
            <button type="button" className="ib" aria-label="关闭设置" title="关闭（Esc）" onClick={onClose}>
              <Icon name="x" size="s" />
            </button>
          </div>
          <div className="set-scroll" ref={scrollRef}><SettingsView {...settings} backupSectionOpen={currentSection === 'backup'} /></div>
        </div>
      </div>
    </div>
  )
}
