export const NOTE_FIELD_TYPES = ['text', 'date', 'datetime', 'select', 'multiselect', 'people', 'tags', 'number', 'checkbox', 'url'] as const
export type NoteFieldType = typeof NOTE_FIELD_TYPES[number]
export type NoteFieldValue = string | number | boolean | string[] | null
export type NoteProps = Record<string, unknown>
export interface NoteTemplateOption { key: string; label: string }
export interface NoteTemplateField {
  key: string
  label: string
  type: NoteFieldType
  options: NoteTemplateOption[]
  /** null 表示没有默认值；today / now 只在对应日期类型中求值。 */
  default: NoteFieldValue
}
export type NoteTemplateAction = 'split_tasks' | 'quick_capture'
export interface NoteTemplateDefinition {
  format: 1
  id: string
  name: string
  icon: string | null
  system: {
    domain: { show: boolean; default: 'work' | 'daily' | null }
    project: { show: boolean }
    related: { show: boolean }
  }
  fields: NoteTemplateField[]
  list: string[]
  title: string | null
  actions: NoteTemplateAction[]
}
export type NoteTemplateDiagnosticCode = 'yaml_syntax' | 'limits' | 'format_unsupported' | 'bad_id' | 'bad_name'
  | 'duplicate_template_id' | 'bad_field_key' | 'duplicate_field_key' | 'reserved_field_key' | 'bad_field_type'
  | 'bad_options' | 'bad_default' | 'bad_list_ref' | 'bad_title_expr' | 'unknown_action' | 'unknown_key'
  | 'bad_structure' | 'skipped_path' | 'io_error'
export interface NoteTemplateDiagnostic {
  level: 'error' | 'warning'
  code: NoteTemplateDiagnosticCode
  message: string
  file: string
  path?: string
  line?: number
  column?: number
}
export interface NoteTemplateEntry {
  file: string
  /** Store 扫描超 64 KB 文件时不读取内容，text / body / fileHash 均为空字符串，id 为 null。 */
  text: string
  /** 即使定义损坏也保留合法 ID，供服务区分 unavailable 和 missing。 */
  id: string | null
  /** 原始字节哈希；Store 扫描超限文件时为空，保存冲突时按需重读计算。 */
  fileHash: string
  defHash: string | null
  status: 'ok' | 'unavailable'
  definition: NoteTemplateDefinition | null
  body: string
  diagnostics: NoteTemplateDiagnostic[]
}
export interface NoteFieldView {
  key: string
  label: string
  type: NoteFieldType
  options?: NoteTemplateOption[]
  state: 'ok' | 'type_mismatch' | 'orphan'
}
export interface NoteFieldViewResult { fields: NoteFieldView[]; canAutoAdopt: boolean }
export interface NoteTemplateSeedFlag { getFlag(): boolean; setFlag(): void }
export type NoteTemplateSaveInput = ({ id: string; file?: never } | { file: string; id?: never }) & {
  text: string
  expectedFileHash: string | null
}
export type NoteTemplateSaveResult =
  | { ok: true; entry: NoteTemplateEntry }
  | { ok: false; code: 'CONFLICT'; file: string; currentText: string | null; currentFileHash: string | null }
  | { ok: false; code: 'INVALID_TEMPLATE'; diagnostics: NoteTemplateDiagnostic[] }
  | { ok: false; code: 'NOT_FOUND' | 'FORBIDDEN'; message: string }
