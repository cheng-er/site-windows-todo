/* projects.* 的 RPC 方法表（1.7，W2-工程负责）。
 *
 * 由 rpc.ts 并入 METHODS；键不得与 rpc.ts 已有方法重复。写法照 rpc.ts 里的 MethodDef：
 * 权限一律 'local-only'；不标 ai（第四波另定）。
 * 需要的服务用模块扩充加到 Services 上，例如：
 *
 *   declare module './rpc.ts' { interface Services { projects?: ProjectService | null } }
 *
 * 这里只能 import type 自 rpc.ts（避免运行期循环依赖）。 */
import type { MethodDef, Services } from './rpc.ts'
import type { ProjectService } from './service/projects.ts'
import { DomainError } from './domain/item.ts'
import { object, str, optional, nullable, bool } from './validate.ts'

declare module './rpc.ts' {
  interface Services { projects?: ProjectService | null }
}

const id = str({ min: 1, max: 128 })
const name = str({ min: 1, max: 1000 })
function projects(s: Services): ProjectService {
  if (!s.projects) throw new DomainError('INTERNAL', '工程服务未接入')
  return s.projects
}

export const PROJECT_METHODS: Record<string, MethodDef> = {
  'projects.list': {
    permission: 'local-only', kind: 'read',
    parse: object({ includeArchived: optional(bool()) }),
    run: (s, p: { includeArchived?: boolean }) => projects(s).list(p),
  },
  'projects.bindings': {
    permission: 'local-only', kind: 'read', parse: object({}),
    run: s => projects(s).bindings(),
  },
  'projects.create': {
    permission: 'local-only', kind: 'write', parse: object({ name }),
    run: (s, p: { name: string }) => projects(s).create(p.name),
  },
  'projects.rename': {
    permission: 'local-only', kind: 'write', parse: object({ id, name }),
    run: (s, p: { id: string; name: string }) => projects(s).rename(p.id, p.name),
  },
  'projects.archive': {
    permission: 'local-only', kind: 'write', parse: object({ id }),
    run: (s, p: { id: string }) => projects(s).archive(p.id),
  },
  'projects.unarchive': {
    permission: 'local-only', kind: 'write', parse: object({ id }),
    run: (s, p: { id: string }) => projects(s).unarchive(p.id),
  },
  'projects.remove': {
    permission: 'local-only', kind: 'write', parse: object({ id }),
    run: (s, p: { id: string }) => projects(s).remove(p.id),
  },
  'items.setProject': {
    permission: 'local-only', kind: 'write', parse: object({ itemId: id, projectId: nullable(id) }),
    run: (s, p: { itemId: string; projectId: string | null }) => s.items.setProject(p.itemId, p.projectId),
  },
}
