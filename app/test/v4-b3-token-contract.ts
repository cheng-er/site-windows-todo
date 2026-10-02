import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 第一段按任务单引用新令牌，tokens.css 在批次 1 禁区。
 * 只补本批实际新增的四个名称，且必须在唯一设计稿中有定义；未知名称仍报错。
 * 第二段合并批次 1 后删除此适配，恢复只检查产品样式表。
 */
export function tokensWithB3Contract(css: string): Set<string> {
  const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]))
  const design = readFileSync(join(process.cwd(), 'docs/assets/mockups/v4-opt/v4-全套.html'), 'utf8')
  for (const token of ['--raise', '--r-md', '--r-xs', '--mono']) {
    if (!new RegExp(`${token}:\\s*[^;]+;`).test(design)) throw new Error(`设计稿未定义 ${token}`)
    defined.add(token)
  }
  return defined
}
