/* 左栏图标。每个都有 outline / 实心两态——选中时切实心。
 *
 * 做法说明：不用两套 svg 文件（Todo清单 是 icon-repeat + icon-repeat-active 两个文件），
 * 而是同一份 path 靠 fill / stroke 切换。少一半资产，颜色跟着 currentColor 走，
 * 深色主题不用另配。 */

type P = { filled?: boolean }

const S = (filled?: boolean) => ({
  fill: filled ? 'currentColor' : 'none',
  stroke: 'currentColor',
  strokeWidth: filled ? 0 : 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
})

/** 我的一天 */
export const IconSun = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="4.2" {...S(filled)} />
    <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none">
      <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2" />
      <path d="M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6" />
    </g>
  </svg>
)

/** 今天 */
export const IconToday = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3.2" y="4.8" width="17.6" height="16" rx="2.4" {...S(filled)} />
    <path d="M3.2 9.4h17.6" stroke={filled ? 'var(--bg-sunken)' : 'currentColor'} strokeWidth="1.6" fill="none" />
    <path d="M7.8 2.8v3.4M16.2 2.8v3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    <circle cx="12" cy="14.8" r="2" fill={filled ? 'var(--bg-sunken)' : 'currentColor'} />
  </svg>
)

/** 计划内 */
export const IconPlan = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3.2" y="4.8" width="17.6" height="16" rx="2.4" {...S(filled)} />
    <path d="M3.2 9.4h17.6" stroke={filled ? 'var(--bg-sunken)' : 'currentColor'} strokeWidth="1.6" fill="none" />
    <path d="M7.8 2.8v3.4M16.2 2.8v3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    <g fill={filled ? 'var(--bg-sunken)' : 'currentColor'}>
      <rect x="6.6" y="12" width="3" height="2.4" rx=".8" />
      <rect x="11.4" y="12" width="3" height="2.4" rx=".8" />
      <rect x="6.6" y="16" width="3" height="2.4" rx=".8" />
      <rect x="11.4" y="16" width="3" height="2.4" rx=".8" />
    </g>
  </svg>
)

/** 全部 */
export const IconAll = ({ filled }: P) =>
  filled ? (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <rect x="3" y="5" width="18" height="3" rx="1.5" />
      <rect x="3" y="10.5" width="18" height="3" rx="1.5" />
      <rect x="3" y="16" width="12" height="3" rx="1.5" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
      <path d="M4 6.5h16M4 12h16M4 17.5h10" />
    </svg>
  )

/** 已闭环 */
export const IconDone = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.6" {...S(filled)} />
    <path d="M8.2 12.3l2.7 2.7 5-5.4"
      fill="none" stroke={filled ? 'var(--bg-sunken)' : 'currentColor'}
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

/** 问题 */
export const IconIssue = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 3.4v17.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
    <path d="M6 4.4h11.8l-2.6 4 2.6 4H6z" {...S(filled)} />
  </svg>
)

/** 待办 —— 用清单行那个圆圈本身，语义直接对上 */
export const IconTask = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.2" {...S(filled)} strokeWidth={filled ? 0 : 1.7} />
    {filled && (
      <path d="M8.4 12.3l2.6 2.6 4.8-5.2"
        fill="none" stroke="var(--bg-sunken)" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" />
    )}
  </svg>
)

/** 记录 —— 记录 58/96 带照片，用图片语义比"便签"更准 */
export const IconNote = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="3.2" y="5" width="17.6" height="14" rx="2.4" {...S(filled)} />
    <path d="M3.6 16l4.6-4.2 3.4 3 3-2.6 5.8 5"
      fill="none" stroke={filled ? 'var(--bg-sunken)' : 'currentColor'}
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="9" cy="9.6" r="1.5" fill={filled ? 'var(--bg-sunken)' : 'currentColor'} />
  </svg>
)

/** 统计 */
export const IconStats = ({ filled }: P) =>
  filled ? (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <rect x="3.5" y="12" width="4.4" height="8.5" rx="1.4" />
      <rect x="9.8" y="7.5" width="4.4" height="13" rx="1.4" />
      <rect x="16.1" y="3.5" width="4.4" height="17" rx="1.4" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinejoin="round">
      <rect x="3.5" y="12" width="4.4" height="8.5" rx="1.4" />
      <rect x="9.8" y="7.5" width="4.4" height="13" rx="1.4" />
      <rect x="16.1" y="3.5" width="4.4" height="17" rx="1.4" />
    </svg>
  )

/** 设置 */
export const IconSettings = ({ filled }: P) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="8.2" {...S(filled)} strokeWidth={filled ? 0 : 1.6} />
    <circle cx="12" cy="12" r="3.1" fill={filled ? 'var(--bg-sunken)' : 'none'}
      stroke={filled ? 'none' : 'currentColor'} strokeWidth="1.6" />
  </svg>
)

export const IconSearch = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.6-3.6" />
  </svg>
)

/** 勾。改到第四版了，把结论和量过的数写在这，免得再来一轮：
 *
 *  v1 `M5 13l4 4L19 7`               短/长 = 0.40，短臂太短
 *  v2 `M4.5 12.2L9.5 17.2L19.5 6.7`  比例 0.49，几何居中，但看着偏右
 *  v3 向左补偿 0.4 单位               仍不够——方向就错了
 *  v4 本版                            缩小 + 严格几何居中
 *
 *  v2/v3 偏右的真正原因不是位置，是**右端点在上方**：勾在圆里是斜着往外顶的，
 *  右端离圆心 8.5 单位、左端只有 7.6，所以右边到圈线只剩 1.43px、左边有 2.03px。
 *  补偿位置治不了这个，缩小才行。
 *
 *  v4 的约束（改动前先核对）：
 *    · 包围盒 x 6.0→18.0 中心 12.0，y 8.4→15.6 中心 12.0 —— 上下左右都严格居中
 *    · 圆头圆角的墨迹 = 几何包围盒四周各外扩半个描边，所以包围盒居中 = 墨迹居中
 *    · 短/长 = 0.52
 *
 */
export const IconCheck = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 12L10.2 15.6L18 8.4" />
  </svg>
)
