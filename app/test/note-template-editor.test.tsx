import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { createClient, type AppClient } from '@core/client.ts'
import { BUILTIN_NOTE_TEMPLATES } from '@core/notes/builtin/index.ts'
import { parseNoteTemplate } from '@core/notes/template-parse.ts'
import type { NoteTemplateEntry } from '@core/notes/template-types.ts'
import { TemplateSection } from '../src/notes/templates/TemplateSection'
import { TemplateEditor } from '../src/notes/templates/TemplateEditor'
import { createTemplateMock } from '../src/notes/templates/mock-templates'
import { StatusSection } from '../src/components/settings/StatusSection'
import { loadTemplateNotes } from '../src/notes/templates/use-migration-preview'

const builtin = (id = 'meeting') => {
  const b = BUILTIN_NOTE_TEMPLATES.find(t => t.id === id)!
  return parseNoteTemplate(b.text, b.file)
}
function backend(initial: NoteTemplateEntry[] = [builtin()], extra?: (method: string, params: any) => unknown) {
  const mock = createTemplateMock(initial)
  const send = vi.fn(async (method: string, params: any) => {
    const result = extra?.(method, params)
    if (result !== undefined) return await result
    if (method === 'notes.list') return { notes: [], nextCursor: null }
    const handled = mock(method, params, { items: () => [], bump: () => {} })
    if (!handled.handled) throw new Error(`测试未实现的方法 ${method}`)
    return handled.result
  })
  return { client: createClient({ send, onChange: () => () => {} }), send }
}
function editor(client: AppClient, entry = builtin(), onSaved = vi.fn(async () => {})) {
  render(<TemplateEditor initial={entry} entries={[entry]} client={client} onSaved={onSaved} onClose={() => {}} />)
  return { onSaved }
}
const input = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const button = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const savedInput = (send: ReturnType<typeof vi.fn>) => send.mock.calls.filter(call => call[0] === 'noteTemplates.save').at(-1)![1]

