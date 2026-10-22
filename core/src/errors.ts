/* 错误码 —— 独立成一个**零依赖**模块
 *
 * 为什么不放在 rpc.ts 里：
 *   renderer 需要错误码（要按码分支），但 rpc.ts 依赖 service，service 依赖 db，
 *   db 依赖 `node:sqlite`。哪怕只是 `import type`，TypeScript 也会顺着链走——
 *   结果就是 **renderer 的类型检查把数据库层拖了进来**，
 *   而 app/tsconfig.json 里没有 node types（renderer 本来就不该有），当场报错。
 *
 *   那个报错是对的，不该用 types 补丁绕过：**错误码本来就不该住在依赖 service 的模块里。**
 *   拆出来之后，renderer 只拿它真正需要的东西。
 *
 * 这个文件不许 import 任何东西。
 */

/** 稳定错误码。**只增不改**——renderer 会按码分支。 */
export type RpcErrorCode =
  | 'DISABLED'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN_ORIGIN'
  | 'BAD_HOST'
  | 'RATE_LIMITED'
  | 'UNKNOWN_METHOD'   // 方法不在白名单里
  | 'BAD_PARAMS'       // 参数校验没过
  | 'DELAY_REASON_REQUIRED' // 推迟或清空截止日需要延期原因
  | 'FORBIDDEN'        // 权限不允许（远程调 local-only）
  | 'NOT_FOUND'        // 目标不存在
  | 'NOT_CLOSABLE'     // 记录不参与闭环
  | 'NO_CHANGE'        // 状态没变化 / 没有字段发生变化
  | 'CONFLICT'
  | 'TEMPLATE_UNAVAILABLE'
  | 'BAD_FIELD'        // 字段值违反领域规则（如给记录设分类、清空问题的必填分类）
  | 'INTERNAL'         // 其它。**详情只进日志，不回给调用方**

export class RpcError extends Error {
  readonly code: RpcErrorCode
  constructor(code: RpcErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'RpcError'
  }
}
