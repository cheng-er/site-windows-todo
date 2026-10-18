/* 图标 —— v3 渲染稿脚本里的 `P` 表（docs/assets/mockups/v3-全套.html）
 *
 * 24 格、圆头、描边按尺寸分档：常规 20px/1.6、s 16px/1.8、xs 14px/2.1（v3 svg.i / .s / .xs）。
 * 选中切实心：同名加 F 的那一版；实心上的镂空用 --onbg（选中底色）填，
 * 所以镂空处永远和选中按钮的底一致，不用另配颜色。
 *
 * 只收本批界面用得到的形状；AI、语音、四象限这些留给后面的批次再加。
 */

import type { CSSProperties, ReactElement } from 'react'

const FILL = { fill: 'currentColor', stroke: 'none' } as const
/* 用 style 而不是 fill 属性写 var()：属性里的 var() 各浏览器支持不一，style 一定生效 */
const CUT: CSSProperties = { fill: 'var(--onbg)', stroke: 'none' }

const P = {
  sun: <><circle cx="12" cy="12" r="4.2" /><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6" /></>,
  sunF: <><circle cx="12" cy="12" r="4.6" {...FILL} /><path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4L17 7M7 17l-1.6 1.6" /></>,
  /* 四象限：四个小方块。实心版镂空出方框，镂空色跟选中底色走（同 gearF 的做法）。 */
  grid: <><rect x="4" y="4" width="7" height="7" rx="1.6" /><rect x="13" y="4" width="7" height="7" rx="1.6" /><rect x="4" y="13" width="7" height="7" rx="1.6" /><rect x="13" y="13" width="7" height="7" rx="1.6" /></>,
  gridF: <><rect x="3.4" y="3.4" width="7.6" height="7.6" rx="1.9" {...FILL} /><rect x="13" y="3.4" width="7.6" height="7.6" rx="1.9" {...FILL} /><rect x="3.4" y="13" width="7.6" height="7.6" rx="1.9" {...FILL} /><rect x="13" y="13" width="7.6" height="7.6" rx="1.9" {...FILL} /></>,
  cal: <><rect x="3.2" y="4.8" width="17.6" height="16" rx="2.4" /><path d="M3.2 9.4h17.6M7.8 2.8v3.4M16.2 2.8v3.4" /><g {...FILL}><rect x="6.6" y="12" width="3" height="2.4" rx=".8" /><rect x="11.4" y="12" width="3" height="2.4" rx=".8" /><rect x="6.6" y="16" width="3" height="2.4" rx=".8" /></g></>,
  calF: <><rect x="3.2" y="4.8" width="17.6" height="16" rx="2.4" {...FILL} /><path d="M3.2 9.4h17.6" style={{ stroke: 'var(--onbg)' }} /><path d="M7.8 2.8v3.4M16.2 2.8v3.4" /><g style={CUT}><rect x="6.6" y="12" width="3" height="2.4" rx=".8" /><rect x="11.4" y="12" width="3" height="2.4" rx=".8" /><rect x="6.6" y="16" width="3" height="2.4" rx=".8" /></g></>,
  all: <path d="M4 6.5h16M4 12h16M4 17.5h10" />,
  allF: <g {...FILL}><rect x="3" y="5" width="18" height="3" rx="1.5" /><rect x="3" y="10.5" width="18" height="3" rx="1.5" /><rect x="3" y="16" width="12" height="3" rx="1.5" /></g>,
  stats: <><rect x="3.5" y="12" width="4.4" height="8.5" rx="1.4" /><rect x="9.8" y="7.5" width="4.4" height="13" rx="1.4" /><rect x="16.1" y="3.5" width="4.4" height="17" rx="1.4" /></>,
  statsF: <g {...FILL}><rect x="3.5" y="12" width="4.4" height="8.5" rx="1.4" /><rect x="9.8" y="7.5" width="4.4" height="13" rx="1.4" /><rect x="16.1" y="3.5" width="4.4" height="17" rx="1.4" /></g>,
  gear: <><circle cx="12" cy="12" r="8.2" /><circle cx="12" cy="12" r="3.1" /></>,
  gearF: <><circle cx="12" cy="12" r="8.6" {...FILL} /><circle cx="12" cy="12" r="3.1" style={CUT} /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.6-3.6" /></>,
  searchF: <><circle cx="11" cy="11" r="7" strokeWidth="2.4" /><path d="M20 20l-3.6-3.6" strokeWidth="2.4" /></>,
  flag: <path d="M6 3.4v17.2M6 4.4h11.8l-2.6 4 2.6 4H6z" />,
  flagF: <><path d="M6 3.4v17.2" /><path d="M6 4.4h11.8l-2.6 4 2.6 4H6z" {...FILL} /></>,
  photo: <><rect x="3.2" y="5" width="17.6" height="14" rx="2.4" /><path d="M3.6 16l4.6-4.2 3.4 3 3-2.6 5.8 5" /><circle cx="9" cy="9.6" r="1.5" /></>,
  shot: <><path d="M4 8.5V6.5a2.5 2.5 0 0 1 2.5-2.5h2M15.5 4h2A2.5 2.5 0 0 1 20 6.5v2M20 15.5v2a2.5 2.5 0 0 1-2.5 2.5h-2M8.5 20h-2A2.5 2.5 0 0 1 4 17.5v-2" /><path d="M8.5 12h7M12 8.5v7" /></>,
  rec: <><path d="M6 3.5h9l3.5 3.5v12.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z" /><path d="M8.5 11h7M8.5 14.5h7M8.5 18h4" /></>,
  check: <path d="M6 12l4.2 3.6L18 8.4" />,
  bell: <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.6 2.2H4.4zM10 21.2h4" />,
  due: <path d="M7 3.5h10M7 20.5h10M8 3.5c0 4.2 4 5.2 4 8.5 0-3.3 4-4.3 4-8.5M8 20.5c0-4.2 4-5.2 4-8.5 0 3.3 4 4.3 4 8.5" />,
  more: <><circle cx="6" cy="12" r="1.6" {...FILL} /><circle cx="12" cy="12" r="1.6" {...FILL} /><circle cx="18" cy="12" r="1.6" {...FILL} /></>,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  plus: <path d="M12 5v14M5 12h14" />,
  hist: <path d="M4.4 12a7.6 7.6 0 1 0 2.2-5.4M4.2 4.2v3.9h3.9M12 8v4.3l2.9 1.8" />,
  chev: <path d="M9.5 6l6 6-6 6" />,
  chevD: <path d="M6 9.5l6 6 6-6" />,
  chevL: <path d="M14.5 6l-6 6 6 6" />,
  moon: <path d="M19.5 14.6A7.8 7.8 0 0 1 9.4 4.5a7.8 7.8 0 1 0 10.1 10.1z" />,
  pencil: <><path d="M12 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V12" /><path d="M17.6 3.6l2.8 2.8-7.6 7.6-3.6.8.8-3.6z" /></>,
  warn: <><path d="M12 4.2l8.6 15H3.4z" /><path d="M12 10v4M12 16.8v.1" /></>,
  layout: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>,
  repeat: <path d="M5 9a6 6 0 0 1 10.6-3.5L18 8M18 4v4h-4M19 15a6 6 0 0 1-10.6 3.5L6 16M6 20v-4h4" />,
  open: <path d="M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V14M14 5h5v5M19 5l-8 8" />,
  copy: <><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5" /><path d="M15.5 8.5V6.5A2.5 2.5 0 0 0 13 4H6.5A2.5 2.5 0 0 0 4 6.5V13a2.5 2.5 0 0 0 2.5 2.5h2" /></>,
  cloud: <path d="M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.2 4.7 4.7 0 0 0 7 18.5z" />,
  phone: <><rect x="7" y="2.8" width="10" height="18.4" rx="2.4" /><path d="M11 18h2" /></>,
  folder: <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />,
  trash: <path d="M4.5 6.5h15M9.5 6.5V4.8a1.3 1.3 0 0 1 1.3-1.3h2.4a1.3 1.3 0 0 1 1.3 1.3v1.7M6.5 6.5l.8 12.2a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8l.8-12.2" />,
  export: <path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />,
  power: <path d="M12 3.5v8M7.2 6.3a7 7 0 1 0 9.6 0" />,
  wifi: <><path d="M4 9.5a12 12 0 0 1 16 0M7 12.8a7.5 7.5 0 0 1 10 0M10 16a3 3 0 0 1 4 0" /><circle cx="12" cy="19" r=".8" /></>,
  /* v4 新增（路径照 v4-opt 设计稿 ICON 表）：详情停靠开关、筛选、多选、同步 */
  panelR: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></>,
  filter: <path d="M4 5.5h16l-6.2 7.3v5.4l-3.6 1.8v-7.2z" />,
  multi: <path d="M4 6.6l1.8 1.8L9 5.2M4 15.6l1.8 1.8L9 14.2M12.5 7h7.5M12.5 16h7.5" />,
  sync: <path d="M19 12a7 7 0 0 1-12.2 4.7M5 12a7 7 0 0 1 12.2-4.7M17.6 3.8v3.8h-3.8M6.4 20.2v-3.8h3.8" />,
  /* AI（P2 线 A）：四芒星 + 一颗小星。设置导航用，配 --ai 紫色。 */
  spark: <><path d="M11 4.2l1.7 4.4 4.4 1.7-4.4 1.7L11 16.4l-1.7-4.4-4.4-1.7 4.4-1.7z" /><path d="M18 14.8l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" /></>,
  sparkF: <path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8zM18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" style={FILL} />,
  /* 桌面组件（P4）：图钉。空心 = 未置顶；实心+底色 = 置顶中。
   * 形状照渲染稿的 16px 图钉放大到 24 网格，描边风格与整表一致。 */
  pin: <path d="M14.7 3.1l6.2 6.2-1.8.8-3.5 3.5.4 4-1.5 1.5-3.9-3.9-4.9 4.9-.9-.9 4.9-4.9-3.9-3.9 1.5-1.5 4 .4 3.5-3.5z" />,
  pinF: <path d="M14.7 3.1l6.2 6.2-1.8.8-3.5 3.5.4 4-1.5 1.5-3.9-3.9-4.9 4.9-.9-.9 4.9-4.9-3.9-3.9 1.5-1.5 4 .4 3.5-3.5z" {...FILL} />,
  /* 待办表格（1.6 段 1）：表头图标。路径照方向稿 ICON 表，描边风格与整表一致。 */
  text: <path d="M4 18L9 6l5 12M5.8 14h6.4M16 11.5c.6-.9 1.5-1.3 2.5-1.3 1.6 0 2.5 1 2.5 2.6V18M21 14.6c-3.8-.2-5.5.6-5.5 2 0 .9.7 1.6 1.9 1.6 1.7 0 3.6-1.2 3.6-3.6" />,
  status: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" /></>,
  tag: <><path d="M3.8 12.3V5a1.2 1.2 0 0 1 1.2-1.2h7.3l8 8a1.2 1.2 0 0 1 0 1.7l-7.3 7.3a1.2 1.2 0 0 1-1.7 0z" /><circle cx="8.3" cy="8.3" r="1.4" /></>,
  cols: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.2 4.5v15M14.8 4.5v15" /></>,
  sort: <path d="M7 4v16M3.5 7.5L7 4l3.5 3.5M17 20V4M13.5 16.5L17 20l3.5-3.5" />,
  group: <><rect x="3.5" y="4" width="17" height="6" rx="1.8" /><rect x="3.5" y="14" width="17" height="6" rx="1.8" /></>,
} satisfies Record<string, ReactElement>

