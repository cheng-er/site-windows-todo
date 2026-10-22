import { useRef, useState } from 'react'
import { MarkdownEditor, type MarkdownEditorHandle } from './MarkdownEditor'

const samples = {
  markdown: '# Markdown 编辑器\n\n正文使用等宽字体，支持 **加粗**、*斜体*、~~删除线~~ 与 [链接](https://example.com)。\n\n## 今天的记录\n\n- 检查混凝土浇筑记录\n- [ ] 复核钢筋隐蔽验收\n- [x] 整理材料进场照片\n\n> 在源码中编辑，页面负责保存。\n\n```ts\nconst note = "闪记 1.7"\n```\n\n按 Ctrl+S 触发保存回调，Escape 触发退出回调。\n',
  markers: '# 块标记与待办关联\n\n块标记保留在源码里，默认淡化。行尾小标属于装饰，复制只包含正文。\n\n- [ ] 复核钢筋隐蔽验收 ^t-abc12345\n- [x] 整理材料进场照片 ^t-def67890\n- [ ] 原待办已删除 ^t-miss1234\n\n## 待办状态优先\n\n正文中的复选框不会因关联待办的状态而被改写。\n',
}
const badges = { 't-abc12345': 'open', 't-def67890': 'done', 't-miss1234': 'missing' } as const

export function EditorPlayground({ onClose }: { onClose(): void }) {
  const initial = new URLSearchParams(window.location.search).get('sample') === 'markers' ? 'markers' : 'markdown'
  const [sample, setSample] = useState<'markdown' | 'markers'>(initial)
  const [readOnly, setReadOnly] = useState(false)
  const [show, setShow] = useState(false)
  const [status, setStatus] = useState('就绪')
  const editor = useRef<MarkdownEditorHandle>(null)
  return <section className="editor-playground" aria-label="Markdown 编辑器开发预览">
    <header>
      <h2>Markdown 编辑器 · 开发预览</h2>
      <button onClick={() => setSample('markdown')}>普通正文</button>
      <button onClick={() => setSample('markers')}>块标记与小标</button>
      <label><input type="checkbox" checked={readOnly} onChange={event => setReadOnly(event.target.checked)} />只读</label>
      <label><input type="checkbox" checked={show} onChange={event => setShow(event.target.checked)} />显示标记</label>
      <button onClick={onClose}>关闭</button>
    </header>
    <MarkdownEditor ref={editor} docId={sample} initialText={samples[sample]} readOnly={readOnly}
      placeholder="写点什么…" blockMarkers={show ? 'show' : 'dim'}
      taskBadges={badges}
      onChange={text => setStatus(`正文 ${text.length} 字符`)}
      onComposingChange={value => setStatus(value ? '组合输入中' : '组合输入结束')}
      onSave={() => setStatus(`保存回调 · ${editor.current!.getText().length} 字符`)}
      onEscape={() => setStatus('Escape 回调')} />
    <output>{status} · 切换正文可验证光标和撤销栈恢复；本页不保存。</output>
  </section>
}
