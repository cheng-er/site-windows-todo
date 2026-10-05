/* 页边 AI 助手的两条 RPC（P2 线 D1）
 *
 * 与 `rpc-ai-settings.ts` 同一个放法：方法体放独立文件，`rpc.ts`
 * 只在 METHODS 里加一行展开——C 线（随手记）同时也在改那张清单，
 * 各占一个文件就不撞车。
 *
 * 权限判断：
 *   · **local-only**：payload 里有本机安排日/归属这种手机没有的字段，
 *     而且返回的建议要落到本机 ui-prefs 缓存；
 *   · **kind:'read'**：只读库、只产建议，不动事项，不该触发全量重拉；
 *   · **不标 ai**：它们是「界面替 AI 要建议」，不是「AI 直接调用的方法」——
 *     带 `__ai` 信封来一律 FORBIDDEN（ai-guard 的遍历测试兜底）。
 */

import type { MethodDef } from './rpc.ts'
import { assistAvailable, assistMyDayFirst, assistQuadCheckup, type AssistParams } from './service/assist.ts'
import { object, oneOf, str } from './validate.ts'

const assistParams = object({
  day: str({ min: 10, max: 10, pattern: /^\d{4}-\d{2}-\d{2}$/ }),
  domain: oneOf(['work', 'daily', 'all'] as const),
})

export const ASSIST_METHODS: Record<string, MethodDef> = {
  /** 「AI 配没配好」探测器（返工 r1）：渲染端先问它再决定画不画 AI 字样。
   *  纯本地判断——网关 `available()` 只看配置，不发外部请求。 */
  'assist.available': {
    permission: 'local-only',
    kind: 'read',
    parse: object({}),
    run: svc => assistAvailable(svc),
  },

  /** 「先做这 3 件」：deep 用途，挑件慢想值得。 */
  'assist.myDayFirst': {
    permission: 'local-only',
    kind: 'read',
    parse: assistParams,
    run: (svc, p: AssistParams) => assistMyDayFirst(svc, p),
  },

  /** 四象限体检的 AI 块：fast 用途，点开体检盒才发。 */
  'assist.quadCheckup': {
    permission: 'local-only',
    kind: 'read',
    parse: assistParams,
    run: (svc, p: AssistParams) => assistQuadCheckup(svc, p),
  },
}
