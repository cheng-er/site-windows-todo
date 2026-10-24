const reasons: Record<string, string> = {
  protected: '被其他笔记关联', changed_after_create: '创建后已被修改', value_changed: '值已被修改',
  item_preserved: '保留待办的来源', marker_moved: '正文中已无有效块标记', item_missing: '事项已删除', note_missing: '笔记已清理', link_missing: '关联已移除',
  target_missing: '关联目标已删除', unsupported_operation: '这类改动不能撤销', not_undoable: '没有可撤销的改动',
  missing_link_snapshot: '缺少关联快照', missing_create_snapshot: '缺少创建快照',
}
export const reasonLabel = (reason: string): string => reasons[reason] ?? (/\p{Script=Han}/u.test(reason) ? reason : '当前状态不允许撤销')
export function fieldLabel(field: string): string {
  const fields: Record<string, string> = { text: '内容', title: '标题', body: '正文', domain: '归属', projectId: '工程', businessDate: '业务日',
    dueAt: '截止日期', planDate: '计划日期', myDayDate: '今天', status: '状态', note: '备注', type: '类型', priority: '优先级' }
  return fields[field] ?? (field.startsWith('props.') ? field.slice(6) : '字段')
}
