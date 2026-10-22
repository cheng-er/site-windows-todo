import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { EditorSession } from './editor-session'
import './markdown-editor.css'

export interface MarkdownEditorProps {
  docId: string
  initialText: string
  resetKey?: number
  readOnly?: boolean
  placeholder?: string
  onChange(text: string): void
  onComposingChange?(composing: boolean): void
  onSave?(): void
  onEscape?(): void
  blockMarkers?: 'dim' | 'show'
  taskBadges?: Record<string, 'open' | 'done' | 'missing'>
}

export interface MarkdownEditorHandle {
  focus(): void
  getText(): string
  getSelection(): { from: number; to: number }
  setSelection(from: number, to?: number): void
  replaceRange(from: number, to: number, text: string): void
  isComposing(): boolean
  dropCache(docId: string): void
}

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(function MarkdownEditor(props, ref) {
  const host = useRef<HTMLDivElement>(null)
  const session = useRef<EditorSession | null>(null)

  useLayoutEffect(() => {
    session.current ??= new EditorSession(host.current!, props)
    session.current.sync(props)
  })

  useLayoutEffect(() => {
    return () => {
      session.current?.destroy()
      session.current = null
    }
  }, [])

  useImperativeHandle(ref, () => ({
    focus: () => session.current!.view.focus(),
    getText: () => session.current!.view.state.doc.toString(),
    getSelection: () => {
      const { from, to } = session.current!.view.state.selection.main
      return { from, to }
    },
    setSelection: (from, to = from) => session.current!.setSelection(from, to),
    replaceRange: (from, to, text) => session.current!.replaceRange(from, to, text),
    isComposing: () => session.current!.composing,
    dropCache: docId => session.current!.dropCache(docId),
  }), [])

  return <div className="markdown-editor" ref={host} />
})
