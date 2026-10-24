import { useMemo, type MouseEvent } from 'react'
import { renderNotePreview, type NotePreviewContext } from './render'
import './note-preview.css'

export interface NotePreviewProps {
  body: string
  ctx: NotePreviewContext
  onOpenLink(url: string): void
}

export function NotePreview({ body, ctx, onOpenLink }: NotePreviewProps) {
  const html = useMemo(() => renderNotePreview(body, ctx), [body, ctx])
  function onClick(event: MouseEvent<HTMLDivElement>) {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    if (!link || !event.currentTarget.contains(link)) return
    event.preventDefault()
    const url = link.getAttribute('href')
    if (url) onOpenLink(url)
  }
  return <div className="note-preview" onClick={onClick} onAuxClick={event => { if (event.button === 1) onClick(event) }} dangerouslySetInnerHTML={{ __html: html }} />
}
