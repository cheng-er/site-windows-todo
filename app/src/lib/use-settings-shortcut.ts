import { useEffect } from 'react'
import { escDepth } from './esc-stack'

/** Ctrl+, / Cmd+, 在输入框中同样响应；已有弹层时让位。第二段再挂进 App。 */
export function useSettingsShortcut(onOpen: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key !== ',') return
      if (escDepth() > 0) return
      event.preventDefault()
      onOpen()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onOpen])
}
