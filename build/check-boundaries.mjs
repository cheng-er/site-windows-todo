/* 架构边界检查
 *
 * 起因：`core/tsconfig.json` 里 `"types": ["node"]` 曾被当成「core 不许 import electron」的
 * 保证。**它不是。** types 只限制自动引入的 @types，显式 import 照样走正常模块解析——
 * 实测在 core/src 里写 `import { app } from 'electron'`，tsc 一声不吭。
 *
 * 所以这几条约束要么真做出来，要么就别在文档里写。这个文件是「真做出来」。
 *
 * 每条规则都对应设计文档里一条明确的约束，报错时把出处一起打出来——
 * 光说「不许」没用，得让人知道为什么。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 反斜杠。**不写进字面量**——原因见下面 checkControlChars 的注释。 */
const BS = String.fromCharCode(92)
const DOC = (n) => `设计${BS}${n}`

/** @type {{dir: string, forbid: RegExp, allow?: string[], why: string}[]} */
const RULES = [
  {
    dir: 'core/src',
    forbid: /\bfrom\s+['"]electron['"]|\brequire\(\s*['"]electron['"]\s*\)/,
    why: `core 必须能脱离 Electron 单独跑（${DOC('01-架构')} §2.3、§3.1）。`
       + '\n        要用 Electron 的能力，就说明这段逻辑属于 main/，不属于 core/。',
  },
  {
    dir: 'core/src',
    forbid: /\bfrom\s+['"]node:sqlite['"]|\brequire\(\s*['"]node:sqlite['"]\s*\)/,
    allow: ['core/src/db.ts'],
    why: `node:sqlite 只准在 core/src/db.ts 里出现（${DOC('01-架构')} §4.1）。`
       + '\n        它在 Node 24 还是 RC，将来可能要整体换回 better-sqlite3——'
       + '\n        散出去就变成全项目搜替换。',
  },
  {
    dir: 'main/src',
    forbid: /\bfrom\s+['"]node:sqlite['"]|\brequire\(\s*['"]node:sqlite['"]\s*\)/,
    why: `main 是壳，不直接碰数据库驱动，走 core/src/db.ts 的适配层（${DOC('01-架构')} §3.1）。`,
  },
]

function walk(dir) {
  const out = []
  let entries
  try { entries = readdirSync(dir) } catch { return out }
  for (const e of entries) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx|mts|cts)$/.test(e)) out.push(p)
  }
  return out
}

/** 去掉注释，免得文档里提一句 'electron' 就被判违规 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

/**
 * 源码里不许出现控制字符。
 *
 * 起因：Windows 路径「设计 + 反斜杠 + 01-架构」写进脚本时反复被吃成一个 chr(1)。
 * **踩了三次，三次原因还不一样**：
 *
 *   1. Python 字面量里反斜杠接数字 —— 那是八进制转义；
 *   2. 以为修好了，其实上一次就已经写进 chr(1)，我的替换目标压根不存在，空操作；
 *   3. 改用 re.sub 修，**替换模板里反斜杠接数字又是八进制转义**，
 *      等于用 chr(1) 替换 chr(1)。
 *
 * 三次都是「看起来对、渲染出来少个反斜杠」，肉眼极难发现，
 * 而且它会静默地进版本库。**靠记性拦不住，只能让构建拦。**
 *
 * 本文件自己因此也不写反斜杠字面量，一律用 String.fromCharCode(92)。
 */
function checkControlChars(files) {
  const CTRL = new RegExp('[' + [0, 8, 11, 12, 14, 31].map(() => '').join('') + ']')
  void CTRL   // 用逐字符判断，正则里写控制字符本身就是同一个坑
  const isCtrl = (c) => {
    const n = c.charCodeAt(0)
    return n < 32 && n !== 9 && n !== 10 && n !== 13
  }
  const out = []
  for (const f of files) {
    const lines = readFileSync(f, 'utf8').split('\n')
    for (let i = 0; i < lines.length; i++) {
      const hit = [...lines[i]].find(isCtrl)
      if (!hit) continue
      out.push({
        rel: relative(ROOT, f).split(sep).join('/'),
        line: i + 1,
        why: `出现控制字符 0x${hit.charCodeAt(0).toString(16)}。`
           + '\n        多半是写 Windows 路径时反斜杠被当成转义吃掉了'
           + '\n        （「设计 + 反斜杠 + 01-…」变成 chr(1)）。用真实反斜杠重写这一行。',
      })
    }
  }
  return out
}

const violations = []

for (const rule of RULES) {
  const allow = new Set((rule.allow ?? []).map(a => resolve(ROOT, a)))
  for (const file of walk(resolve(ROOT, rule.dir))) {
    if (allow.has(file)) continue
    const code = stripComments(readFileSync(file, 'utf8'))
    if (!rule.forbid.test(code)) continue
    const rel = relative(ROOT, file).split(sep).join('/')
    const line = code.split('\n').findIndex(l => rule.forbid.test(l)) + 1
    violations.push({ rel, line, why: rule.why })
  }
}

/* 控制字符检查覆盖全部源码目录，不只是有边界规则的那几个 */
violations.push(...checkControlChars([
  ...walk(resolve(ROOT, 'core/src')),
  ...walk(resolve(ROOT, 'core/test')),
  ...walk(resolve(ROOT, 'main/src')),
  ...walk(resolve(ROOT, 'app/src')),
]))

if (violations.length) {
  console.error('\n✗ 架构边界被破坏：\n')
  for (const v of violations) {
    console.error(`  ${v.rel}:${v.line}`)
    console.error(`        ${v.why}\n`)
  }
  process.exit(1)
}

console.log('✓ 架构边界检查通过')
