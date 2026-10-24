import type { Db } from '../db.ts'
import { DomainError } from '../domain/item.ts'
import type { Project } from '../project-types.ts'
export type { Project } from '../project-types.ts'

export interface ProjectDeps {
  db: Db
  clock: { nowMs(): number }
  newId(prefix: string): string
}

/** 工程及绑定均为本机数据；工程管理不产生事项审计与同步事件。 */
export class ProjectService {
  readonly #db: Db
  readonly #clock: ProjectDeps['clock']
  readonly #newId: ProjectDeps['newId']
  #revision = 0

  constructor({ db, clock, newId }: ProjectDeps) {
    this.#db = db
    this.#clock = clock
    this.#newId = newId
  }

  get revision(): number { return this.#revision }

  list({ includeArchived = false }: { includeArchived?: boolean } = {}): Project[] {
    return this.#db.all<Project>(
      `SELECT p.id, p.name, p.sort_order AS sortOrder, p.created_at_ms AS createdAtMs,
       p.updated_at_ms AS updatedAtMs, p.archived_at_ms AS archivedAtMs,
       (SELECT count(*) FROM item_projects ip WHERE ip.project_id=p.id) AS itemCount,
       (SELECT count(*) FROM notes n WHERE n.project_id=p.id AND n.trashed_at_ms IS NULL) AS noteCount
       FROM projects p ${includeArchived ? '' : 'WHERE p.archived_at_ms IS NULL'}
       ORDER BY p.sort_order, p.created_at_ms, p.id`)
  }

  bindings(): Record<string, string> {
    return Object.fromEntries(this.#db.all<{ itemId: string; projectId: string }>(
      'SELECT item_id AS itemId, project_id AS projectId FROM item_projects').map(r => [r.itemId, r.projectId]))
  }

  create(name: string): Project {
    const id = this.#newId('project')
    this.#db.tx(() => {
      const value = this.#name(name)
      this.#unique(value)
      const at = this.#clock.nowMs()
      this.#db.run(`INSERT INTO projects (id,name,name_key,sort_order,created_at_ms,updated_at_ms)
        VALUES (?,?,?,(SELECT coalesce(max(sort_order),-1)+1 FROM projects),?,?)`, id, value, value.toLowerCase(), at, at)
    })
    this.#revision++
    return this.#get(id)
  }

  rename(id: string, name: string): Project {
    return this.#update(id, p => {
      const value = this.#name(name)
      if (value === p.name) throw new DomainError('NO_CHANGE', '工程名称没有变化')
      if (p.archivedAtMs === null) this.#unique(value, id)
      this.#db.run('UPDATE projects SET name=?,name_key=?,updated_at_ms=? WHERE id=?',
        value, value.toLowerCase(), this.#clock.nowMs(), id)
    })
  }

  archive(id: string): Project {
    return this.#update(id, p => {
      if (p.archivedAtMs !== null) throw new DomainError('NO_CHANGE', '工程已归档')
      const at = this.#clock.nowMs()
      this.#db.run('UPDATE projects SET archived_at_ms=?,updated_at_ms=? WHERE id=?', at, at, id)
    })
  }

  unarchive(id: string): Project {
    return this.#update(id, p => {
      if (p.archivedAtMs === null) throw new DomainError('NO_CHANGE', '工程未归档')
      this.#unique(p.name, id)
      this.#db.run('UPDATE projects SET archived_at_ms=NULL,updated_at_ms=? WHERE id=?', this.#clock.nowMs(), id)
    })
  }

  remove(id: string): { id: string } {
    this.#db.tx(() => {
      const p = this.#get(id)
      // 回收站笔记仍有外键引用，删除保护同样覆盖它；列表笔记数由第三波接入。
      const notes = this.#db.get<{ n: number }>('SELECT count(*) AS n FROM notes WHERE project_id=?', id)!.n
      if (p.itemCount || notes) throw new DomainError('BAD_FIELD', `工程还有 ${p.itemCount} 条事项 / ${notes} 条笔记`)
      this.#db.run('DELETE FROM projects WHERE id=?', id)
    })
    this.#revision++
    return { id }
  }

  #get(id: string): Project {
    const p = this.list({ includeArchived: true }).find(project => project.id === id)
    if (!p) throw new DomainError('NOT_FOUND', '工程不存在')
    return p
  }

  #name(name: string): string {
    if (typeof name !== 'string' || !name.trim() || [...name.trim()].length > 60) {
      throw new DomainError('BAD_FIELD', '工程名称须为 1–60 个字符')
    }
    return name.trim()
  }

  #unique(name: string, except = ''): void {
    if (this.#db.get('SELECT 1 FROM projects WHERE name_key=? AND archived_at_ms IS NULL AND id<>?', name.toLowerCase(), except)) {
      throw new DomainError('BAD_FIELD', '已有同名的未归档工程')
    }
  }

  #update(id: string, fn: (p: Project) => void): Project {
    this.#db.tx(() => fn(this.#get(id)))
    this.#revision++
    return this.#get(id)
  }
}
