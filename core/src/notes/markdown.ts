import MarkdownItFactory, { type MarkdownIt, type Token } from 'markdown-it'

export interface TaskBlock {
  /** 0-based physical line; from/to are UTF-16 offsets, excluding the newline. */
  line: number
  from: number
  to: number
  /** First task line, retaining inline Markdown, without checkbox / marker. */
  text: string
  checked: boolean
  blockId: string | null
  /** 0-based line of the first occurrence; duplicate blockId is null. */
  duplicateOf: number | null
  headingPath: string[]
}

export interface Heading {
  line: number
  from: number
  to: number
  level: number
  text: string
}

export interface BlockMarkerEdit { body: string; changed: boolean }

const BLOCK_MARKER = /[ \t]\^(t-[a-z0-9]{8})[ \t]*$/
const BLOCK_ID = /^t-[a-z0-9]{8}$/
const CHECKBOX = /^\[([ xX])\](?:[ \t]+|$)/
const originalSource = Symbol('noteOriginalSource')

// Select native rules using the public Ruler API, preserving markdown-it's own syntax handling.
function builtinInlineRule(name: string) {
  const ruler = new MarkdownItFactory().inline.ruler
  ruler.enableOnly(name)
  return ruler.getRules('')[0]!
}

const imageRule = builtinInlineRule('image')
const backticksRule = builtinInlineRule('backticks')

function sourceLines(body: string): { text: string; from: number; to: number }[] {
  return Array.from(body.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g), m => ({
    text: m[1]!, from: m.index, to: m.index + m[1]!.length,
  }))
}

function inlineText(tokens: Token[]): string {
  return tokens.map(t => t.type === 'image' ? inlineText(t.children ?? [])
    : ['text', 'text_special', 'code_inline'].includes(t.type) ? t.content
    : ['softbreak', 'hardbreak'].includes(t.type) ? ' ' : '').join('')
}

/** One task plugin supplies both parseNoteBlocks and renderer metadata. No DOM involved. */
function noteTasks(md: MarkdownIt): void {
  const codeRanges = new WeakMap<Token, [number, number]>()
  md.inline.ruler.at('backticks', (state, silent) => {
    const start = state.pos
    const count = state.tokens.length
    const result = backticksRule(state, silent)
    const token = state.tokens[state.tokens.length - 1]
    if (!silent && state.tokens.length > count && token?.type === 'code_inline') {
      codeRanges.set(token, [start, state.pos])
    }
    return result
  })
  md.core.ruler.before('normalize', 'note_source', state => {
    state.env[originalSource] = state.src
  })
  md.core.ruler.after('inline', 'note_tasks', state => {
    if (state.inlineMode) return
    const lines = sourceLines(state.env[originalSource] as string)
    const seen = new Map<string, number>()
    const path: { level: number; text: string }[] = []
    for (let i = 0; i < state.tokens.length; i++) {
      const token = state.tokens[i]!
      const inline = state.tokens[i + 1]
      if (token.type === 'heading_open' && inline?.type === 'inline') {
        const level = Number(token.tag.slice(1))
        while (path.length && path[path.length - 1]!.level >= level) path.pop()
        path.push({ level, text: inlineText(inline.children ?? []) })
      }
      if (token.type !== 'list_item_open' || !token.map) continue
      const paragraph = state.tokens[i + 1]
      const content = state.tokens[i + 2]
      if (paragraph?.type !== 'paragraph_open' || content?.type !== 'inline' || !content.map) continue
      const checkbox = CHECKBOX.exec(content.content)
      if (!checkbox) continue
      const line = content.map[0]
      // An item beginning on a later line is not a checkbox at the start of this list item.
      if (line !== token.map[0]) continue
      const source = lines[line]!
      const firstLine = content.content.split('\n', 1)[0]!
      const marker = BLOCK_MARKER.exec(firstLine)
      const hasMarker = marker !== null && BLOCK_MARKER.test(source.text)
        && !(content.children ?? []).some(child => {
          const range = codeRanges.get(child)
          return range && range[0] <= marker.index && marker.index < range[1]
        })
      const id = hasMarker ? marker[1]! : null
      const duplicateOf = id === null ? null : seen.get(id) ?? null
      if (id !== null && duplicateOf === null) seen.set(id, line)
      const task: TaskBlock = {
        line, from: source.from, to: source.to,
        text: firstLine.slice(checkbox[0].length, hasMarker ? marker.index : undefined).trimEnd(),
        checked: checkbox[1]!.toLowerCase() === 'x',
        blockId: duplicateOf === null ? id : null,
        duplicateOf, headingPath: path.map(h => h.text),
      }
      token.meta = { ...token.meta, noteTask: task }
      token.attrSet('data-line', line)
      token.attrSet('data-checked', String(task.checked))
      if (task.blockId) token.attrSet('data-block-id', task.blockId)
      if (duplicateOf !== null) token.attrSet('data-duplicate-of', duplicateOf)
      // Re-tokenize the task content here, before core linkify / text_join. Preserve continuation lines.
      const tail = content.content.slice(firstLine.length)
      content.content = firstLine.slice(checkbox[0].length, hasMarker ? marker.index : undefined) + tail
      content.children = []
      md.inline.parse(content.content, md, state.env, content.children)
    }
  })
}

