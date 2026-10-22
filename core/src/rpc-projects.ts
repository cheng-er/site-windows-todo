/* projects.* 的 RPC 方法表（1.7，W2-工程负责）。
 *
 * 由 rpc.ts 并入 METHODS；键不得与 rpc.ts 已有方法重复。写法照 rpc.ts 里的 MethodDef：
 * 权限一律 'local-only'；不标 ai（第四波另定）。
 * 需要的服务用模块扩充加到 Services 上，例如：
 *
 *   declare module './rpc.ts' { interface Services { projects?: ProjectService | null } }
 *
 * 这里只能 import type 自 rpc.ts（避免运行期循环依赖）。 */
import type { MethodDef } from './rpc.ts'

export const PROJECT_METHODS: Record<string, MethodDef> = {}