describe('模板设置列表', () => {
  test('列出可用、有误、被占用重复；逐条显示文件与准确行号', async () => {
    const bad = parseNoteTemplate('---\nformat: 1\nid: broken\nname: 错误模板\nfields:\n  - key: 时间\n    label: 时间\n    type: text\n---\n', '坏模板.md')
    const duplicate = { ...builtin('journal'), file: '重名.md', status: 'unavailable' as const, definition: null,
      diagnostics: [{ level: 'error' as const, code: 'duplicate_template_id' as const, file: '重名.md', message: '模板编号重复：感悟.md、重名.md' }] }
    const { client } = backend([builtin(), bad, duplicate])
    render(<TemplateSection client={client} />)
    await screen.findByText('被占用重复')
    expect(screen.getByText('可用')).toBeInTheDocument()
    expect(screen.getByText('有误')).toBeInTheDocument()
    expect(screen.getByText(/坏模板.md 第 6 行.*fields\[0\].key/)).toBeInTheDocument()
    expect(screen.getByText(/模板编号重复：感悟.md、重名.md/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑坏模板.md' })).toBeDisabled()
  })

  test('复制成新类型、恢复内置被占用原因、缺失内置恢复、打开文件夹、重新读取', async () => {
    const { client, send } = backend()
    render(<TemplateSection client={client} />)
    await screen.findByRole('button', { name: '编辑会议纪要' })
    button('恢复会议纪要')
    await screen.findByText(/内置模板编号已被占用：会议纪要.md/)
    button('打开模板文件夹')
    await waitFor(() => expect(send).toHaveBeenCalledWith('noteTemplates.openFolder', {}))
    button('重新读取')
    await waitFor(() => expect(send.mock.calls.filter(c => c[0] === 'noteTemplates.list')).toHaveLength(2))
    button('复制会议纪要成新类型')
    await screen.findByRole('dialog', { name: '笔记模板编辑器' })
    expect(within(screen.getByRole('dialog', { name: '笔记模板编辑器' })).getByText('meeting_copy')).toBeInTheDocument()
    button('关闭编辑器')
    button('恢复读书笔记')
    await screen.findByRole('dialog', { name: '笔记模板编辑器' })
    expect(within(screen.getByRole('dialog', { name: '笔记模板编辑器' })).getByText('reading')).toBeInTheDocument()
  })

  test('远程页只显示本机说明，不请求模板 RPC', () => {
    render(<TemplateSection client={null} />)
    expect(screen.getByText('笔记模板只在这台电脑上管理。')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('初次读取的迟到回包不关闭后来打开的编辑器，不丢草稿', async () => {
    let resolveFirst: (value: NoteTemplateEntry[]) => void
    let first = true
    const { client } = backend(undefined, method => {
      if (method === 'noteTemplates.list' && first) { first = false; return new Promise<NoteTemplateEntry[]>(resolve => { resolveFirst = resolve }) }
    })
    render(<TemplateSection client={client} />)
    button('重新读取')
    await screen.findByRole('button', { name: '编辑会议纪要' })
    button('编辑会议纪要')
    await screen.findByRole('dialog', { name: '笔记模板编辑器' })
    input('模板名称', '保留迟到前的草稿')
    await act(async () => resolveFirst!([builtin()]))
    expect(screen.getByRole('dialog', { name: '笔记模板编辑器' })).toBeInTheDocument()
    expect(screen.getByLabelText('模板名称')).toHaveValue('保留迟到前的草稿')
  })
})

describe('模板编辑器', () => {
  test('已有选项编号只读且拒绝修改；新选项保存前可填，保存后只读', async () => {
    const { client, send } = backend()
    editor(client)
    expect(screen.getByLabelText('会议类型选项 1 编号')).toHaveAttribute('readonly')
    input('会议类型选项 1 编号', 'renamed')
    expect(screen.getByLabelText('会议类型选项 1 编号')).toHaveValue('weekly')
    button('添加会议类型选项')
    expect(screen.getByLabelText('会议类型选项 4 编号')).not.toHaveAttribute('readonly')
    input('会议类型选项 4 编号', 'review')
    input('会议类型选项 4 名称', '评审')
    await screen.findByText(/0 篇里 0 篇与新类型不符/)
    button('保存模板')
    await screen.findByText('模板已保存。')
    expect(screen.getByLabelText('会议类型选项 4 编号')).toHaveAttribute('readonly')
    const parsed = parseNoteTemplate(savedInput(send).text, '会议纪要.md')
    expect(parsed.definition!.fields[3].options.map(o => o.key)).toEqual(['weekly', 'special', 'other', 'review'])
    expect(parsed.diagnostics).toEqual([])
    button('删除会议类型选项 1')
    expect(screen.getByLabelText('会议类型选项 1 编号')).toHaveAttribute('readonly')
    expect(screen.getByLabelText('会议类型选项 1 编号')).toHaveValue('special')
  })

  test('预览标题仅在选项编号集合变化时标明选项变化', async () => {
    const { client } = backend()
    editor(client)
    input('地点类型', 'number')
    await screen.findByText(/0 篇里 0 篇与新类型不符/)
    expect(screen.getByRole('region', { name: '改类型预览' })).toHaveTextContent('地点：文字 → 数字')
    expect(screen.getByRole('region', { name: '改类型预览' })).not.toHaveTextContent('含选项变化')
    input('会议类型类型', 'multiselect')
    await screen.findByText(/0 篇里 0 篇与新类型不符/)
    expect(screen.getByRole('region', { name: '改类型预览' })).not.toHaveTextContent('含选项变化')
    input('会议类型选项 1 名称', '周会')
    expect(screen.getByRole('region', { name: '改类型预览' })).not.toHaveTextContent('含选项变化')
    button('删除会议类型选项 3')
    await screen.findByText(/0 篇里 0 篇与新类型不符/)
    expect(screen.getByRole('region', { name: '改类型预览' })).toHaveTextContent('会议类型：单选 → 多选（含选项变化）')
  })

  test('已有编号只读，新编号即时校验、定位并阻止保存；修正后字段与表单一致', async () => {
    const { client, send } = backend()
    editor(client)
    expect(screen.getByLabelText('字段 1 编号')).toHaveAttribute('readonly')
    input('字段 1 编号', 'changed')
    expect(screen.getByLabelText('字段 1 编号')).toHaveValue('meeting_time')
    expect(within(screen.getByLabelText('时间类型')).getAllByRole('option')).toHaveLength(10)
    button('＋ 加字段')
    expect(screen.getByLabelText('字段 5 编号')).not.toHaveAttribute('readonly')
    input('字段 5 编号', '非法编号')
    input('字段 5 名称', '记录人')
    expect(screen.getByRole('button', { name: '保存模板' })).toBeDisabled()
    expect(screen.getByLabelText('字段 5 编号')).toHaveAttribute('aria-invalid', 'true')
    button('定位')
    expect(screen.getByLabelText('字段 5 编号')).toHaveFocus()
    input('字段 5 编号', 'recorder')
    button('保存模板')
    await screen.findByText('模板已保存。')
    const parsed = parseNoteTemplate(savedInput(send).text, '会议纪要.md')
    expect(parsed.status).toBe('ok')
    expect(parsed.definition!.fields.at(-1)).toEqual({ key: 'recorder', label: '记录人', type: 'text', default: null, options: [] })
    expect(screen.getByLabelText('字段 5 编号')).toHaveAttribute('readonly')
  })

  test('编辑选项与默认值、上下排序、系统开关、列表列、标题、骨架及动作可保存', async () => {
    const { client, send } = backend()
    editor(client)
    input('会议类型选项 1 名称', '周会')
    button('添加会议类型选项')
    input('会议类型选项 4 编号', 'review')
    input('会议类型选项 4 名称', '评审会')
    input('会议类型默认值', 'review')
    button('下移时间')
    expect(screen.getByLabelText('字段 1 编号')).toHaveValue('place')
    fireEvent.click(screen.getByRole('checkbox', { name: '工程', exact: true }))
    input('默认归属', 'daily')
    fireEvent.click(screen.getByLabelText('列表列 归属'))
    input('新建时标题预填', '{{$date:MM-DD}} ')
    input('正文骨架', '## 新骨架\n')
    fireEvent.click(screen.getByLabelText('随手记下'))
    await screen.findByText('0 篇里 0 篇与新类型不符。原值保留，在那篇笔记里标「与模板不符」，不会被改掉。')
    button('保存模板')
    await screen.findByText('模板已保存。')
    const parsed = parseNoteTemplate(savedInput(send).text, '会议纪要.md')
    expect(parsed.status).toBe('ok')
    expect(parsed.definition!.fields[0].key).toBe('place')
    const kind = parsed.definition!.fields.find(f => f.key === 'kind')!
    expect(kind.options[0].label).toBe('周会')
    expect(kind.default).toBe('review')
    expect(parsed.definition!.system.project.show).toBe(false)
    expect(parsed.definition!.system.domain.default).toBe('daily')
    expect(parsed.definition!.list.at(-1)).toBe('$domain')
    expect(parsed.definition!.actions).toContain('quick_capture')
    expect(parsed.body).toBe('## 新骨架\n')
  })

  test('删除字段、改名称有保留旧值提示；关闭脏表单先确认', () => {
    const { client } = backend()
    editor(client)
    input('字段 2 名称', '会场')
    expect(screen.getByText(/已改名称：会场。旧笔记仍按编号对应/)).toBeInTheDocument()
    button('删除会场')
    expect(screen.getByText(/已删字段：地点。旧值保留/)).toBeInTheDocument()
    button('关闭编辑器')
    expect(screen.getByRole('alertdialog')).toHaveAccessibleName('放弃还没保存的模板改动？')
    button('取消')
    expect(screen.getByRole('dialog', { name: '笔记模板编辑器' })).toBeInTheDocument()
  })

  test('改类型预览读取全部分页，计数唯一笔记、最多列 10 篇；不调用笔记写入', async () => {
    const notes = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, title: `现场记录${i}`, props: { place: i < 12 ? '不合数字' : 5 } }))
    const { client, send } = backend(undefined, (method, params) => {
      if (method === 'notes.list') return params.cursor ? { notes: notes.slice(8), nextCursor: null } : { notes: notes.slice(0, 8), nextCursor: 'next' }
      if (method === 'notes.get') return notes.find(n => n.id === params.id)
    })
    editor(client)
    input('地点类型', 'number')
    await screen.findByText('14 篇里 12 篇与新类型不符。原值保留，在那篇笔记里标「与模板不符」，不会被改掉。')
    const preview = screen.getByRole('region', { name: '改类型预览' })
    expect(within(preview).getAllByRole('listitem')).toHaveLength(10)
    expect(preview).toHaveTextContent('列出前 10 篇')
    expect(send.mock.calls.filter(c => c[0] === 'notes.list').map(c => c[1])).toEqual([{ templateId: 'meeting', limit: 100 }, { templateId: 'meeting', limit: 100, cursor: 'next' }])
    expect(send.mock.calls.filter(c => c[0].startsWith('notes.') && !['notes.list', 'notes.get'].includes(c[0]))).toHaveLength(0)
    expect(notes[0].props.place).toBe('不合数字')
  })

  test('预览失败明确提示、阻止保存，重试后可继续', async () => {
    let fail = true
    const { client } = backend(undefined, method => {
      if (method === 'notes.list' && fail) return Promise.reject(new Error('预览失败'))
    })
    editor(client)
    input('地点类型', 'number')
    await screen.findByText('改类型预览未能完成，请重试。')
    expect(screen.getByRole('button', { name: '保存模板' })).toBeDisabled()
    fail = false
    button('重试预览')
    await screen.findByText(/0 篇里 0 篇与新类型不符/)
    expect(screen.getByRole('button', { name: '保存模板' })).toBeEnabled()
  })

  test('服务返回 error 诊断定位到表单字段，当前内容保留且不能再次保存', async () => {
    const { client } = backend(undefined, method => method === 'noteTemplates.save' ? { diagnostics: [
      { level: 'error', code: 'bad_name', file: '会议纪要.md', path: 'name', message: '服务检测名称不合要求' },
      { level: 'warning', code: 'unknown_key', file: '会议纪要.md', path: 'custom.', message: '未知属性原样保留' },
      { level: 'error', code: 'bad_default', file: '会议纪要.md', path: 'system.domain.default', message: '核对默认归属' },
    ] } : undefined)
    editor(client)
    input('模板名称', '新纪要')
    button('保存模板')
    await screen.findByText(/服务检测名称不合要求/)
    expect(screen.getByLabelText('模板名称')).toHaveValue('新纪要')
    expect(screen.getByRole('button', { name: '保存模板' })).toBeDisabled()
    fireEvent.click(within(screen.getByText(/服务检测名称不合要求/).closest('li')!).getByRole('button', { name: '定位' }))
    expect(screen.getByLabelText('模板名称')).toHaveFocus()
    fireEvent.click(within(screen.getByText(/未知属性原样保留/).closest('li')!).getByRole('button', { name: '定位' }))
    expect(screen.getByRole('dialog', { name: '笔记模板编辑器' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByText(/核对默认归属/).closest('li')!).getByRole('button', { name: '定位' }))
    expect(screen.getByLabelText('默认归属')).toHaveFocus()
  })

  test('冲突保留草稿和打开时哈希；重新读取须确认并加载外部新值', async () => {
    const original = builtin()
    const external = parseNoteTemplate(original.text.replace('name: 会议纪要', 'name: 外部纪要'), original.file)
    let conflicted = false
    const { client, send } = backend([original], method => {
      if (method === 'noteTemplates.save') { conflicted = true; return { conflict: { text: external.text, fileHash: external.fileHash } } }
      if (method === 'noteTemplates.list' && conflicted) return [external]
    })
    editor(client)
    input('模板名称', '本地纪要')
    button('保存模板')
    await screen.findByText('文件在外面被改过')
    expect(savedInput(send).expectedFileHash).toBe(original.fileHash)
    expect(screen.getByLabelText('模板名称')).toHaveValue('本地纪要')
    expect(screen.getByRole('button', { name: '保存模板' })).toBeDisabled()
    button('重新读取')
    button('放弃改动并重新读取')
    await screen.findByDisplayValue('外部纪要')
    expect(screen.queryByText('文件在外面被改过')).toBeNull()
  })

  test('冲突另存为副本保存本地草稿、新编号和空预期哈希，不覆盖外部文件', async () => {
    const original = builtin()
    const { client, send } = backend([original], (method, params) => method === 'noteTemplates.save' && params.expectedFileHash !== null ? { conflict: { text: '外部内容', fileHash: 'b'.repeat(64) } } : undefined)
    editor(client)
    input('模板名称', '我的现场纪要')
    input('正文骨架', '本地正文')
    button('保存模板')
    await screen.findByText('文件在外面被改过')
    button('另存为副本')
    await screen.findByText('已另存为副本。原文件未改动。')
    const saved = savedInput(send)
    expect(saved.file).toBe('会议纪要_copy.md')
    expect(saved.expectedFileHash).toBeNull()
    const parsed = parseNoteTemplate(saved.text, saved.file)
    expect(parsed.status).toBe('ok')
    expect(parsed.definition!.id).toBe('meeting_copy')
    expect(parsed.definition!.name).toBe('我的现场纪要（副本）')
    expect(parsed.body).toBe('本地正文')
    expect((await client.request<NoteTemplateEntry[]>('noteTemplates.list', {})).find(e => e.file === original.file)!.text).toBe(original.text)
  })

  test('分页循环拒绝假完成', async () => {
    const { client } = backend([], method => method === 'notes.list' ? { notes: [], nextCursor: 'same' } : undefined)
    await expect(loadTemplateNotes(client, 'meeting')).rejects.toThrow('笔记分页游标重复')
  })

  test('保存传输失败保留草稿和预期哈希，重试成功；刷新失败仍明确文件已保存', async () => {
    let failed = false
    const { client, send } = backend(undefined, method => {
      if (method === 'noteTemplates.save' && !failed) { failed = true; return Promise.reject(new Error('网络失败')) }
    })
    editor(client, builtin(), vi.fn(async () => { throw new Error('列表失败') }))
    input('模板名称', '保留我的草稿')
    button('保存模板')
    await screen.findByText('保存没有完成，当前改动已保留。')
    expect(screen.getByLabelText('模板名称')).toHaveValue('保留我的草稿')
    button('保存模板')
    await screen.findByText('模板已保存，但列表未能刷新，请关闭编辑器后重新读取列表。')
    expect(screen.getByText('模板已保存。')).toBeInTheDocument()
    expect(send.mock.calls.filter(c => c[0] === 'noteTemplates.save').every(c => c[1].expectedFileHash === builtin().fileHash)).toBe(true)
  })

  test('外部文件损坏时重新读取不丢本地草稿，仍可另存有效副本', async () => {
    let conflicted = false
    const bad = parseNoteTemplate('坏文件', '会议纪要.md')
    const { client } = backend(undefined, (method, params) => {
      if (method === 'noteTemplates.save' && params.expectedFileHash !== null) { conflicted = true; return { conflict: { text: bad.text, fileHash: bad.fileHash } } }
      if (method === 'noteTemplates.list' && conflicted) return [bad]
    })
    editor(client)
    input('模板名称', '本地有效草稿')
    button('保存模板')
    await screen.findByText('文件在外面被改过')
    button('重新读取')
    button('放弃改动并重新读取')
    await screen.findByText('外部文件目前有误。这里的改动已保留，请修复文件后再读取，或另存为副本。')
    expect(screen.getByLabelText('模板名称')).toHaveValue('本地有效草稿')
    expect(screen.getByRole('button', { name: '另存为副本' })).toBeEnabled()
    button('另存为副本')
    await screen.findByText('已另存为副本。原文件未改动。')
    expect(screen.getByLabelText('模板名称')).toHaveValue('本地有效草稿（副本）')
  })

  test('编辑器复制调用 duplicate 生成新类型；有草稿时先保存，避免丢稿', async () => {
    const { client, send } = backend()
    editor(client)
    button('复制成新类型')
    await screen.findByText('已复制成新类型。')
    expect(screen.getByText('meeting_copy')).toBeInTheDocument()
    expect(send.mock.calls.some(c => c[0] === 'noteTemplates.duplicate' && c[1].id === 'meeting')).toBe(true)
    input('模板名称', '新副本名称')
    expect(screen.getByRole('button', { name: '复制成新类型' })).toBeDisabled()
  })

  test('删除字段清理列表引用；新字段改编号时列表引用跟随', async () => {
    const { client, send } = backend()
    editor(client)
    button('删除地点')
    button('＋ 加字段')
    input('字段 4 编号', 'custom')
    input('字段 4 名称', '自选')
    fireEvent.click(screen.getByLabelText('列表列 自选'))
    input('字段 4 编号', 'custom_new')
    button('保存模板')
    await screen.findByText('模板已保存。')
    const parsed = parseNoteTemplate(savedInput(send).text, '会议纪要.md')
    expect(parsed.definition!.list).not.toContain('place')
    expect(parsed.definition!.list).not.toContain('custom')
    expect(parsed.definition!.list).toContain('custom_new')
  })

  test.each([
    ['text', '示例', '示例'], ['date', 'today', 'today'], ['datetime', 'now', 'now'],
    ['select', 'one', 'one'], ['multiselect', 'one', ['one']], ['people', '张三, 李四', ['张三', '李四']],
    ['tags', '甲, 乙', ['甲', '乙']], ['number', '-1.25', -1.25], ['checkbox', 'false', false], ['url', 'https://example.com', 'https://example.com'],
  ])('类型 %s 的默认值生成合法模板', async (type, value, expected) => {
    const { client, send } = backend()
    editor(client)
    button('＋ 加字段')
    input('字段 5 编号', 'sample')
    input('字段 5 名称', '样本')
    input('样本类型', type as string)
    if (type === 'select' || type === 'multiselect') {
      button('添加样本选项')
      input('样本选项 1 编号', 'one')
      input('样本选项 1 名称', '选项一')
    }
    if (type === 'multiselect') {
      const select = screen.getByLabelText('样本默认值') as HTMLSelectElement
      select.options[0].selected = true
      fireEvent.change(select)
    } else {
      if (type === 'number') { input('样本默认值', '-'); expect(screen.getByLabelText('样本默认值')).toHaveValue('-') }
      input('样本默认值', value as string)
    }
    button('保存模板')
    await screen.findByText('模板已保存。')
    const parsed = parseNoteTemplate(savedInput(send).text, '会议纪要.md')
    expect(parsed.status).toBe('ok')
    expect(parsed.definition!.fields.at(-1)!.default).toEqual(expected)
  })
})

describe('检查数据提示', () => {
  test('笔记提示的表名与字段名显示中文，保留原因和值', async () => {
    const { client } = backend([], method => method === 'data.check' ? { ok: true, totalIssues: 0, issues: [], totalWarnings: 3,
      warnings: [
        { table: 'notes', rowId: null, itemId: null, field: 'purge_after_ms', value: '2', reason: '回收站有已过期笔记，等待清理' },
        { table: 'notes', rowId: null, itemId: null, field: 'template_id', value: 'inspect', reason: '找不到当前模板，旧笔记仍可查看' },
        { table: 'notes', rowId: null, itemId: null, field: 'template_id_check', value: '', reason: '模板文件夹无法安全读取' },
      ] } : undefined)
    const { container } = render(<StatusSection syncStatus={null} dataClient={client} />)
    button('检查数据')
    await screen.findByText('提示 · 到期笔记数：2（回收站有已过期笔记，等待清理）')
    expect(screen.getByText('笔记 · 回收站')).toBeInTheDocument()
    expect(screen.getByText('提示 · 模板编号：inspect（找不到当前模板，旧笔记仍可查看）')).toBeInTheDocument()
    expect(screen.getByText('提示 · 模板检查：（模板文件夹无法安全读取）')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/notes|purge_after_ms|template_id/)
  })

  test.each([true, false])('提示与问题分开、总提示数和截断数量单独显示；ok=%s', async ok => {
    const { client } = backend([], method => method === 'data.check' ? { ok, totalIssues: ok ? 0 : 2,
      issues: ok ? [] : [{ table: 'items', rowId: '1', itemId: '事项一', field: '日期', value: '错误值', reason: '需修复' }],
      totalWarnings: 12, warnings: [{ table: 'notes', rowId: '笔记一', itemId: null, field: '模板', value: 'meeting', reason: '模板已更新，原值保留' }] } : undefined)
    render(<StatusSection syncStatus={null} dataClient={client} />)
    button('检查数据')
    await screen.findByText('共 12 条提示，列出前 1 条。提示供你核对，不影响检查结果。')
    expect(screen.getByText('提示 · 模板：meeting（模板已更新，原值保留）').closest('.set-row')).not.toHaveClass('danger')
    expect(screen.getByText('笔记一')).toBeInTheDocument()
    if (!ok) expect(screen.getByText(/共 2 处问题/)).toBeInTheDocument()
    else expect(screen.getByText(/本次检查没有发现问题/)).toBeInTheDocument()
  })
})

for (const action of ['编辑会议纪要', '复制会议纪要成新类型', '恢复会议纪要']) test(`异步打开模板后关闭恢复触发焦点：${action}`, async () => {
  const h = backend(action === '恢复会议纪要' ? [] : [builtin()], method => {
    if (['noteTemplates.get', 'noteTemplates.duplicate', 'noteTemplates.restoreBuiltin'].includes(method)) {
      document.body.tabIndex = -1
      document.body.focus()
    }
  })
  const view = render(<TemplateSection client={h.client} />)
  try {
    await screen.findByRole('button', { name: action })
    await waitFor(() => expect(screen.queryByText('正在读取模板…')).toBeNull())
    const opener = screen.getByRole('button', { name: action })
    opener.focus(); fireEvent.click(opener)
    await screen.findByRole('dialog', { name: '笔记模板编辑器' })
    await waitFor(() => expect(opener).toBeEnabled())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(opener).toHaveFocus()
  } finally { view.unmount(); document.body.removeAttribute('tabindex') }
})