export function createNoteMarkdown(): MarkdownIt {
  const md = new MarkdownItFactory({ html: false, linkify: true, typographer: false, breaks: true })
  md.enable(['table', 'strikethrough'])
  md.validateLink = url => /^(?:https?:|mailto:)/i.test(url)
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false })
  md.linkify.add('ftp:', null).add('mailto:', null).add('//', null)
  // Image destinations may be relative or disallowed link schemes: they are never rendered as URLs.
  // Delegate syntax (including reference images) to the pinned markdown-it image rule.
  md.inline.ruler.at('image', (state, silent) => {
    const validate = md.validateLink
    md.validateLink = () => true
    try { return imageRule(state, silent) }
    finally { md.validateLink = validate }
  })
  md.renderer.rules.image = (tokens, index) => md.utils.escapeHtml('图片未加载：' + inlineText(tokens[index]!.children ?? []))
  md.use(noteTasks)
  return md
}

/** The plugin owns this metadata; consumers never infer tasks from rendered HTML. */
export function noteTaskFromToken(token: Token): TaskBlock | null {
  return (token.meta?.noteTask as TaskBlock | undefined) ?? null
}

export function parseNoteBlocks(body: string): { tasks: TaskBlock[]; headings: Heading[] } {
  const tokens = createNoteMarkdown().parse(body, {})
  const lines = sourceLines(body)
  const tasks: TaskBlock[] = []
  const headings: Heading[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    const task = noteTaskFromToken(token)
    if (task) tasks.push(task)
    if (token.type !== 'heading_open' || !token.map) continue
    const line = token.map[0]
    headings.push({ line, from: lines[line]!.from, to: lines[token.map[1] - 1]!.to,
      level: Number(token.tag.slice(1)), text: inlineText(tokens[i + 1]?.children ?? []) })
  }
  return { tasks, headings }
}

export function newBlockId(random: () => number = Math.random): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let id = 't-'
  for (let i = 0; i < 8; i++) {
    const value = random()
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError('random must return a number in [0, 1)')
    id += alphabet[Math.floor(value * alphabet.length)]!
  }
  return id
}

function editMarker(body: string, line: number, blockId: string, remove: boolean): BlockMarkerEdit {
  if (!BLOCK_ID.test(blockId)) throw new TypeError('Invalid blockId')
  if (!Number.isInteger(line)) return { body, changed: false }
  const task = parseNoteBlocks(body).tasks.find(t => t.line === line)
  if (!task) return { body, changed: false }
  const source = body.slice(task.from, task.to)
  const marker = BLOCK_MARKER.exec(source)
  if (remove) {
    if (!marker || marker[1] !== blockId || (task.blockId === null && task.duplicateOf === null)) return { body, changed: false }
    return { body: body.slice(0, task.from + marker.index) + body.slice(task.to), changed: true }
  }
  if (marker) return { body, changed: false }
  // 块 ID 全文唯一：已被别的任务行占用（含重复项）时不写，避免抢走已拆出待办的标记。
  if (BLOCK_MARKER_ANYWHERE(body, blockId)) return { body, changed: false }
  const updated = body.slice(0, task.to) + ' ^' + blockId + body.slice(task.to)
  const candidate = parseNoteBlocks(updated).tasks.find(t => t.line === line)
  if (!candidate || (candidate.blockId === null && candidate.duplicateOf === null)) return { body, changed: false }
  return { body: updated, changed: true }
}

function BLOCK_MARKER_ANYWHERE(body: string, blockId: string): boolean {
  const { tasks } = parseNoteBlocks(body)
  return tasks.some(t => {
    if (t.blockId === blockId) return true
    if (t.duplicateOf === null) return false
    return BLOCK_MARKER.exec(body.slice(t.from, t.to))?.[1] === blockId
  })
}

export function withBlockMarker(body: string, line: number, blockId: string): BlockMarkerEdit {
  return editMarker(body, line, blockId, false)
}

export function withoutBlockMarker(body: string, line: number, blockId: string): BlockMarkerEdit {
  return editMarker(body, line, blockId, true)
}

export function noteExcerpt(body: string, max = 120): string {
  const text = createNoteMarkdown().parse(body, {}).map(token => {
    if (token.type === 'inline') return inlineText(token.children ?? []) + ' '
    if (token.type === 'fence' || token.type === 'code_block') return token.content + ' '
    return ''
  }).join('').replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, Math.max(0, Math.floor(max))).join('')
}
