/** 本机工程的查询投影；不属于 Item、同步协议或导出格式。 */
export interface Project {
  id: string
  name: string
  sortOrder: number
  createdAtMs: number
  updatedAtMs: number
  archivedAtMs: number | null
  itemCount: number
  noteCount: number
}
