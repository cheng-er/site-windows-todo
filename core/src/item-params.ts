/** IPC 与本机接口共用字段校验，长度和日期规则只维护一份。 */
import { ValidationError, object, str, oneOf, optional, nullable, arrayOf, bool, int, union, type Validator } from './validate.ts'
import { normalizeReminderInstant } from './domain/date.ts'
import { ISSUE_CATEGORIES, type RepeatRule } from './types.ts'

/** YYYY-MM-DD。只认格式，真实性（2026-02-30）由 domain 兜。 */
export const dateKey = str({ min: 10, max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/ })

export const reminderValue: Validator<string> = (raw, path = '') => {
  const value = str({ max: 40 })(raw, path)
  try {
    return normalizeReminderInstant(value)
  } catch {
    throw new ValidationError(path, '提醒时间不是合法的业务时刻')
  }
}

/* union 的各分支返回类型不同，TS 会拿第一个分支去套其余分支。
 * 这里的判别联合本来就是「几种不同形状」，显式标成 RepeatRule 让它别推。 */
const repeatRule: Validator<RepeatRule> = union<RepeatRule>('kind', {
  daily: object({ kind: oneOf(['daily'] as const) }) as Validator<RepeatRule>,
  weekly: object({ kind: oneOf(['weekly'] as const) }) as Validator<RepeatRule>,
  monthly: object({ kind: oneOf(['monthly'] as const) }) as Validator<RepeatRule>,
  yearly: object({ kind: oneOf(['yearly'] as const) }) as Validator<RepeatRule>,
  custom: object({ kind: oneOf(['custom'] as const), everyDays: int({ min: 1, max: 3650 }) }) as Validator<RepeatRule>,
})

const step = object({
  id: str({ min: 1, max: 64 }),
  text: str({ max: 500 }),
  done: bool(),
})

/**
 * patch 的字段白名单。
 *
 * **这里就是安全边界。** 没列进来的字段一律拒——
 * 尤其是 `statusUpdatedAtMs` / `canonical_status` 这类协议版本戳：
 * 它们只能由 main 铸造（`01-架构` §3.1 的硬约束），
 * 让 renderer 传进来等于把铸造权还回去了。
 *
 * 上限值不是随手填的：正文 5000、备注 20000 是「够长到不碍事、
 * 短到不会有人拿它当文件存储」；步骤 200 条同理。
 */
export const patchFields = object({
  id: str({ min: 1, max: 128 }),
  text: optional(str({ max: 5000 })),
  note: optional(str({ max: 20000 })),
  category: optional(oneOf(ISSUE_CATEGORIES)),
  severity: optional(oneOf(['high', 'mid', 'low'] as const)),
  priority: optional(oneOf(['high', 'normal'] as const)),
  /* 手动紧急：电脑本地，不同步；AI 不可写（见 items.patch 的 aiParams）。 */
  manualUrgent: optional(bool()),
  dueAt: optional(nullable(dateKey)),
  remindAt: optional(nullable(reminderValue)),
  repeat: optional(nullable(repeatRule)),
  steps: optional(arrayOf(step, { max: 200 })),
  tags: optional(arrayOf(str({ min: 1, max: 40 }), { max: 50 })),
  businessDate: optional(dateKey),
})

export const aiEnvelope = object({
  opId: str({ min: 1, max: 128 }),
  provider: str({ min: 1, max: 128 }),
  model: str({ min: 1, max: 256 }),
})
