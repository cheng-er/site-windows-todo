/* AI 接口层 · JSON Schema 子集校验与从回复里取 JSON（任务单 §2.7）
 *
 * 只支持这几个关键字：type、properties、required、items、enum、additionalProperties: false。
 * 不装 ajv 之类的依赖——我们只给模型出结构简单的题，这个子集够用，
 * 也方便对照错误说明回喂给模型重试。
 * 其余关键字（description 等）允许出现，校验时忽略。
 */

export type JsonType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object'

export interface JsonSchema {
  type?: JsonType | JsonType[]
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: readonly unknown[]
  additionalProperties?: boolean
  description?: string
}

function typeOf(v: unknown): JsonType | 'undefined' | 'other' {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  switch (typeof v) {
    case 'string': return 'string'
    case 'boolean': return 'boolean'
    case 'number': return Number.isFinite(v) ? 'number' : 'other'
    case 'object': return 'object'
    case 'undefined': return 'undefined'
    default: return 'other'
  }
}

function matchesType(v: unknown, t: JsonType): boolean {
  const actual = typeOf(v)
  if (t === 'integer') return actual === 'number' && Number.isInteger(v)
  return actual === t
}

/**
 * 错误说明里展示取值。**不截断**（返工 r2 · 终验 D1）：这里不知道 key，
 * 截断会把 key 切成半截、让后面的打码匹配不上。长度统一交给出口函数 sanitize 在打码之后处理。
 */
const show = (v: unknown): string => {
  const s = JSON.stringify(v)
  return s === undefined ? String(v) : s
}

/**
 * JSON 值相等（返工 r2 · 终验 D3）：对象忽略成员顺序、逐个成员递归比较；数组按顺序比较；
 * 其余按 ===。依据 JSON Schema 的实例相等性：
 * https://json-schema.org/draft/2020-12/json-schema-core#section-4.2.2
 * 原先用 JSON.stringify 比较，把对象字段顺序当成了语义，且会把值为 undefined 的成员当作不存在。
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((x, i) => jsonEqual(x, b[i]))
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  const ob = b as Record<string, unknown>
  const oa = a as Record<string, unknown>
  return ka.every(k => Object.hasOwn(ob, k) && jsonEqual(oa[k], ob[k]))
}

/** 返回错误说明列表；空数组表示合格。路径形如 `$.items[1].due`。 */
export function validateJson(schema: JsonSchema, value: unknown, path = '$'): string[] {
  const errs: string[] = []

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(t => matchesType(value, t))) {
      errs.push(`${path} 应为 ${types.join(' 或 ')}，实际是 ${show(value)}`)
      return errs   // 类型都不对，再往下查只会堆出一串噪声
    }
  }

  if (schema.enum !== undefined) {
    const hit = schema.enum.some(e => jsonEqual(e, value))
    if (!hit) errs.push(`${path} 只能取 ${schema.enum.map(show).join(' / ')}，实际是 ${show(value)}`)
  }

  const kind = typeOf(value)

  if (kind === 'object') {
    const obj = value as Record<string, unknown>
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(obj, key)) errs.push(`${path} 缺少必填字段 "${key}"`)
    }
    const props = schema.properties ?? {}
    for (const [key, sub] of Object.entries(props)) {
      if (Object.hasOwn(obj, key)) errs.push(...validateJson(sub, obj[key], `${path}.${key}`))
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!Object.hasOwn(props, key)) errs.push(`${path} 不允许有字段 "${key}"`)
      }
    }
  }

  if (kind === 'array' && schema.items) {
    const items = schema.items
    ;(value as unknown[]).forEach((item, i) => errs.push(...validateJson(items, item, `${path}[${i}]`)))
  }

  return errs
}

/**
 * OpenAI Structured Outputs 的 strict 模式要求：每个 object 都写 additionalProperties: false，
 * 且 properties 里的字段全部列进 required。
 * 文档：https://developers.openai.com/api/docs/guides/structured-outputs
 * 不满足时 strict 只能给 false，否则服务端直接 400。
 */
export function isStrictCompatible(schema: JsonSchema): boolean {
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
  if (types.includes('object') || schema.properties) {
    if (schema.additionalProperties !== false) return false
    const props = Object.keys(schema.properties ?? {})
    const req = new Set(schema.required ?? [])
    if (!props.every(p => req.has(p))) return false
    if (!Object.values(schema.properties ?? {}).every(isStrictCompatible)) return false
  }
  if (schema.items && !isStrictCompatible(schema.items)) return false
  return true
}

export type ExtractResult = { ok: true; value: unknown } | { ok: false; error: string }

/**
 * 从模型回复里取出 JSON。依次尝试：
 *   1. 整段就是 JSON；
 *   2. ``` 代码块（带不带 json 标注都行）里的内容；
 *   3. 第一个 `{` 或 `[` 起、括号配平的那一段（跳过字符串里的括号）。
 */
export function extractJson(text: string): ExtractResult {
  const whole = tryParse(text.trim())
  if (whole) return whole

  const fence = /```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)```/.exec(text)
  if (fence) {
    const inner = tryParse(fence[1]!.trim())
    if (inner) return inner
  }

  const start = text.search(/[{[]/)
  if (start >= 0) {
    const end = balancedEnd(text, start)
    if (end > start) {
      const seg = tryParse(text.slice(start, end + 1))
      if (seg) return seg
    }
  }

  return { ok: false, error: '回复里找不到可解析的 JSON' }
}

function tryParse(s: string): ExtractResult | null {
  try { return { ok: true, value: JSON.parse(s) } } catch { return null }
}

/** 从 start 处的 `{` / `[` 找到与之配平的结束位置；找不到返回 -1 */
function balancedEnd(text: string, start: number): number {
  let depth = 0
  let inStr = false
  let esc = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}
