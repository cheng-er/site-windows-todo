import { checkpointCompleted, type Db } from '../../core/src/db.ts'

/** 生产者和异步任务排空之后调用。检查点尽力执行，失败仍关闭；诊断仅写日志。 */
export function closeMainDatabase(db: Db, warn: (message: string, error?: unknown) => void = console.warn): void {
  try {
    const result = db.get<{ busy: number; log: number; checkpointed: number }>('PRAGMA wal_checkpoint(TRUNCATE)')
    if (!checkpointCompleted(result)) warn('退出时数据库检查点未完成', result)
  } catch (error) { warn('退出时数据库检查点失败', error) }
  try { db.close() } catch (error) { warn('退出时关闭数据库失败', error) }
}
