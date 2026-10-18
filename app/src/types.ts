/* 领域类型 —— **本文件不再定义任何类型，只是转出。**
 *
 * 事实源是 `core/src/types.ts`（`docs/architecture/01-架构-进程分工与传输壳.md` §2.3）。
 * 之前两边各有一份，1d 接真 API 时当场撞上：
 * 同名不同义的 `Item` 让 `core` 返回的东西赋不进 `app` 的组件，
 * 而两份都「看着对」，差异只在 `createdBy`、`dueUpdatedAtMs`、
 * `TimelineAction` 多的那个 `'remind'` —— 全是同步协议要用的字段。
 *
 * **这个报错是对的**：跨进程契约不能有两份定义，否则迟早一边改了另一边不知道。
 * 保留这个文件只是为了让几十处 `from './types'` 不用全改，
 * 它不承载任何独立信息。
 */

export type {
  CanonicalType, CanonicalStatus, IssueCategory, Severity, Priority,
  RepeatRule, Step, TimelineAction, TimelineEntry, SyncEvent, Item,
  ItemDomain, Template, TemplateRow,
} from '@core/types.ts'

export {
  TYPE_LABEL, STATUS_LABEL, SEVERITY_LABEL,
  ISSUE_CATEGORIES, CANONICAL_TYPES, CANONICAL_STATUSES, closable,
} from '@core/types.ts'

/** 左栏视图。**这个是纯界面概念，不进契约**，所以留在 app 侧。
 *  `today` 是 1.6 段 2 的「今天」视图；`myday` / `plan` 只留给旧偏好回落。 */
export type ViewKey =
  | 'today' | 'myday' | 'plan' | 'all'
  | 'SITE_ISSUE' | 'WORK_TASK' | 'WORK_NOTE'
