/* 检查 Markdown 的本地文件链接；外部 URL、历史绝对路径与页内锚点不访问。 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export function markdownLinks(source) {
  const text = source.replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\2[^\n]*$/gm, '')
    .replace(/`+[^`\n]*`+/g, '')
  const links = []
  for (const m of text.matchAll(/!?\[[^\]\n]*\]\((<[^>]*>|(?:[^()\n]|\([^()\n]*\))*)\)/g)) {
    const raw = m[1].trim()
    links.push(raw.startsWith('<') ? raw.slice(1, raw.indexOf('>')) : raw.replace(/\s+["'][\s\S]*$/, ''))
  }
  for (const m of text.matchAll(/^\s{0,3}\[[^\]\n]+\]:\s*(<[^>]+>|\S+)/gm)) {
    links.push(m[1].replace(/^<|>$/g, ''))
  }
  return links
}
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = resolve(dir, e.name)
    return e.isDirectory() ? walk(p) : e.name.endsWith('.md') ? [p] : []
  })
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = [...walk(resolve(root, 'docs')), ...['README.md', 'README.en.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md'].map(p => resolve(root, p))]
  let checked = 0
  let external = 0
  const broken = []
  for (const file of files) {
    for (const raw of markdownLinks(readFileSync(file, 'utf8'))) {
      if (!raw || /^(?:[a-z][a-z\d+.-]*:|#|\/\/|\\\\)/i.test(raw)) { external++; continue }
      const target = resolve(dirname(file), decodeURIComponent(raw.split('#')[0].split('?')[0]).replaceAll('\\', '/'))
      const rel = relative(root, target)
      checked++
      if (rel === '..' || rel.startsWith('..' + sep) || !existsSync(target)) broken.push(`${relative(root, file)} → ${raw}`)
    }
  }
  for (const line of broken) console.error(line)
  console.log(`Markdown: ${files.length}; 本地链接: ${checked}; 外部/绝对路径/页内链接: ${external}; 断链: ${broken.length}`)
  process.exitCode = broken.length ? 1 : 0
}
