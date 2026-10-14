import { useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { showsDetail, type Page } from '../lib/nav'
import type { ToastFn } from '../lib/assist'

export interface SelectionReconcileInput {
  selectedId: string | null
  setSelectedId: Dispatch<SetStateAction<string | null>>
  page: Page
  /** 列表还在载入：旧结果集先亮着，不结算 */
  loading: boolean
  query: string
  /** useDeferredValue(query)：追平 query 之前不结算 */
  deferredQuery: string
  /** 选中对账用的范围（App 的 detailScope） */
  scope: readonly { id: string }[]
  /** 通知定位的目标 id。由 App 的通知定位写入；落空时本 hook 清掉并提示一句。 */
  noticeId: RefObject<string | null>
  toast: ToastFn
  /** 焦点确实丢了时的接手（App 传 focusRowOrList：原行还在回原行，不在落列表容器） */
  refocus: (id: string | null) => void
}

/** 选中与结果集对账（M4），连同对账关掉详情后的替代焦点。从 App 原样搬出。 */
export function useSelectionReconcile({
  selectedId, setSelectedId, page, loading, query, deferredQuery, scope, noticeId, toast, refocus,
}: SelectionReconcileInput): void {
  /* 对账关掉详情后的替代焦点（M4）。
   * 焦点若原本在详情里（标题框、日期弹层……），会随详情一起卸掉、掉到 body——
   * 不只通知落空（第三轮复检 C1），数据变化让条目流出结果集
   * （同步改了状态、被删掉）也一样（P1 批次 1）。
   * **不在对账那一刻判**：条目只是改了状态时，那一刻详情还挂着、焦点还在标题框里；
   * setSelectedId(null) 引起的卸载要到后面那次提交才发生，跟下一帧谁先到没有保证。
   * 所以对账只记下 id，等 selectedId 真变成 null 的那次提交（详情已卸载）之后，
   * 下一帧再看：焦点确实丢了才接手，按 focusRowOrList 的约定落回列表（日历页落日历）；
   * 焦点在搜索框、筛选按钮这类还能用的控件上就不动。
   * 切到统计/设置页的关闭不记 id，焦点归新页面管。
   * **必须声明在对账 effect 之前**：同一次提交里 effect 按声明顺序跑——
   * 放在后面，会在「选中刚变成通知目标」那次提交里把对账刚记下的 id 当场吃掉。
   * 抽成 hook 后这条照旧成立：两段 effect 在本 hook 里保持这个先后顺序，不要调换。 */
  const closedByReconcile = useRef<string | null>(null)
  useEffect(() => {
    const lost = closedByReconcile.current
    closedByReconcile.current = null
    if (lost === null || selectedId !== null) return
    requestAnimationFrame(() => {
      const a = document.activeElement
      if (!a || a === document.body) refocus(lost)
    })
    // refocus 只在下一帧里读；App 传的是模块级函数，不进依赖表，时机与搬出前一致
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId])

  /* ── 选中与结果集对账（M4）───────────────────────────────
   * 详情面板必须属于当前结果集合：切页/换视图/改筛选/条目流出集合，
   * 都按这张表结算——还在就保留（含收进已闭环分组的），不在了才关掉。
   * **加载中不结算**：旧结果集先亮着，等数据到了再判，免得闪一下空。 */
  useEffect(() => {
    if (!selectedId) return
    if (!showsDetail(page)) { setSelectedId(null); return }
    if (loading) return
    /* query 走 deferredQuery——通知定位「清搜索→选中」与
     * 旧 deferredQuery 还在用的那一帧会撞车：对账若抢在
     * 筛选真正清空前跑，会把刚选中的目标又关掉。
     * 等 deferredQuery 追平了再结算。 */
    if (deferredQuery !== query) return
    if (!scope.some(i => i.id === selectedId)) {
      /* 通知定位落空：只多这一句提示。焦点处理与其它原因共用——见上面的替代焦点 effect。 */
      if (noticeId.current === selectedId) {
        noticeId.current = null
        toast('这条事项已不在列表中（可能已删除）')
      }
      closedByReconcile.current = selectedId
      setSelectedId(null)
    }
  }, [page, selectedId, loading, scope, toast, deferredQuery, query, setSelectedId, noticeId])
}
