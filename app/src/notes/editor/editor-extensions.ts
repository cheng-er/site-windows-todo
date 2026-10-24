import { EditorState, Facet, RangeSetBuilder, StateField, type Extension } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import type { MarkdownEditorProps } from './MarkdownEditor'

type MarkerOptions = Pick<MarkdownEditorProps, 'blockMarkers' | 'taskBadges'>
const markerOptions = Facet.define<MarkerOptions, MarkerOptions>({ combine: values => values[0] ?? {} })

class TaskBadge extends WidgetType {
  readonly status: 'open' | 'done' | 'missing'
  constructor(status: 'open' | 'done' | 'missing') { super(); this.status = status }
  eq(other: TaskBadge) { return this.status === other.status }
  toDOM() {
    const badge = document.createElement('span')
    badge.className = 'cm-task-badge'
    badge.textContent = '以待办为准'
    badge.setAttribute('contenteditable', 'false')
    badge.setAttribute('aria-label', '以待办为准')
    badge.dataset.taskState = this.status
    return badge
  }
  ignoreEvent() { return true }
}

// Only parsed GFM tasks can own markers, so paragraphs and code cannot claim ids.
// Rebuild when background parsing advances as well as after edits/config changes.
const markers = StateField.define<DecorationSet>({
  create: state => buildMarkers(state),
  update: (value, tr) => tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
      tr.state.facet(markerOptions) !== tr.startState.facet(markerOptions)
    ? buildMarkers(tr.state) : value,
  provide: field => EditorView.decorations.from(field),
})

function buildMarkers(state: EditorState): DecorationSet {
  const options = state.facet(markerOptions)
  const builder = new RangeSetBuilder<Decoration>()
  const seen = new Set<string>()
  const mark = Decoration.mark({ class: 'cm-block-marker' })
  syntaxTree(state).iterate({ enter(node) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return false
    if (node.name !== 'Task') return
    const line = state.doc.lineAt(node.from)
    const match = /[ \t]\^(t-[a-z0-9]{8})[ \t]*$/.exec(line.text)
    if (!match) return false
    if (options.blockMarkers !== 'show') builder.add(line.from + match.index, line.to, mark)
    const id = match[1], status = options.taskBadges?.[id]
    if (!seen.has(id) && status) builder.add(line.to, line.to, Decoration.widget({ widget: new TaskBadge(status), side: 1 }))
    seen.add(id)
    return false
  } })
  return builder.finish()
}

export function markerConfiguration(options: MarkerOptions): Extension {
  return markerOptions.of({ blockMarkers: options.blockMarkers, taskBadges: options.taskBadges })
}

export const editorDecorations: Extension = [markers, syntaxHighlighting(HighlightStyle.define([
  { tag: tags.heading, color: 'var(--ink)', fontWeight: '700' },
  { tag: tags.strong, color: 'var(--ink)', fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.processingInstruction, tags.meta, tags.atom], color: 'var(--ink3)' },
  { tag: [tags.url, tags.link], color: 'var(--ink2)', textDecoration: 'underline' },
  { tag: [tags.monospace, tags.quote], color: 'var(--ink2)' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
]))]
