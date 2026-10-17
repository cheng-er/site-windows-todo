/** Compare saved raw runs; no hand-edited measurements in the delivery report. */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stats } from './perf-report.mjs'

export const coldRuns = data => data.runs.filter(r => Number.isInteger(r.round) && !r.trace && !r.narrow)
export const warmRuns = data => data.runs.filter(r => r.round === 'warm' && !r.warmup)
const median = (runs, key) => stats(runs.map(r => r.stages[key]).filter(Number.isFinite))?.median ?? null
const cell = n => n === null ? '—' : typeof n === 'number' ? n.toFixed(3) : String(n)
export function comparison(baseline, after) {
  const lines = ['# 启动线改后对比', '',
    '数据来自两份原始 JSON。冷启动为新 profile、新进程（不清操作系统磁盘缓存）；仅合并两轮默认埋点、无详细 trace、非窄窗样本。单位 ms，变化为改后减基线，负值表示缩短。屏外窗口与桌面桩沿用基线，零可见窗口、零原生桌面调用。', '',
    '改后为 production 主进程构建；基线主进程未设置 NODE_ENV。多个优化同时生效，差值不能拆成单项因果收益。正常启动不运行完整自检，缺席值写为 null，不伪记为零耗时。', '']
  const table = (title, columns, rows) => {
    lines.push(`## ${title}`, '', `|${columns.join('|')}|`, `|${columns.map(() => '---').join('|')}|`,
      ...rows.map(r => `|${r.map(cell).join('|')}|`), '')
  }
  const off = coldRuns(baseline), on = coldRuns(after)
  if (after.runtimeExits) {
    const e = after.runtimeExits
    table('已知运行时退出异常', ['总进程', 'knownRuntimeExitAnomaly', '比例 %', '上限 %', '其他失败退出', '通过'],
      [[e.total, e.knownRuntimeExitAnomaly, e.ratePercent, e.limitPercent, e.failed, e.passed]])
    lines.push(`场景 pass、退出码 0x80000003、日志含 PostQueuedCompletionStatus 三条件同时满足才接纳；数据继续使用，所有进程（含预热与诊断）进入分母，超过 2% 或其他异常失败。历史基线 198 进程没有异常退出；原始 JSON 没有该分类字段。上游：[43.x 修复](${e.evidence.upstream})、[43.5.0](${e.evidence.release})；独立隐藏窗口测试的基线代码证明：${e.evidence.baselineProof}，崩溃日志：${e.evidence.baselineCrash}，基线循环：${e.evidence.baselineLoop}。未升级 Electron；这是测量规则调整，不是产品崩溃修复。`, '')
  }
  const groups = [150, 1500].flatMap(size => [false, true].map(widget => ({ size, widget })))
  const compare = (before, now, keys) => keys.map(key => {
    const a = median(before, key), b = median(now, key)
    return [key, before.filter(r => Number.isFinite(r.stages[key])).length, now.filter(r => Number.isFinite(r.stages[key])).length,
      a, b, a === null || b === null ? null : b - a, a === null || b === null || a === 0 ? null : (b - a) / a * 100,
      b === null ? '正常启动未运行' : a === null ? '新增口径' : b < a ? '缩短' : b > a ? '增加' : '持平']
  })
  const headers = ['指标', '基线 n', '改后 n', '基线中位', '改后中位', '变化', '变化 %', '说明']
  table('冷启动主表', ['条数', '组件', ...headers], groups.flatMap(g => {
    const filter = r => r.size === g.size && r.widget === g.widget
    return compare(off.filter(filter), on.filter(filter), ['readyToShow', 'firstContent']).map(r => [g.size, g.widget ? '开' : '关', ...r])
  }))
  table('冷启动分段、自检、后台服务', ['条数', '组件', ...headers], groups.flatMap(g => {
    const filter = r => r.size === g.size && r.widget === g.widget
    return compare(off.filter(filter), on.filter(filter), [...new Set([...Object.keys(off[0].stages), ...Object.keys(on[0].stages)])])
      .map(r => [g.size, g.widget ? '开' : '关', ...r])
  }))
  lines.push('background 保留基线的「loadFile 发出到 widget 启动完成」区间，改后包含刻意等待，数值增加不代表同步初始化变慢。新增 backgroundWork 是初始化自身区间；backgroundAfterContent 是首屏到后台开始的间隔。分段相互重叠，不能相加。', '')
  table('显式诊断完整自检', ['口径', ...headers], ['packaged', 'unpackaged'].flatMap(scope => {
    const filter = r => scope === 'packaged' ? r.round === 'overhead' && r.trace : r.round === 'selfcheck-unpackaged'
    return compare(baseline.runs.filter(filter), after.runs.filter(filter), ['selfcheck', 'selfcheckProbe', 'selfcheckBackup', 'selfcheckRenderer'])
      .map(r => [scope, ...r])
  }))
  table('热启动（同 profile 第 2 次以后）', ['条数', '组件', '指标', 'n', '改后冷中位', '改后热中位', '热减冷'], groups.flatMap(g => {
    const filter = r => r.size === g.size && r.widget === g.widget
    const warm = warmRuns(after).filter(filter)
    return ['readyToShow', 'firstContent', 'openDatabase', 'scriptToContent'].map(key => {
      const a = median(on.filter(filter), key), b = median(warm, key)
      return [g.size, g.widget ? '开' : '关', key, warm.length, a, b, b - a]
    })
  }))
  lines.push('基线没有同 profile 热启动场景，无法给历史热启动改善率。改后每轮每组合先预热一次，再连续测三次；复用数据库修复标记、Node 编译缓存、Chromium session/cache，包含多种缓存共同影响。', '')
  const delays = on.map(r => r.stages.backgroundAfterContent)
  table('验收埋点', ['检查', '结果'], [
    ['正常启动完整自检进程数', on.filter(r => r.timing.marks.some(m => m.name === 'main.selfcheck-start')).length],
    ['首屏到后台开始最短间隔 ms', Math.min(...delays)],
    ['Node 编译缓存启用进程', after.runs.filter(r => r.nodeCompileCache).length],
    ['内联 source map bytes', after.code.inlineSourceMapBytes],
    ['窗口/桌面隔离', JSON.stringify(after.assertions)],
  ])
  return lines.join('\n')
}
export function writeComparison(baselineFile, afterFile) {
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')), after = JSON.parse(readFileSync(afterFile, 'utf8'))
  const file = afterFile.replace(/\.json$/, '-对比.md')
  writeFileSync(file, comparison(baseline, after))
  return file
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(writeComparison(process.argv[2], process.argv[3]))
}
