import { useState, type ReactNode } from 'react'
import type { Page } from '../lib/nav'
import { PAGE_LABEL } from '../lib/nav'
import { DOMAIN_LABEL, type DomainSel } from '../lib/item'
import type { SyncSettingsView, SyncStatusView } from './SettingsView'
import { businessDateTimeParts } from '@core/domain/date.ts'
import { md, today } from '../lib/date'
import { Icon, type IconName } from './icons'
import logoUrl from '../assets/eclipse-ring-32.svg'
import { syncStatusText } from '@core/sync/status-text.ts'
import { Popover } from './Popover'

/* 侧栏（v4 §5.1 S1）：v3 的「图标栏 + 索引栏」并成一根 240px 的侧栏。
 *
 * 顶上是应用名（可拖动的窗口区），下面依次是：归属切换 → 五个页面 →
 * 本页上下文（1.4.4 B3：只剩「全部事项」的视图与清单；我的一天的月历和记录列表撤掉，
 * 月历在日历页，记录并进全部事项）→ 底部常驻同步状态行（S11）和「设置」。
 *
 * 收起成 52px：只剩图标，文字全进 title；`.side-ctx` 不渲染。
 * 归属切换收起后是一颗按钮（显示当前归属的单字，title 写全称），点开是三项的小菜单。
 * 图标一律用描边版（§9.2 S1：实心版的镂空填的是 --onbg 白，落在 --side-on 底上会露白洞）。 */

const PAGES: { key: Page; icon: IconName }[] = [
  { key: 'myday', icon: 'sun' },
  { key: 'all', icon: 'all' },
  { key: 'calendar', icon: 'cal' },
  { key: 'stats', icon: 'stats' },
  { key: 'find', icon: 'search' },
]

const DOMAINS: DomainSel[] = ['work', 'daily', 'all']
const DOMAIN_SHORT: Record<DomainSel, string> = { work: '工', daily: '日', all: '全' }

/** 收起态的归属切换（1.4.4 B3）：一颗按钮 + 弹层菜单。
 *  弹层走共享的 Popover：点外面关、Esc 关、打开时焦点进菜单、关了焦点回按钮。 */
