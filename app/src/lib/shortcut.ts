export interface KeyLike {
  code: string
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/** 按键 → 组合键写法（'Ctrl+Alt+Space'）。只按了修饰键或别的键时返回 null（还没录完）。
 *  合不合格由 core 的 shortcutProblem 一处判断。
 *  平时按物理键位（code）认；code 是空的时候按 key 认——实机上别的软件的系统热键
 *  吞掉「按下」、只放过「松开」时，那一下松开就是这样（code 空、key 是 'y'）。 */
export function comboFromKey(e: KeyLike): string | null {
  let key: string | null = null
  const c = e.code
  if (/^Key[A-Z]$/.test(c)) key = c.slice(3)
  else if (/^Digit[0-9]$/.test(c)) key = c.slice(5)
  else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(c)) key = c
  else if (c === 'Space') key = 'Space'
  else if (!c) {
    const k = e.key
    if (/^[a-zA-Z0-9]$/.test(k)) key = k.toUpperCase()
    else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(k)) key = k
    else if (k === ' ') key = 'Space'
  }
  if (!key || e.metaKey) return null
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean)
  return [...mods, key].join('+')
}
