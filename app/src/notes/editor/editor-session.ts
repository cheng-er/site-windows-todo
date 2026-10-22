import { Annotation, Compartment, EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, isolateHistory } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { indentUnit } from '@codemirror/language'
import { editorDecorations, markerConfiguration } from './editor-extensions'
import type { MarkdownEditorProps } from './MarkdownEditor'

const externalReset = Annotation.define<boolean>()
interface CachedDocument {
  state: EditorState
  scroll?: ReturnType<EditorView['scrollSnapshot']>
  top: number
  left: number
}

export class EditorSession {
  readonly view: EditorView
  composing = false
  private props: MarkdownEditorProps
  private readonly options = new Compartment()
  private readonly cache = new Map<string, CachedDocument>()
  private current: CachedDocument
  private cacheCurrent = true
  private finishing = false
  private compositionGeneration = 0
  private destroyed = false
  private readonly host: HTMLElement

  constructor(host: HTMLElement, props: MarkdownEditorProps) {
    this.host = host
    this.props = props
    // Capture start before CodeMirror can dispatch a selection-deletion transaction.
    host.addEventListener('compositionstart', this.startComposition, true)
    // Bubble end after CodeMirror's native observer schedules its final DOM flush.
    host.addEventListener('compositionend', this.endComposition)
    host.addEventListener('keydown', this.shortcut, true)
    this.current = this.createDocument(props)
    this.cache.set(props.docId, this.current)
    this.view = new EditorView({ state: this.current.state, parent: host })
  }

  private configuration(props: MarkdownEditorProps): Extension {
    return [
      EditorState.readOnly.of(!!props.readOnly), EditorView.editable.of(!props.readOnly),
      placeholder(props.placeholder ?? ''), markerConfiguration(props),
    ]
  }

  private createDocument(props: MarkdownEditorProps): CachedDocument {
    return {
      top: 0, left: 0,
      state: EditorState.create({ doc: props.initialText, extensions: [
        markdown({ base: markdownLanguage, completeHTMLTags: false, pasteURLAsLink: false }),
        history(), indentUnit.of('  '), EditorView.lineWrapping, editorDecorations,
        EditorView.contentAttributes.of({ spellcheck: 'false', 'aria-label': 'Markdown 编辑器', tabindex: '0' }),
        this.options.of(this.configuration(props)),
        // Also guard DOM/history transactions. Only explicit external resets bypass readOnly.
        EditorState.changeFilter.of(tr => !tr.startState.readOnly || !!tr.annotation(externalReset)),
        Prec.high(keymap.of([
          { key: 'Tab', run: view => this.inList(view) && indentMore(view), shift: view => this.inList(view) && indentLess(view) },
        ])),
        keymap.of([...historyKeymap, ...defaultKeymap]),
        EditorView.domEventHandlers({ paste: event => {
          const data = event.clipboardData
          if (data && !Array.from(data.types).includes('text/plain') &&
              Array.from(data.items).some(item => item.type.startsWith('image/'))) {
            event.preventDefault()
            return true
          }
          return false
        } }),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !this.composing && !this.finishing) this.props.onChange(update.state.doc.toString())
        }),
      ] }),
    }
  }

  private inList(view: EditorView): boolean {
    const { from, to } = view.state.selection.main
    const first = view.state.doc.lineAt(from), last = view.state.doc.lineAt(to)
    for (let n = first.number; n <= last.number; n++) {
      if (!/^\s*(?:[-+*]|\d+[.)])\s/.test(view.state.doc.line(n).text)) return false
    }
    return !view.state.readOnly
  }

  sync(props: MarkdownEditorProps) {
    const previous = this.props
    if (previous.docId !== props.docId) {
      this.finishComposition()
      this.current.state = this.view.state
      this.current.scroll = this.view.scrollSnapshot()
      this.current.top = this.view.scrollDOM.scrollTop
      this.current.left = this.view.scrollDOM.scrollLeft
      if (this.cacheCurrent) this.cache.set(previous.docId, this.current)
      this.props = props
      this.current = this.cache.get(props.docId) ?? this.createDocument(props)
      this.cache.delete(props.docId)
      this.cache.set(props.docId, this.current)
      this.cacheCurrent = true
      while (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value!)
      this.view.setState(this.current.state)
      this.view.dispatch({ effects: this.options.reconfigure(this.configuration(props)) })
      if (this.current.scroll) this.view.dispatch({ effects: this.current.scroll })
      this.view.scrollDOM.scrollTop = this.current.top
      this.view.scrollDOM.scrollLeft = this.current.left
    } else {
      this.props = props
      if (previous.readOnly !== props.readOnly || previous.placeholder !== props.placeholder ||
          previous.blockMarkers !== props.blockMarkers || previous.taskBadges !== props.taskBadges) {
        this.view.dispatch({ effects: this.options.reconfigure(this.configuration(props)) })
      }
      if (!Object.is(previous.resetKey, props.resetKey)) this.resetDocument(props)
    }
  }

  private resetDocument(props: MarkdownEditorProps) {
    const tr = this.view.state.update({
      changes: { from: 0, to: this.view.state.doc.length, insert: props.initialText },
      annotations: [isolateHistory.of('full'), externalReset.of(true)],
      userEvent: 'input',
    })
    if (this.current.scroll) this.current.scroll = this.current.scroll.map(tr.changes)
    this.view.dispatch(tr)
  }

  setSelection(from: number, to: number) {
    this.view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true })
  }

  replaceRange(from: number, to: number, text: string) {
    if (this.view.state.readOnly) return
    this.view.dispatch({ changes: { from, to, insert: text }, annotations: isolateHistory.of('full'), userEvent: 'input' })
  }

  dropCache(docId: string) {
    this.cache.delete(docId)
    // Do not discard visible content or accidentally reinsert it when switching away.
    if (docId === this.props.docId) this.cacheCurrent = false
  }

  private startComposition = () => {
    if (this.composing) return
    if (this.finishing) this.finishComposition()
    this.compositionGeneration++
    this.composing = true
    this.props.onComposingChange?.(true)
  }

  private endComposition = () => {
    if (!this.composing) return
    this.composing = false
    this.finishing = true
    const generation = this.compositionGeneration
    // This is an end-of-event DOM flush boundary, not an input debounce or save timer.
    queueMicrotask(() => {
      if (!this.destroyed && generation === this.compositionGeneration) this.finishComposition()
    })
  }

  private finishComposition() {
    const pending = this.composing || this.finishing
    this.composing = false
    this.finishing = false
    this.compositionGeneration++
    if (pending) {
      this.props.onComposingChange?.(false)
      this.props.onChange(this.view.state.doc.toString())
    }
  }

  private shortcut = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      if (this.composing || this.finishing || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      this.props.onEscape?.()
    } else if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      if (!this.composing && !this.finishing && !event.isComposing && event.keyCode !== 229) this.props.onSave?.()
    }
  }

  destroy() {
    this.destroyed = true
    this.compositionGeneration++
    if (this.composing || this.finishing) this.props.onComposingChange?.(false)
    this.host.removeEventListener('compositionstart', this.startComposition, true)
    this.host.removeEventListener('compositionend', this.endComposition)
    this.host.removeEventListener('keydown', this.shortcut, true)
    this.view.destroy()
    this.cache.clear()
  }
}