function DomainMenuButton({ domain, onDomain }: { domain: DomainSel; onDomain: (d: DomainSel) => void }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const label = `归属：${DOMAIN_LABEL[domain]}`
  return (
    <div className="side-dom-one">
      <button type="button" className="sn dom-btn" title={`${label}（点击切换）`} aria-label={label}
        aria-haspopup="menu" aria-expanded={anchor !== null}
        onClick={e => { const b = e.currentTarget; setAnchor(prev => prev ? null : b) }}>
        <span className="short" aria-hidden="true">{DOMAIN_SHORT[domain]}</span>
      </button>
      {anchor && (
        <Popover anchor={anchor} width={148} className="dom-pop" onClose={() => setAnchor(null)}>
          <div className="picker-list" role="menu" aria-label="归属">
            {DOMAINS.map(d => (
              <button type="button" key={d} role="menuitemradio" aria-checked={d === domain}
                onClick={() => { onDomain(d); setAnchor(null) }}>
                <span>{DOMAIN_LABEL[d]}</span>
                {d === domain && <span className="tick" aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </div>
  )
}

type SyncState = 'ok' | 'run' | 'fail' | 'warn' | 'off'

/* S11：从上往下判断，先中先用 */
function syncRow(sync: SyncSettingsView | null, status: SyncStatusView | null):
  { state: SyncState; icon: IconName; text: string } | null {
  if (sync === null) return null                    // 远程浏览器拿不到 → 不渲染这一行
  if (!sync.enabled) return { state: 'off', icon: 'sync', text: '同步未开启' }
  if (status?.running) return { state: 'run', icon: 'sync', text: '正在同步…' }
  if (status?.stuck) return { state: 'warn', icon: 'warn', text: '有改动未送达' }
  const when = status && status.lastAtMs > 0
    ? (() => {
        const p = businessDateTimeParts(status.lastAtMs)
        const hm = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
        return p.date === today() ? hm : `${md(p.date)} ${hm}`
      })()
    : null
  if (status?.lastOutcome === 'FAILURE') return { state: 'fail', icon: 'warn', text: `同步失败${when ? ` · ${when}` : ''}` }
  if (sync.dryRunOnly) return { state: 'warn', icon: 'warn', text: '暂不向手机发送改动' }
  if (status?.lastOutcome === 'SUCCESS') return { state: 'ok', icon: 'sync', text: `已同步${when ? ` · ${when}` : ''}` }
  if (status?.lastOutcome === 'PARTIAL') return { state: 'warn', icon: 'sync', text: `部分同步${when ? ` · ${when}` : ''}` }
  return { state: 'off', icon: 'sync', text: '尚未同步' }
}

export function Sidebar({
  page, onPage, domain, onDomain, domainCounts, mydayCount, collapsed, onToggleCollapsed,
  ctx, sync, syncStatus, onOpenSync, onOpenSettings,
}: {
  page: Page
  onPage: (p: Page) => void
  domain: DomainSel
  onDomain: (d: DomainSel) => void
  /** 我的一天时传 mydayRemain——归属按钮上的小字「今天还剩几件」（与 v3 的 .seg 一样只在这一页显示）。
   *  载入中传 null（I3：不先显示 0 再跳成真数） */
  domainCounts?: { work: number; daily: number } | null
  /** 载入中传 undefined——不显示计数 */
  mydayCount?: number
  collapsed: boolean
  onToggleCollapsed: () => void
  /** 「本页上下文」段的内容；没有的页传 null，渲染成一块留白把底栏顶下去 */
  ctx: ReactNode
  sync: SyncSettingsView | null
  syncStatus: SyncStatusView | null
  onOpenSync: () => void
  onOpenSettings: () => void
}) {
  const row = syncRow(sync, syncStatus)
  const tip = syncStatusText(syncStatus) || row?.text || ''
  return (
    <nav className="side" aria-label="页面">
      <div className="side-tb">
        <img className="logo" src={logoUrl} width={18} height={18} alt="" draggable={false} />
        <b>闪记</b>
        <button type="button" className="ib" aria-label={collapsed ? '展开侧栏' : '收起侧栏'}
          title={collapsed ? '展开侧栏' : '收起侧栏'} onClick={onToggleCollapsed}>
          <Icon name="layout" size="s" />
        </button>
      </div>
      {/* 归属切换（原 App 的 .top-controls .seg）：收起后换成一颗按钮 + 菜单 */}
      {collapsed ? <DomainMenuButton domain={domain} onDomain={onDomain} /> : (
        <div className="side-dom segment" role="group" aria-label="归属">
          {DOMAINS.map(d => (
            <button key={d} type="button" aria-pressed={domain === d} title={DOMAIN_LABEL[d]}
              onClick={() => onDomain(d)}>
              <span className="full">{DOMAIN_LABEL[d]}</span>
              {domainCounts && d !== 'all' && <b className="ct num">{domainCounts[d]}</b>}
            </button>
          ))}
        </div>
      )}
      <div className="side-nav">
        {PAGES.map(({ key, icon }) => {
          const on = page === key
          return (
            <button key={key} type="button" className={`sn${on ? ' on' : ''}`}
              title={PAGE_LABEL[key]} aria-label={PAGE_LABEL[key]}
              aria-current={on ? 'page' : undefined}
              onClick={() => onPage(key)}>
              <Icon name={icon} size="s" />
              <span className="label">{PAGE_LABEL[key]}</span>
              {key === 'myday' && mydayCount !== undefined && <span className="ct num" aria-hidden="true">{mydayCount}</span>}
            </button>
          )
        })}
      </div>
      {!collapsed && ctx ? <nav className="side-ctx" aria-label={PAGE_LABEL[page]}>{ctx}</nav> : <div className="grow" />}
      {/* 1.4.4 B3：设置和同步状态并成一行（N01：左「设置」、右同步小字），去掉 kbd 方框，快捷键留在 title */}
      <div className="side-foot">
        <button type="button" className="sn"
          title="设置（Ctrl+,）" aria-label="设置" aria-haspopup="dialog"
          onClick={onOpenSettings}>
          <Icon name="gear" size="s" />
          <span className="label">设置</span>
        </button>
        {row && (
          <button type="button" className="side-sync" data-state={row.state}
            title={tip} aria-label={`同步：${row.text}。打开同步设置`} onClick={onOpenSync}>
            <Icon name={row.icon} size="s" />
            <span className="label num">{row.text}</span>
          </button>
        )}
      </div>
    </nav>
  )
}
