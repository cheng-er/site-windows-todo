/* 运行时参数校验
 *
 * 为什么必须有（`docs/architecture/01-架构-进程分工与传输壳.md` §3.2）：
 *   **TypeScript 类型在运行时就没了。** preload 只暴露两个窄函数不是安全保证——
 *   renderer（以及阶段 4 的远程浏览器）能往 `request()` 里塞任何东西。
 *   main 必须自己在运行时把关。
 *
 * 为什么手写而不是上 zod：
 *   契约面很小（参数都是 `{id}` `{id,status}` 这种），手写约 100 行；
 *   而且**错误码要稳定**——zod 给的是它自己的 message 结构，
 *   还得再包一层映射。手写直接产出稳定码。
 *   代价是「可能漏判」，所以两条对冲：
 *     ① 一律**白名单**——未声明的键直接拒，不是忽略；
 *     ② 失败模式单独写测试（`core/test/validate.test.ts`）。
 */

/** 校验失败。只带字段路径和原因，**不带收到的值**——那可能是用户数据。 */
export class ValidationError extends Error {
  readonly path: string
  constructor(path: string, reason: string) {
    super(path ? `${path}: ${reason}` : reason)
    this.path = path
    this.name = 'ValidationError'
  }
}

export type Validator<T> = (raw: unknown, path?: string) => T

const fail = (path: string, reason: string): never => {
  throw new ValidationError(path, reason)
}

export function str(opts: { min?: number; max?: number; pattern?: RegExp } = {}): Validator<string> {
  return (raw, path = '') => {
    if (typeof raw !== 'string') return fail(path, '要求字符串')
    if (opts.min !== undefined && raw.length < opts.min) return fail(path, `长度不足 ${opts.min}`)
    if (opts.max !== undefined && raw.length > opts.max) return fail(path, `长度超过 ${opts.max}`)
    if (opts.pattern && !opts.pattern.test(raw)) return fail(path, '格式不符')
    return raw
  }
}

export function int(opts: { min?: number; max?: number } = {}): Validator<number> {
  return (raw, path = '') => {
    if (typeof raw !== 'number' || !Number.isInteger(raw)) return fail(path, '要求整数')
    if (opts.min !== undefined && raw < opts.min) return fail(path, `小于下限 ${opts.min}`)
    if (opts.max !== undefined && raw > opts.max) return fail(path, `大于上限 ${opts.max}`)
    return raw
  }
}

export function bool(): Validator<boolean> {
  return (raw, path = '') =>
    typeof raw === 'boolean' ? raw : fail(path, '要求布尔值')
}

/** 枚举。**只认列出的值**，这是三类三状态那种「契约永久定版」的落地方式。 */
export function oneOf<const T extends readonly string[]>(values: T): Validator<T[number]> {
  return (raw, path = '') =>
    typeof raw === 'string' && (values as readonly string[]).includes(raw)
      ? (raw as T[number])
      : fail(path, `只能是 ${values.join(' / ')}`)
}

/** 可选。`undefined` 与缺键都放行；null 仍交给 inner 判断。 */
export function optional<T>(inner: Validator<T>): Validator<T | undefined> {
  return (raw, path = '') => (raw === undefined ? undefined : inner(raw, path))
}

/** 窄 nullable：只有明确允许的字段才能把 null 穿过 RPC 校验。 */
export function nullable<T>(inner: Validator<T>): Validator<T | null> {
  return (raw, path = '') => (raw === null ? null : inner(raw, path))
}

export function arrayOf<T>(inner: Validator<T>, opts: { max?: number } = {}): Validator<T[]> {
  return (raw, path = '') => {
    if (!Array.isArray(raw)) return fail(path, '要求数组')
    if (opts.max !== undefined && raw.length > opts.max) return fail(path, `元素超过 ${opts.max} 个`)
    return raw.map((v, i) => inner(v, `${path}[${i}]`))
  }
}

type Shape = Record<string, Validator<unknown>>
type Infer<S extends Shape> = { [K in keyof S]: S[K] extends Validator<infer T> ? T : never }

/**
 * 对象。**白名单**：未在 shape 里声明的键一律拒绝，不是静默忽略。
 *
 * 「忽略未知键」看着宽容，实际是个坑——前端把 `statusUpdatedAtMs` 塞进来，
 * 被静默丢掉，然后没人知道为什么那个值没生效。拒绝会当场报出来。
 */
export function object<S extends Shape>(shape: S): Validator<Infer<S>> {
  const keys = new Set(Object.keys(shape))
  return (raw, path = '') => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return fail(path, '要求对象')
    }
    for (const k of Object.keys(raw)) {
      if (!keys.has(k)) return fail(path ? `${path}.${k}` : k, '未知字段')
    }
    const out: Record<string, unknown> = {}
    for (const [k, check] of Object.entries(shape)) {
      const v = check((raw as Record<string, unknown>)[k], path ? `${path}.${k}` : k)
      if (v !== undefined) out[k] = v
    }
    return out as Infer<S>
  }
}

/** 判别联合，按 `kind` 分派。重复规则用得上。 */
export function union<T>(key: string, variants: Record<string, Validator<T>>): Validator<T> {
  return (raw, path = '') => {
    if (raw === null || typeof raw !== 'object') return fail(path, '要求对象')
    const tag = (raw as Record<string, unknown>)[key]
    if (typeof tag !== 'string' || !(tag in variants)) {
      return fail(path ? `${path}.${key}` : key, `只能是 ${Object.keys(variants).join(' / ')}`)
    }
    return variants[tag]!(raw, path)
  }
}
