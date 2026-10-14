import { Row } from '../settings-ui'
import type { Template } from '../../types'

/** 模板（从 SettingsView 原样搬出）。 */
export function TemplatesSection({ templates, onTemplateApply, onTemplateDelete }: {
  templates: Template[]
  onTemplateApply: (id: string) => void
  onTemplateDelete: (id: string) => void
}) {
  return (
        <section className="set-group" id="set-templates">
          <h2>模板</h2>
          <div className="set-card">
          <Row label="已存的模板"
            hint="在列表中多选几条后点「存为模板」，之后可按今天的日期一次建好。">
            <span className="set-value">
              {templates.length === 0 ? '还没有模板' : `${templates.length} 个`}
            </span>
          </Row>
          {templates.map(t => (
            <Row key={t.id} label={t.name} hint={t.rows.map(r => r.text).join(' · ').slice(0, 60)}>
              <span className="set-actions">
                <button className="btn" onClick={() => onTemplateApply(t.id)}>
                  建 {t.rows.length} 条
                </button>
                <button className="btn danger" onClick={() => onTemplateDelete(t.id)}>删除</button>
              </span>
            </Row>
          ))}
          </div>
        </section>
  )
}
