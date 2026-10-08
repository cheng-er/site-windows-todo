/* 文案检查（1.4.3 B 批）
 *
 * 扫 app/src、main/src、core/src 的用户可见字符串，命中即报错：
 *   1. 中文弯引号 “ ” —— 全站统一用「」；
 *   2. 裸小写 key —— JSX 可见文字（<span>填写 key</span>）和含中文的字符串字面量
 *      都算；密钥相关文案一律写「密钥」，用户界面不出现英文 key；
 *   3. 「找回」—— 已改名「搜索」，任何地方都不该再出现（含注释，防止旧词回流）。
 *
 * 白名单机制：ALLOW 按「文件 + 命中内容」登记，按**单个命中**放行——
 * 白名单串必须与这一处命中位置重叠才算数，同一行上的其他命中照常报错。
 * 每条必须写一句理由。加白名单 = 显式确认这条是例外，不是偷懒的口子。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_DIRS = ['app/src', 'main/src', 'core/src']
const EXT = /\.(ts|tsx|mts|cts)$/

/** @type {{file: string, match: string, why: string}[]} */
const ALLOW = [
  /* key 是 parse() 的入参变量，出现在模板表达式里，不是界面文字 */
  { file: 'app/src/lib/date.ts', match: 'parse(key)', why: 'key 是变量名，不是文案' },
  /* 正则字符类：匹配用户输入里的弯引号，识别他处复制来的文本用，不改 */
  { file: 'core/src/capture/time-evidence.ts', match: '[“”「」', why: '匹配用户输入的引号字符，非界面文案' },
]

const RULES = [
  { name: '中文弯引号', re: /[“”]/, why: '全站统一用「」，不用 “”' },
  /* 裸 key 三种形态：JSX 文本节点里（<span>填写 key</span>：同段文本带中文、
   * 或直接裸 >key<）；引号字符串里带中文的（'填写 key'）。
   * 泛型、回调参数等代码里的 key 标识符同段没中文，不算文案。 */
  { name: '裸 key', re: />\s*key\s*<|>[^<>{}\n]*[\u4e00-\u9fff][^<>{}\n]*\bkey\b[^<>{}\n]*<|>[^<>{}\n]*\bkey\b[^<>{}\n]*[\u4e00-\u9fff][^<>{}\n]*<|['"`][^'"`\n]*[\u4e00-\u9fff][^'"`\n]*\bkey\b[^'"`\n]*['"`]/i,
    why: '密钥相关文案写「密钥」，界面不出现英文 key' },
  { name: '找回', re: /找回/, why: '已改名「搜索」' },
]

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) { if (name !== 'node_modules') yield* walk(p) }
    else if (EXT.test(name)) yield p
  }
}

/* 去掉注释再扫前两条规则（注释不是用户可见文案）；「找回」连注释一起拦。
 * 块注释内换行保留——替换成等长空白（含 \n），报错行号才不会因为
 * 多行注释被压掉而偏小。 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/[^\n]*/g, (m, p) => p + ' '.repeat(m.length - p.length))
}

/* 白名单按命中放行：ALLOW 的 match 串在源码里出现的位置，必须与本次命中区间
 * [index, index+len) 有重叠，这一条才算被放行。同一行另一个命中不放行。 */
function allowed(rel, target, index, len) {
  return ALLOW.some(a => {
    if (a.file !== rel) return false
    for (let pos = target.indexOf(a.match); pos >= 0; pos = target.indexOf(a.match, pos + 1)) {
      if (pos < index + len && pos + a.match.length > index) return true
    }
    return false
  })
}

let bad = 0
for (const dir of SCAN_DIRS) {
  const abs = join(ROOT, dir)
  try { statSync(abs) } catch { continue }
  for (const file of walk(abs)) {
    if (/\.test\.|mock|SystemShapes/.test(file)) continue
    const rel = relative(ROOT, file).replaceAll('\\', '/')
    const src = readFileSync(file, 'utf8')
    const bare = stripComments(src)
    for (const rule of RULES) {
      const target = rule.name === '找回' ? src : bare
      for (const m of target.matchAll(new RegExp(rule.re, 'g'))) {
        if (allowed(rel, target, m.index, m[0].length)) continue
        const line = target.slice(0, m.index).split('\n').length
        const lineText = target.split('\n')[line - 1]
        console.error(`✗ ${rel}:${line} 命中「${rule.name}」：${rule.why}`)
        console.error(`    ${lineText.trim().slice(0, 120)}`)
        bad++
      }
    }
  }
}

if (bad > 0) { console.error(`\n文案检查失败：${bad} 处。确属例外请在 build/check-copy.mjs 的 ALLOW 登记并写明理由。`); process.exit(1) }
console.log('✓ 文案检查通过')