export type IconName = keyof typeof P

/** 尺寸档：md = 20px、s = 16px、xs = 14px（与 v3 的 svg.i / .i.s / .i.xs 一致） */
export function Icon({ name, size = 'md', className }: { name: IconName; size?: 'md' | 's' | 'xs'; className?: string }) {
  return (
    <svg className={`i${size === 'md' ? '' : ` ${size}`}${className ? ` ${className}` : ''}`}
      viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {P[name]}
    </svg>
  )
}

/** 勾。列表勾选框、多选圆圈、步骤圆圈共用。
 *
 *  改到第四版了，把结论和量过的数写在这，免得再来一轮：
 *
 *  v1 `M5 13l4 4L19 7`               短/长 = 0.40，短臂太短
 *  v2 `M4.5 12.2L9.5 17.2L19.5 6.7`  比例 0.49，几何居中，但看着偏右
 *  v3 向左补偿 0.4 单位               仍不够——方向就错了
 *  v4 本版                            缩小 + 严格几何居中（v3 渲染稿的 check 也是这一条）
 *
 *  v2/v3 偏右的真正原因不是位置，是**右端点在上方**：勾在圆里是斜着往外顶的，
 *  右端离圆心 8.5 单位、左端只有 7.6，所以右边到圈线只剩 1.43px、左边有 2.03px。
 *  补偿位置治不了这个，缩小才行。
 *
 *  v4 的约束（改动前先核对）：
 *    · 包围盒 x 6.0→18.0 中心 12.0，y 8.4→15.6 中心 12.0 —— 上下左右都严格居中
 *    · 圆头圆角的墨迹 = 几何包围盒四周各外扩半个描边，所以包围盒居中 = 墨迹居中
 *    · 短/长 = 0.52
 */
export const IconCheck = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 12L10.2 15.6L18 8.4" />
  </svg>
)
