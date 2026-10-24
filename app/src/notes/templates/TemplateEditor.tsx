import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AppClient } from '@core/client.ts'
import type { NoteTemplateDefinition, NoteTemplateDiagnostic, NoteTemplateEntry } from '@core/notes/template-types.ts'
import type { TemplateWriteView } from './rpc-views'
import { evaluateDefaults, renderTitleHint } from '@core/notes/template-values.ts'
import { todayKey } from '@core/domain/date.ts'
import { ConfirmDialog } from '../../components/Popover'
import { useModalFocus } from '../../lib/modal-focus'
import { pushEscape } from '../../lib/esc-stack'
import { rpcErrorText } from '../../lib/errors'
import { TemplateFields, type FormField } from './TemplateFields'
import { TemplateDiagnostics, TemplateFileCheck } from './TemplateDiagnostics'
import { copyTarget, FIELD_LABELS, optionKeysChanged, serializeTemplate, SYSTEM_COLUMNS, validateTemplateForm } from './template-form'
import { useMigrationPreview } from './use-migration-preview'

const formFields = (entry: NoteTemplateEntry): FormField[] => entry.definition!.fields.map((f, i) => ({ ...structuredClone(f), options: f.options.map(option => ({ ...option, existing: true })), editorId: i, existing: true }))

