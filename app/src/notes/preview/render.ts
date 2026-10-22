import DOMPurify from 'dompurify'
import MarkdownIt from 'markdown-it'
import { createNoteMarkdown, noteTaskFromToken, type TaskBlock } from '@core/notes/markdown'

export type NoteTaskState = 'open' | 'done' | 'missing' | null

export interface NotePreviewContext {
  taskState(blockId: string): NoteTaskState
}

export function renderNotePreview(body: string, ctx: NotePreviewContext): string {
  const md = createNoteMarkdown()
  const tokens = md.parse(body, {})
  const projection = new Map<number, { checked: boolean; badge: string }>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const task = noteTaskFromToken(token)
    if (task) {
      const state = task.blockId ? ctx.taskState(task.blockId) : null
      const checked = state === 'done' ? true : state === 'open' ? false : task.checked
      const badge = task.duplicateOf !== null ? '重复的待办标记'
        : state === 'missing' ? '原待办已删除' : state === 'open' ? '待办 · 未处理' : ''
      projection.set(task.line, { checked, badge })
      token.attrJoin('class', 'note-task' + (checked ? ' is-done' : ''))
      const inline = tokens[i + 2]
      const open = new MarkdownIt.Token('note_task_open', 'span', 1)
      open.meta = { noteTask: task }
      const close = new MarkdownIt.Token('note_task_close', 'span', -1)
      close.meta = { noteTask: task }
      inline.children = [open, ...(inline.children ?? []), close]
    }
    // markdown-it expresses table alignment as style; translate its fixed values to classes.
    if (token.type === 'th_open' || token.type === 'td_open') {
      const style = String(token.attrGet('style') ?? '')
      token.attrs = token.attrs?.filter(([name]) => name !== 'style') ?? null
      const alignment = /^text-align:(left|center|right)$/.exec(style)?.[1]
      if (alignment) token.attrJoin('class', 'note-align-' + alignment)
    }
  }
  md.renderer.rules.note_task_open = (items, index) => {
    const task = items[index].meta!.noteTask as TaskBlock
    const { checked } = projection.get(task.line)!
    return `<span class="note-task-content${checked ? ' is-done' : ''}"><span class="note-task-check" role="checkbox" aria-checked="${checked}" aria-disabled="true" aria-label="${checked ? '已完成' : '未完成'}">${checked ? '✓' : ''}</span><span class="note-task-text">`
  }
  md.renderer.rules.note_task_close = (items, index) => {
    const task = items[index].meta!.noteTask as TaskBlock
    const { badge } = projection.get(task.line)!
    return '</span>' + (badge ? `<span class="note-task-badge">${md.utils.escapeHtml(badge)}</span>` : '') + '</span>'
  }
  const html = md.renderer.render(tokens, md.options, {})
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'strong', 'em', 's', 'code', 'pre',
      'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'hr', 'a', 'span'],
    ALLOWED_ATTR: ['class', 'href', 'title', 'start', 'data-line', 'data-checked', 'data-block-id',
      'data-duplicate-of', 'role', 'aria-checked', 'aria-disabled', 'aria-label'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    // These fixed metadata fields are not URLs. Keep the URI policy strict for href.
    ADD_URI_SAFE_ATTR: ['start', 'data-line', 'data-checked', 'data-block-id', 'data-duplicate-of',
      'aria-checked', 'aria-disabled', 'aria-label'],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'svg', 'math', 'img'],
    FORBID_ATTR: ['style'],
    RETURN_TRUSTED_TYPE: false,
  })
}
