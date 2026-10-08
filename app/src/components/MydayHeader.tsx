import { isoWeek, type MydayView } from '../lib/nav'
import { TbSlot } from './TbSlot'
import { Icon } from './icons'

/** 同一页的两种视图共用标题与现有分段选择；日期操作只属于列表视图。 */
export function MydayHeader({ view, day, isToday, count, onView, onBackToday }: {
  view: MydayView
  day: string
  isToday: boolean
  count: number
  onView: (view: MydayView) => void
  onBackToday: () => void
}) {
  return <TbSlot>
    <h1 className="tb-title">我的一天</h1>
    <span className="tb-sub">{view === 'quad' ? `全部未完成 · ${count} 条` : `第 ${isoWeek(day)} 周`}</span>
    <span className="tb-tools">
      {view === 'list' && !isToday && <button type="button" className="tbb tool" onClick={onBackToday}>
        <Icon name="sun" size="s" />回到今天
      </button>}
      <span className="segment" role="group" aria-label="我的一天视图">
        <button type="button" aria-pressed={view === 'list'} onClick={() => onView('list')}>列表</button>
        <button type="button" aria-pressed={view === 'quad'} onClick={() => onView('quad')}>四象限</button>
      </span>
    </span>
  </TbSlot>
}