export function TemplateEditor({ initial, entries, client, onSaved, onClose, restoreTarget }: {
  restoreTarget?: HTMLElement | null
  initial: NoteTemplateEntry
  entries: NoteTemplateEntry[]
  client: AppClient
  onSaved: (entry: NoteTemplateEntry) => Promise<void>
  onClose: () => void
}) {
  const [original, setOriginal] = useState(initial)
  const [definition, setDefinition] = useState<NoteTemplateDefinition>(() => structuredClone(initial.definition!))
  const [fields, setFields] = useState(() => formFields(initial))
  const [body, setBody] = useState(initial.body)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [serverDiagnostics, setServerDiagnostics] = useState<NoteTemplateDiagnostic[]>([])
  const [remoteFiles, setRemoteFiles] = useState<NoteTemplateEntry[] | null>(null)
  const [discard, setDiscard] = useState<'close' | 'reload' | null>(null)
  const [previewTime] = useState(() => Date.now())
  const nextId = useRef(fields.length)
  const dialog = useRef<HTMLDivElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  useModalFocus(dialog, nameInput, restoreTarget)
  const current = useMemo<NoteTemplateDefinition>(() => ({ ...definition, fields: fields.map(({ editorId: _id, existing: _existing, defaultText: _text, ...field }) => ({ ...field, options: field.options.map(({ existing: _optionExisting, ...option }) => option) })) }), [definition, fields])
  const dirty = JSON.stringify(current) !== JSON.stringify(original.definition) || body !== original.body
  const validation = useMemo(() => validateTemplateForm(current, original.file), [current, original.file])
  const diagnostics = useMemo(() => [...validation, ...serverDiagnostics], [validation, serverDiagnostics])
  const currentText = useMemo(() => serializeTemplate(original, current, body), [original, current, body])
  const invalid = diagnostics.some(d => d.level === 'error')
  const migration = useMigrationPreview(client, original.definition!, current)
  const close = useCallback(() => { if (!busy) { if (dirty) setDiscard('close'); else onClose() } }, [busy, dirty, onClose])
  useEffect(() => pushEscape(close), [close])
  useEffect(() => {
    const root = dialog.current
    root?.querySelectorAll('[aria-invalid]').forEach(el => el.removeAttribute('aria-invalid'))
    for (const diagnostic of diagnostics) {
      if (diagnostic.level === 'error' && diagnostic.path) {
        const target = [...(root?.querySelectorAll<HTMLElement>('[data-path]') ?? [])].find(el => el.dataset.path === diagnostic.path)
        target?.setAttribute('aria-invalid', 'true')
      }
    }
  }, [diagnostics])

  const edit = () => { setServerDiagnostics([]); setError(''); setNotice('') }
  const patchDefinition = (patch: Partial<NoteTemplateDefinition>) => { edit(); setDefinition(d => ({ ...d, ...patch })) }
  const changeFields = (next: FormField[]) => {
    edit()
    // 新字段改编号时跟随更新已勾选的列；删除字段同时移除列引用。
    const list = definition.list.flatMap(column => {
      const previous = fields.find(f => f.key === column)
      if (!previous) return [column]
      const replacement = next.find(f => f.editorId === previous.editorId)
      return replacement?.key ? [replacement.key] : []
    })
    setDefinition(d => ({ ...d, list: [...new Set(list)] }))
    setFields(next)
  }
  const adopt = (entry: NoteTemplateEntry) => {
    if (!entry.definition || entry.status !== 'ok') throw new Error('保存后未返回可用模板')
    setOriginal(entry); setDefinition(structuredClone(entry.definition)); setFields(formFields(entry)); setBody(entry.body)
    nextId.current = entry.definition.fields.length
    setConflict(false); setServerDiagnostics([])
  }
  const locate = (path: string) => {
    const targets = [...(dialog.current?.querySelectorAll<HTMLElement>('[data-path]') ?? [])]
    let target = targets.find(el => el.dataset.path === path)
    while (!target) {
      const parent = path.replace(/(?:\.[^.[\]]+|\[\d+\])$/, '')
      if (parent === path) break
      path = parent
      target = targets.find(el => el.dataset.path === path)
    }
    target?.scrollIntoView?.({ block: 'center' }); target?.focus()
  }
  const reload = async () => {
    setBusy(true); setError('')
    try {
      const latest = await client.request<NoteTemplateEntry[]>('noteTemplates.list', {})
      setRemoteFiles(latest)
      const entry = latest.find(e => e.file === original.file)
      if (!entry) { setError('原文件已不在，可以把这里的改动另存为副本。'); return }
      if (!entry.definition || entry.status !== 'ok') {
        setError('外部文件目前有误。这里的改动已保留，请修复文件后再读取，或另存为副本。')
        return
      }
      adopt(entry); setNotice('已重新读取文件。')
      try { await onSaved(entry) } catch (e) { console.warn('重新读取后的列表刷新失败：', e); setError('文件已重新读取，但列表未能刷新，请关闭编辑器后重新读取列表。') }
    } catch (e) { setError(rpcErrorText(e, '未能重新读取，当前改动已保留。')) }
    finally { setBusy(false) }
  }
  const save = async (asCopy = false) => {
    if (busy || invalid || migration.loading || migration.error) return
    setBusy(true); setError(''); setNotice('')
    try {
      let file = original.file, def = current
      if (asCopy) {
        const latest = await client.request<NoteTemplateEntry[]>('noteTemplates.list', {})
        const target = copyTarget(original, latest)
        file = target.file
        def = { ...current, id: target.id, name: `${[...current.name].slice(0, 16).join('')}（副本）` }
      }
      const result = await client.mutate<TemplateWriteView>('noteTemplates.save', {
        file, text: serializeTemplate(original, def, body), expectedFileHash: asCopy ? null : original.fileHash,
      })
      if ('conflict' in result) { setConflict(true); if (asCopy) setError('副本文件也已被占用，请再次另存为副本。'); return }
      if ('diagnostics' in result) { setServerDiagnostics(result.diagnostics); setError('文件检查未通过，改动还没有保存。'); return }
      adopt(result.entry); setRemoteFiles(null); setNotice(asCopy ? '已另存为副本。原文件未改动。' : '模板已保存。')
      try { await onSaved(result.entry) } catch (e) { console.warn('保存后的列表刷新失败：', e); setError('模板已保存，但列表未能刷新，请关闭编辑器后重新读取列表。') }
    } catch (e) { setError(rpcErrorText(e, '保存没有完成，当前改动已保留。')) }
    finally { setBusy(false) }
  }
  const duplicate = async () => {
    if (busy || dirty || conflict) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await client.mutate<TemplateWriteView>('noteTemplates.duplicate', { id: original.id })
      if ('entry' in result) {
        adopt(result.entry); setRemoteFiles(null); setNotice('已复制成新类型。')
        try { await onSaved(result.entry) } catch (e) { console.warn('复制后的列表刷新失败：', e); setError('副本已保存，但列表未能刷新，请关闭编辑器后重新读取列表。') }
      } else if ('diagnostics' in result) { setServerDiagnostics(result.diagnostics); setError('未能复制，请核对文件检查。') }
      else setError('副本文件已被占用，请重新读取后再复制。')
    } catch (e) { setError(rpcErrorText(e, '复制没有完成，请重试。')) }
    finally { setBusy(false) }
  }
  const preview = useMemo(() => {
    if (validation.some(d => d.level === 'error')) return null
    const values = evaluateDefaults(current, previewTime)
    return { values, title: renderTitleHint(current, values, todayKey(previewTime, 'Asia/Shanghai')) || '未命名笔记' }
  }, [current, validation, previewTime])
  const changedLabels = fields.filter(f => original.definition!.fields.some(old => old.key === f.key && old.label !== f.label))
  const deleted = original.definition!.fields.filter(old => !fields.some(f => f.key === old.key))
  const previewBlocked = migration.loading || !!migration.error
  const columns = [...fields.map(f => ({ key: f.key, label: f.label || f.key })), ...Object.entries(SYSTEM_COLUMNS).filter(([key]) => key !== '$actions' || definition.actions.includes('split_tasks')).map(([key, label]) => ({ key, label }))]
  const listOrder = definition.list.map(column => columns.find(c => c.key === column)?.label || column).join('、')

  return createPortal(<div className="dim tpl-overlay" onClick={close}>
    <div ref={dialog} className="tpl-dialog" role="dialog" aria-modal="true" aria-label="笔记模板编辑器" tabIndex={-1} onClick={e => e.stopPropagation()}>
      <header className="tpl-toolbar"><div><h3>笔记模板</h3><span className="tpl-muted">{original.file} · {dirty ? '还没保存' : '已保存'}</span></div>
        <button type="button" className="btn" disabled={busy || dirty || conflict} title={dirty ? '请先保存；冲突时可另存为副本' : '复制已保存的模板'} onClick={() => void duplicate()}>复制成新类型</button>
        <button type="button" className="btn primary" disabled={busy || invalid || previewBlocked || conflict} onClick={() => void save()}>{busy ? '正在处理…' : '保存模板'}</button>
        <button type="button" className="btn" disabled={busy} onClick={close}>关闭编辑器</button>
      </header>
      {conflict && <div className="tpl-banner" role="alert"><div><b>文件在外面被改过</b><p>你在这里的改动还没保存。重新读取会放弃这里的改动；也可以另存为副本。</p></div>
        <button type="button" disabled={busy} onClick={() => setDiscard('reload')}>重新读取</button>
        <button type="button" disabled={busy || invalid || previewBlocked} onClick={() => void save(true)}>另存为副本</button>
      </div>}
      {error && <p className="tpl-message tpl-error" role="alert">{error}</p>}
      {notice && <p className="tpl-message" role="status">{notice}</p>}
      <div className="tpl-layout">
        <fieldset className="tpl-form" disabled={busy}>
          <div className="tpl-identity">
            <label>图标<input aria-label="模板图标" data-path="icon" value={definition.icon ?? ''} onChange={e => patchDefinition({ icon: e.target.value || null })} /></label>
            <label>名称<input ref={nameInput} aria-label="模板名称" data-path="name" value={definition.name} onChange={e => patchDefinition({ name: e.target.value })} /></label>
          </div>
          <p className="tpl-muted">模板编号 <code data-path="id" tabIndex={-1}>{definition.id}</code>（不变；改名称不影响旧笔记）。也可以用编辑器直接改文件。</p>
          <TemplateDiagnostics diagnostics={diagnostics} text={currentText} onLocate={locate} />
          <TemplateFields fields={fields} onChange={changeFields}
            onAdd={() => { edit(); setFields(fs => [...fs, { editorId: nextId.current++, existing: false, key: '', label: '', type: 'text', default: null, options: [] }]) }} />
          {migration.changed.length > 0 && <section className="tpl-banner tpl-migration" aria-label="改类型预览" aria-live="polite">
            <h4>改类型预览</h4>
            <p>{migration.changed.map(f => {
              const old = original.definition!.fields.find(o => o.key === f.key)!
              return `${f.label}：${FIELD_LABELS[old.type]} → ${FIELD_LABELS[f.type]}${optionKeysChanged(old, f) ? '（含选项变化）' : ''}`
            }).join('；')}</p>
            {migration.loading && <p>正在读取这个模板的笔记…</p>}
            {migration.error && <><p role="alert">{migration.error}</p><button type="button" onClick={migration.reload}>重试预览</button></>}
            {migration.preview && <><p>{migration.preview.total} 篇里 {migration.preview.count} 篇与新类型不符。原值保留，在那篇笔记里标「与模板不符」，不会被改掉。</p>
              <ul>{migration.preview.titles.map(note => <li key={note.id}>{note.title}</li>)}</ul>
              {migration.preview.count > 10 && <p>列出前 10 篇。</p>}</>}
          </section>}
          {changedLabels.length > 0 && <p className="tpl-muted">已改名称：{changedLabels.map(f => f.label).join('、')}。旧笔记仍按编号对应，原值不变。</p>}
          {deleted.length > 0 && <p className="tpl-muted">已删字段：{deleted.map(f => f.label).join('、')}。旧值保留，显示为「模板里已没有」。</p>}
          <section data-path="system" tabIndex={-1}><h4>系统字段</h4>
            {(['project', 'domain', 'related'] as const).map(group => <label className="tpl-check" key={group}><input type="checkbox" data-path={`system.${group}.show`} checked={definition.system[group].show}
              onChange={e => patchDefinition({ system: { ...definition.system, [group]: { ...definition.system[group], show: e.target.checked } } })} />
              {{ project: '工程', domain: '归属', related: '相关事项 / 笔记' }[group]}</label>)}
            <label className="tpl-check">默认归属<select aria-label="默认归属" data-path="system.domain.default" value={definition.system.domain.default ?? ''} onChange={e => patchDefinition({ system: { ...definition.system, domain: { ...definition.system.domain, default: e.target.value as 'work' | 'daily' || null } } })}>
              <option value="">不预填</option><option value="work">工程</option><option value="daily">日常</option>
            </select></label>
          </section>
          <section data-path="list" tabIndex={-1}><h4>列表页显示的列</h4><p className="tpl-muted">按勾选顺序显示；取消后再勾选可移到末尾。</p><div className="tpl-chips">
            {columns.map((column, i) => <label className="tpl-chip" key={`${column.key}-${i}`}>
              <input type="checkbox" aria-label={`列表列 ${column.label}`} checked={definition.list.includes(column.key)} disabled={!column.key}
                onChange={e => patchDefinition({ list: e.target.checked ? [...definition.list, column.key] : definition.list.filter(c => c !== column.key) })} />{column.label || '未命名'}</label>)}
          </div><p className="tpl-muted">当前顺序：{listOrder || '未选择'}</p></section>
          <section><h4>新建时标题预填</h4><input aria-label="新建时标题预填" data-path="title" className="tpl-wide" value={definition.title ?? ''} placeholder="不预填" onChange={e => patchDefinition({ title: e.target.value || null })} />
            <p className="tpl-muted">支持 {'{{$date}}'}、{'{{$date:MM-DD}}'} 和文字、日期、日期时间、单选字段的编号变量。格式符只允许 YYYY MM DD HH mm 及 - . / : 空格。</p></section>
          <section><h4>正文骨架</h4><textarea aria-label="正文骨架" data-path="body" rows={7} value={body} onChange={e => { edit(); setBody(e.target.value) }} /></section>
          <section data-path="actions" tabIndex={-1}><h4>专属按钮</h4>{(['split_tasks', 'quick_capture'] as const).map(action => <label className="tpl-check" key={action}>
            <input type="checkbox" checked={definition.actions.includes(action)} onChange={e => patchDefinition({ actions: e.target.checked ? [...definition.actions, action] : definition.actions.filter(a => a !== action),
              ...(!e.target.checked && action === 'split_tasks' ? { list: definition.list.filter(c => c !== '$actions') } : {}) })} />
            {action === 'split_tasks' ? '拆出待办' : '随手记下'}</label>)}<p className="tpl-muted">按钮是固定几种，不开放脚本。</p></section>
        </fieldset>
        <aside className="tpl-preview">
          <section><h4>新建时的样子</h4>{preview ? <div className="tpl-preview-card"><h3>{definition.icon} {preview.title}</h3>
            <dl>{fields.map(f => <div key={f.editorId}><dt>{f.label || '未命名'}</dt><dd>{Array.isArray(preview.values[f.key]) ? (preview.values[f.key] as string[]).join('、') || '空' : f.type === 'select' ? f.options.find(o => o.key === preview.values[f.key])?.label || '空' : preview.values[f.key] === true ? '已勾选' : preview.values[f.key] === false ? '未勾选' : String(preview.values[f.key] ?? '空')}</dd></div>)}
              {definition.system.project.show && <div><dt>工程</dt><dd>未分配</dd></div>}
              {definition.system.domain.show && <div><dt>归属</dt><dd>{definition.system.domain.default === 'work' ? '工程' : definition.system.domain.default === 'daily' ? '日常' : '不预填'}</dd></div>}
              {definition.system.related.show && <div><dt>相关</dt><dd>空</dd></div>}</dl><pre>{body || '正文空白'}</pre></div> : <p>修正表单错误后显示预览。</p>}</section>
          <TemplateFileCheck entries={remoteFiles ?? entries} />
          <section><h4>改模板会怎样</h4><p>加字段：旧笔记这一栏空着。<br />改名称：旧笔记照常对应（按编号）。<br />删字段：旧值保留，显示为「模板里已没有」。<br />改类型：原值不转换，先给预览。<br />文件写坏：这个类型停用；旧笔记按存下的定义照常能看能改。</p></section>
        </aside>
      </div>
    </div>
    {discard && <ConfirmDialog title={discard === 'reload' ? '重新读取并放弃这里的改动？' : '放弃还没保存的模板改动？'} confirmText={discard === 'reload' ? '放弃改动并重新读取' : '放弃改动并关闭'}
      body="文件里已经保存的内容不会改变。" onCancel={() => setDiscard(null)} onConfirm={() => { const action = discard; setDiscard(null); if (action === 'reload') void reload(); else onClose() }} />}
  </div>, document.body)
}
