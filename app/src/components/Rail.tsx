import type { Page } from '../lib/nav'
import { PAGE_LABEL } from '../lib/nav'
import { Icon, type IconName } from './icons'
import logoUrl from '../assets/eclipse-ring-32.svg'

/* 图标栏（v3 .rail）：最上面是应用图标，下面是页面按钮，设置钉在最底部。
 *
 * 按钮只有图标、不带文字——页面名写在 title 和 aria-label 上；
 * 选中换实心图标、底色 --onbg 浮起，带 aria-current="page"。
 * 都是普通 <button>，键盘 Tab 能一个个走到。 */

const PAGES: { key: Page; icon: IconName }[] = [
  { key: 'myday', icon: 'sun' },
  { key: 'quad', icon: 'grid' },
  { key: 'calendar', icon: 'cal' },
  { key: 'all', icon: 'all' },
  { key: 'stats', icon: 'stats' },
  { key: 'find', icon: 'search' },
]

export function Rail({ page, onPage }: { page: Page; onPage: (p: Page) => void }) {
  const btn = (key: Page, icon: IconName) => {
    const on = page === key
    return (
      <button key={key} type="button" className={`ri${on ? ' on' : ''}`}
        title={PAGE_LABEL[key]} aria-label={PAGE_LABEL[key]}
        aria-current={on ? 'page' : undefined}
        onClick={() => onPage(key)}>
        <Icon name={(on ? `${icon}F` : icon) as IconName} />
      </button>
    )
  }
  return (
    <nav className="rail" aria-label="页面">
      <div className="logo"><img src={logoUrl} width={26} height={26} alt="工程记录" draggable={false} /></div>
      {PAGES.map(p => btn(p.key, p.icon))}
      <div className="grow" />
      {btn('settings', 'gear')}
    </nav>
  )
}
