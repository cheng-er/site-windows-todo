import type { Db } from '../db.ts'

/** 1.6 不再提供内置 AI；每次成功开库都清理，旧备份恢复后也不会留下凭据。
 * GLOB 的下划线是字面量，避免 LIKE 通配误删其他 meta 键；单条语句原子执行。 */
export function clearRetiredAiSettings(db: Db): void {
  db.run('DELETE FROM meta WHERE k = ? OR k GLOB ?', 'ai_settings', 'ai_key_enc:*')
}
