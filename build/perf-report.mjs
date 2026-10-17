/** All report tables and numeric prose are generated from the saved benchmark JSON. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { summarizeAnimationWindows } from './perf-animation.mjs'

// perf-renderer.mjs returns stableAt = last + 1000 / 30. This interval can
// overlap a still-finishing animation, so remove only its non-animation part.
export function sceneTiming(scene) {
  const allowanceStart = Math.max(0, scene.durationMs - 1000 / 30)
  const overlap = summarizeAnimationWindows(allowanceStart, scene.durationMs,
    scene.animations.map(a => ({ start: a.startMs, end: a.endMs }))).animationMs
  const allowanceMs = Math.max(0, scene.durationMs - allowanceStart - overlap)
  return { allowanceMs, workMs: Math.max(0, scene.durationMs - scene.animationMs - allowanceMs) }
}

export function stats(values) {
  if (!values.length) return null
  if (values.some(v => !Number.isFinite(v))) throw new Error('Non-finite report sample')
  const sorted = values.toSorted((a, b) => a - b)
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return { n: values.length, median: (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2,
    max: Math.max(...values), mean, variance: values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length }
}
const summary = values => { const s = stats(values.filter(v => v !== null && v !== undefined)); return s ? [s.n, s.median, s.max, s.variance] : [0, null, null, null] }
const numericRound = r => Number.isInteger(r.round)
const roundLabel = runs => [...new Set(runs.map(r => r.round))].join('、')
const combine = runs => new Set(runs.map(r => r.round)).size > 1 ? '是' : '否'
const scope = (runs, trace) => [trace, combine(runs), roundLabel(runs)]
const med = values => stats(values.filter(v => v !== null && v !== undefined))?.median ?? null
const deltaPct = (a, b) => a === 0 || a === null || b === null ? null : (b - a) / a * 100
const countMethods = requests => requests.reduce((out, r) => { out[r.method] = (out[r.method] || 0) + 1; return out }, {})
const methodText = counts => Object.entries(counts).toSorted(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('；') || '无'
const identity = g => [g.size, g.widget ? '开' : '关']
const mark = (r, name) => r.timing.marks.find(m => m.name === name)?.atMs

export function buildReport(data, repo) {
  const sections = []
  const table = (title, columns, rows, prose = '') => sections.push({ title, prose, columns, rows })
  const source = (file, text) => {
    const line = readFileSync(join(repo, file), 'utf8').split(/\r?\n/).findIndex(s => s.includes(text)) + 1
    if (!line) throw new Error(`Missing source evidence: ${file}: ${text}`)
    return `${file}:${line}`
  }
  const optimized = data.runs.some(r => r.stages.startupSummary !== undefined)
  if (data.runtimeExits) {
    const e = data.runtimeExits
    table('已知运行时退出异常', ['总进程', 'knownRuntimeExitAnomaly', '比例 %', '上限 %', '其他失败退出', '通过'],
      [[e.total, e.knownRuntimeExitAnomaly, e.ratePercent, e.limitPercent, e.failed, e.passed]],
      `仅场景 pass、退出码 2147483651（0x80000003）、日志含 PostQueuedCompletionStatus 同时满足时接纳，数据照常使用；全部进程（含预热和显式诊断）进入分母，比例超过 2% 或任何其他异常仍失败。依据：[Electron 43.x 修复](${e.evidence.upstream})、[43.5.0 发布说明](${e.evidence.release})；基线等价证明：${e.evidence.baselineProof}；原始崩溃：${e.evidence.baselineCrash}；基线 300 次循环：${e.evidence.baselineLoop}。本线未改依赖，不宣称退出防护修复了该运行时缺陷。`)
  }
  const formal = data.runs.filter(numericRound)
  const stableMethod = `稳定估计 = 最后活动 + 1000/30 ms（33.333 ms，${source('build/perf-renderer.mjs', 'stableAt: last + 1000 / 30')}）。`
    + `settle 每两次 requestAnimationFrame 检查一次忙状态；静默达到 120 ms 后再等两帧才返回（${source('build/perf-renderer.mjs', 'performance.now() - last >= 120')}）。`
    + '120 ms 静默和返回前两帧属于 observedMs 观察等待，不额外加进 durationMs；durationMs 中已含上述稳定估计余量。'
    + '判定余量取末尾 33.333 ms 区间扣除与动画并集的重叠；工作残差 = durationMs − 动画并集 − 非动画判定余量，逐样本计算后统计。'
    + '动画忙状态按双帧采样，原始 JSON 未保存全部最后活动，不能恢复精确的最后工作结束时刻；该分解只扣除明确加入的估计区间，残差仍可能包含调度等待，不能视作 CPU 时间或独立因果成本。各列中位数不能直接相加。'
  const cold = formal.filter(r => !r.narrow && !r.trace)
  const groups = data.fixtures.map(f => ({ size: f.count, widget: f.widget,
    runs: formal.filter(r => r.size === f.count && r.widget === f.widget) }))
  const rounds = [...new Set(formal.map(r => r.round))]
  const stageNames = Object.keys(cold[0].stages)
  const durationCols = ['n', '中位', '最大', '总体方差']
  const scopeCols = ['PERF_TRACE', '合并轮次', '轮次']
  const sampleGroups = groups.flatMap(g => [...new Set(g.runs.flatMap(r => r.scenarios.map(s => s.name)))].map(name => {
    const runs = g.runs.filter(r => r.scenarios.some(s => s.name === name))
    return { ...g, name, runs, samples: runs.flatMap(r => r.scenarios.filter(s => s.name === name)) }
  }))
  table('冷启动主表', ['条数', '组件', '指标', ...durationCols, ...scopeCols,
    ...rounds.map(r => `轮次 ${r} 中位`), '末轮减首轮', '偏差 %'], groups.flatMap(g => {
    const runs = g.runs.filter(r => !r.trace && !r.narrow)
    return ['readyToShow', 'firstContent'].map(stage => {
      const each = rounds.map(round => med(runs.filter(r => r.round === round).map(r => r.stages[stage])))
      return [...identity(g), stage, ...summary(runs.map(r => r.stages[stage])), ...scope(runs, '关'),
        ...each, each.at(-1) - each[0], deltaPct(each[0], each.at(-1))]
    })
  }), '主表仅取默认埋点开启、详细 trace 关闭的独立新进程样本。轮间差值为末轮中位减首轮中位；方差以全部原始样本计算。新进程不等于清空操作系统磁盘缓存。轮间偏差会随机器负载变化，本次偏差不是未来波动上限。')
  table('冷启动分段', ['条数', '组件', '阶段', ...durationCols, ...scopeCols], groups.filter(g => g.size === 1500).flatMap(g => {
    const runs = g.runs.filter(r => !r.trace && !r.narrow)
    return stageNames.map(stage => [...identity(g), stage, ...summary(runs.map(r => r.stages[stage])), ...scope(runs, '关')])
  }), '区间存在包含和重叠，不能相加。openDatabaseWithoutRepair 是逐样本扣除修复区间后的算术残差，并非已修复库的独立实测。background 使用真实后台接线，但托盘和全局快捷键调用为桩，其阶段耗时比真实桌面偏快。')
  if (optimized) {
    const warm = data.runs.filter(r => r.round === 'warm' && !r.warmup)
    table('热启动（同 profile 第 2 次以后）', ['条数', '组件', '指标', ...durationCols], groups.flatMap(g =>
      ['readyToShow', 'firstContent', 'openDatabase', 'scriptToContent'].map(stage => [
        ...identity(g), stage, ...summary(warm.filter(r => r.size === g.size && r.widget === g.widget).map(r => r.stages[stage])),
      ])), '每轮每组合连续启动同一 profile，首轮预热不入统计。包含修复标记、Node/Chromium 缓存及系统磁盘缓存的共同影响，不能归因于单一缓存。')
  }
  table('开库与一次性修复成本', ['条数', '组件', '阶段', ...durationCols, ...scopeCols], groups.flatMap(g => {
    const runs = g.runs.filter(r => !r.trace && !r.narrow)
    return ['openDatabase', 'stampRepair', 'openDatabaseWithoutRepair'].map(stage => [
      ...identity(g), stage, ...summary(runs.map(r => r.stages[stage])), ...scope(runs, '关')])
  }), '每种条数和组件组合独立列出。扣修复残差逐样本计算；未改夹具去模拟已修复库，也未把该残差当成另一次启动实测。与历史探索数据的差异不能仅归因于修复次数，因为本轮每次都复制未修复夹具。')
  table('详细 trace 开关对照', ['条数', '组件', '指标', 'n 关', 'n 开', '关中位', '开中位', '开减关', '差值 %', ...scopeCols], groups.flatMap(g => {
    const off = g.runs.filter(r => !r.trace && !r.narrow), on = g.runs.filter(r => r.trace && !r.narrow)
    return ['readyToShow', 'firstContent'].map(stage => {
      const a = med(off.map(r => r.stages[stage])), b = med(on.map(r => r.stages[stage]))
      return [...identity(g), stage, off.length, on.length, a, b, b - a, deltaPct(a, b), ...scope([...off, ...on], '开 / 关')]
    })
  }), '每次迭代先关后开，逐次交错。差值为两个样本池中位数之差，包含系统噪声；没有测量完全关闭默认埋点的版本，不能据此宣称默认埋点的总开销。')
  table('交互场景', ['条数', '组件', '场景', ...durationCols, ...scopeCols, '主窗 IPC 中位', '主窗 items.list 中位',
    '长任务次数中位', '长任务次数最大', '长任务总时长中位', '长任务总时长最大', 'RowMeta 次数中位', 'RowMeta ms 中位', '布局 rect 次数中位', '布局 ms 中位',
    ...rounds.map(r => `轮次 ${r} 中位`), '末轮减首轮', '偏差 %'], sampleGroups.map(g => {
    const each = rounds.map(round => med(g.runs.filter(r => r.round === round).flatMap(r => r.scenarios.filter(s => s.name === g.name).map(s => s.durationMs))))
    return [
    ...identity(g), g.name, ...summary(g.samples.map(s => s.durationMs)), ...scope(g.runs, '开'),
    med(g.samples.map(s => s.ipcCount)), med(g.samples.map(s => s.ipcItemsList)),
    med(g.samples.map(s => s.longtasks.count)), stats(g.samples.map(s => s.longtasks.count)).max,
    med(g.samples.map(s => s.longtasks.totalMs)), stats(g.samples.map(s => s.longtasks.totalMs)).max,
    med(g.samples.map(s => s.counts['rowMeta.measure'] || 0)), med(g.samples.map(s => s.durations['rowMeta.measure'] || 0)),
    med(g.samples.map(s => s.counts['listPane.rect'] || 0)), med(g.samples.map(s => s.durations['listPane.layout'] || 0)),
    ...each, each.at(-1) - each[0], deltaPct(each[0], each.at(-1)),
  ] }), '各条数、组件组合分开，从原始场景样本合并计算。长任务来自主窗 PerformanceObserver；它不能覆盖主进程的同步阻塞。轮间偏差为（末轮中位 − 首轮中位）/ 首轮中位，随机器负载和帧调度变化，不是未来波动上限。' + stableMethod)
  table('首次变化、稳定、动画与工作残差', ['条数', '组件', '场景', 'n', ...scopeCols, '首次变化中位', '无 DOM 变化样本',
    '稳定中位', '动画并集中位', '动画最晚结束中位', '扣动画残差中位（含余量）', '判定余量中位（非动画部分）', '工作残差中位', '主窗 IPC 中位', '主窗 items.list 中位', '动画名称'], sampleGroups.map(g => [
    ...identity(g), g.name, g.samples.length, ...scope(g.runs, '开'),
    med(g.samples.map(s => s.firstChangeMs).filter(Number.isFinite)), g.samples.filter(s => s.firstChangeMs === null).length,
    med(g.samples.map(s => s.durationMs)), med(g.samples.map(s => s.animationMs)), med(g.samples.map(s => s.animationEndMs)), med(g.samples.map(s => s.workMs)),
    med(g.samples.map(s => sceneTiming(s).allowanceMs)), med(g.samples.map(s => sceneTiming(s).workMs)),
    med(g.samples.map(s => s.ipcCount)), med(g.samples.map(s => s.ipcItemsList)), [...new Set(g.samples.flatMap(s => s.animations.map(a => a.name)))].join('、') || '无',
  ]), '首次变化为 DOM 首次变化后下一帧；缺失表示场景中没有观察到 DOM 变化。动画取有限 CSS/WAAPI 区间并集；原始 JSON 的 workMs 仅扣动画，表中保留为「扣动画残差（含余量）」，不用于附录排序。' + stableMethod)
  table('详情几何与 IPC 校准', ['条数', '组件', '场景', 'n', ...scopeCols, '外层打开前', '外层打开后', '行宽打开前', '行宽打开后',
    'RowMeta 次数中位', 'RowMeta ms 中位', '已校准进程', '未校准进程', '校准结果'], sampleGroups.filter(g => g.name.startsWith('detail.')).map(g => {
    const calibrated = g.runs.filter(r => r.clockAlignment?.status === 'calibrated').length
    const unavailable = g.runs.filter(r => r.clockAlignment?.status === 'unavailable').length
    return [...identity(g), g.name, g.samples.length, ...scope(g.runs, '开'),
      med(g.samples.map(s => s.layout.outerWidthBefore)), med(g.samples.map(s => s.layout.outerWidthAfter)),
      med(g.samples.map(s => s.layout.widthBefore)), med(g.samples.map(s => s.layout.widthAfter)),
      med(g.samples.map(s => s.counts['rowMeta.measure'] || 0)), med(g.samples.map(s => s.durations['rowMeta.measure'] || 0)),
      calibrated, unavailable, unavailable ? '含 unavailable' : 'calibrated']
  }), '默认窗口以 .maincol 作为承载正文列的外层。4a（all）测外层收窄；4b（myday）是「我的一天」页，模拟数据未开启 AI 侧栏，几何与 4a 相同；4c（narrow）测获准窄窗口的真实行宽变化与恢复。所有组合及开关详情均保留，校准状态取原始进程结果。')
  table('按来源列出的 IPC', ['条数', '组件', '场景', 'n 主窗', ...scopeCols, '主窗发出端每方法中位',
    'n 组件诊断', '组件诊断每方法中位', '组件诊断总数中位', '未校准进程'], sampleGroups.map(g => {
    const methods = [...new Set(g.samples.flatMap(s => s.requests.map(r => r.method)))]
    const mainCounts = Object.fromEntries(methods.map(method => [method, med(g.samples.map(s => countMethods(s.requests)[method] || 0))]))
    const diagnostics = g.samples.filter(s => s.widgetDiagnostic)
    const widgetMethods = [...new Set(diagnostics.flatMap(s => Object.keys(s.widgetDiagnostic.counts)))]
    const widgetCounts = Object.fromEntries(widgetMethods.map(method => [method, med(diagnostics.map(s => s.widgetDiagnostic.counts[method] || 0))]))
    return [...identity(g), g.name, g.samples.length, ...scope(g.runs, '开'), methodText(mainCounts), diagnostics.length,
      diagnostics.length ? methodText(widgetCounts) : '不可用', med(diagnostics.map(s => s.widgetDiagnostic.count)),
      g.runs.filter(r => r.clockAlignment?.status === 'unavailable').length]
  }), '主窗 IPC 和 items.list 以渲染层发出端计数为准。桌面组件没有发出端埋点；这里只列校准成功时主进程 widget:call 通道的区间诊断，不能混进主窗计数，也不宣称组件已按发出端计数。未校准进程的组件场景归属不可用，不补零。组件诊断不能覆盖区间外请求。tray-focus 在每次重复中派发 DOM blur、focus 和 visibilitychange；进程内只在重复前调用被拦截的 hide/show/focus，没有真实托盘点击、系统取焦或上屏。')
  const eligible = formal.filter(r => r.scenarios.length)
  const calibration = {
    eligible: eligible.length,
    calibrated: eligible.filter(r => r.clockAlignment?.status === 'calibrated').length,
    unavailable: eligible.filter(r => r.clockAlignment?.status === 'unavailable').length,
    notApplicable: data.runs.filter(r => !r.scenarios.length).length,
  }
  const guardedDesktop = data.runs.every(r => r.desktop.realSemantics === 'blocked-native-api-attempts')
  table('校准资格与桌面隔离', ['项目', '数值', 'n', ...scopeCols], [
    ['可校准交互进程', calibration.eligible, eligible.length, ...scope(eligible, '开')],
    ['calibrated', calibration.calibrated, eligible.length, ...scope(eligible, '开')],
    ['unavailable', calibration.unavailable, eligible.length, ...scope(eligible, '开')],
    ['无场景、无需校准进程', calibration.notApplicable, data.runs.length, '开 / 关', '是', '含开销与自检对照'],
    ...['notification', 'tray', 'shortcut'].map(name => [`${name} ${guardedDesktop ? '原生 API 尝试（已拦截）' : '旧 real 字段（非实测调用计数）'}`, data.runs.reduce((sum, r) => sum + r.desktop.real[name], 0), data.runs.length, '开 / 关', '是', '含开销与自检对照']),
    ...[...new Set(data.runs.flatMap(r => Object.keys(r.desktop.stub)))].toSorted().map(name => [`${name} 桩调用`, data.runs.reduce((sum, r) => sum + (r.desktop.stub[name] || 0), 0), data.runs.length, '开 / 关', '是', '含开销与自检对照']),
  ], '只有具有交互场景的进程参与时钟配对。所有压测进程的系统通知、托盘和全局快捷键入口在主模块加载前替换；提醒调度仍真实运行，桩保留调用次数。'
    + (guardedDesktop ? 'real 记录绕过桩进入原生 API 边界的尝试，先累加再抛错，禁止触达操作系统；不是已完成的系统调用次数。'
      : '这份历史 JSON 的 real 是旧版未递增字段，零值不能证明没有真实调用；该批保证来自 electron / electron/main 导入仍指向桩的启动与结束检查，以及 native spy 单测。重新生成报告不会追溯补出运行时计数。')
    + `当前 ${source('build/perf-desktop.cjs', 'stats.real[kind]++')} 在桩外原生入口先计数再阻断，结束 assertQuiet 可失败；单测故意走通知、托盘、快捷键原生路径，分别得到一次尝试且 native spy 未执行。导入命名空间检查继续约束所有产品 CJS 入口；这不是额外的操作系统审计。正常启动及安装包不加载这些桩。`)
  const packaged = data.runs.filter(r => r.round === 'overhead' && r.trace)
  const unpackaged = data.runs.filter(r => r.round === 'selfcheck-unpackaged')
  table('安装包口径自检对照', ['条数', '组件', '范围', '阶段', ...durationCols, ...scopeCols],
    [['安装包等价分支', packaged], ['未打包分支', unpackaged]].flatMap(([name, runs]) =>
      ['selfcheck', 'selfcheckProbe', 'selfcheckBackup', 'selfcheckRenderer'].map(stage => [runs[0].size, runs[0].widget ? '开' : '关', name, stage,
        ...summary(runs.map(r => r.stages[stage])), '开', '否', name])),
    '安装包口径由隔离压测开关选择现有打包分支，真实执行探测库、备份和页面检查；它是分支实测，未运行安装包。未打包分支额外包含写探针与固定等待，不能当作安装包成本。')
  const stepNames = [...new Set(packaged.flatMap(r => r.selfcheckSteps.map(s => s.name)))]
  table('探测库逐步耗时', ['步骤', ...durationCols, ...scopeCols], stepNames.map(name => [name,
    ...summary(packaged.flatMap(r => r.selfcheckSteps.filter(s => s.name === name).map(s => s.durationMs))), '开', '否', '安装包口径对照池']))
  table('自检与首屏的时间重叠', ['条数', '组件', 'n', ...scopeCols, '自检开始中位', '同步探测结束中位', '脚本开始中位',
    'items.list 发出中位', '首屏中位', '脚本落在探测区间样本', '首屏早于自检结束样本'], groups.map(g => {
    const runs = g.runs.filter(r => !r.trace && !r.narrow)
    return [...identity(g), runs.length, ...scope(runs, '关'),
      ...['main.selfcheck-start', 'main.selfcheck-probe-end', 'renderer.script-start', 'renderer.query.items.list.send', 'renderer.first-content-painted'].map(markName => med(runs.map(r => mark(r, markName)))),
      runs.filter(r => mark(r, 'renderer.script-start') >= mark(r, 'main.selfcheck-start') && mark(r, 'renderer.script-start') <= mark(r, 'main.selfcheck-probe-end')).length,
      runs.filter(r => mark(r, 'renderer.first-content-painted') < mark(r, 'main.selfcheck-end')).length]
  }), '完整自检的同步探测占用主进程；普通启动已移除时该列为空；表中列出重叠样本数。它可能延迟请求处理，不单独归因于某一项改动，不能把完整自检直接当作首屏可节省量。渲染发出时刻也不等于主进程收到时刻。')
  table('夹具与首批查询', ['条数', '组件', 'n', ...scopeCols, '夹具修复标记', '已完成条数', '首批返回条数中位', '首批响应 bytes 中位', 'timeline 条数', 'edit_log 条数'], groups.map(g => {
    const fixture = data.fixtures.find(f => f.count === g.size && f.widget === g.widget)
    const runs = g.runs.filter(r => r.trace && !r.narrow)
    const returns = runs.map(r => r.timing.marks.find(m => m.name === 'renderer.query.items.list.return').details)
    return [...identity(g), runs.length, ...scope(runs, '开'), fixture.stampRepairMarked ? '有' : '无',
      fixture.statuses.filter(s => s.status === 'DONE').reduce((sum, s) => sum + s.count, 0),
      med(returns.map(d => d.count)), med(returns.map(d => d.bytes)), fixture.timeline, fixture.editLog]
  }), '夹具没有写入已修复标记；每次启动复制同一份未修复夹具，所以每次都跑完整检查。真实用户库完成修复后写入幂等标记，后续直接返回；失败或缺少必要表时不会视为完成。默认埋点只记条数；详细 trace 才编码响应字节。')
  const compileRows = ['current', 'minified'].map(name => [name, data.compile[name].bytes,
    ...summaryFromStats(data.compile[name].duration), '不适用', '否', '独立 Node vm.Script 编译样本'])
  table('主进程编译与资源', ['变体', 'bytes', ...durationCols, ...scopeCols], compileRows,
    '压缩对照仅生成临时编译输入，不改产品构建。此处只测 vm.Script 编译，不含执行；构建环境与源码判断相互印证，不能代表安装包启动节省。')
  table('资源与缓存快照', ['项目', '值', 'n', ...scopeCols], [
    ['内联 source map bytes', data.code.inlineSourceMapBytes, 1, '不适用', '否', '构建产物快照'],
    ['NODE_ENV', data.environment.buildNodeEnv, 1, '不适用', '否', '构建环境快照'],
    ['Node 编译缓存开启进程', data.runs.filter(r => r.nodeCompileCache).length, data.runs.length, '开 / 关', '是', '所有进程'],
    ['显式 v8CacheOptions 窗口', data.runs.flatMap(r => r.windows).filter(w => w.v8CacheOptions !== undefined).length, data.runs.flatMap(r => r.windows).length, '开 / 关', '是', '所有窗口'],
    ...data.rendererAssets.map(asset => [asset.name, asset.bytes, 1, '不适用', '否', '构建产物快照']),
  ], '没有显式配置 v8CacheOptions 不能推断 Chromium 完全没有默认缓存。热启动复用实际 profile；没有缓存关闭对照，缓存独立因果收益测不到。')
  const ranked = stageNames.map(stage => ({ name: `startup.${stage}`, values: cold.map(r => r.stages[stage]), runs: cold, trace: '关' }))
  for (const name of [...new Set(sampleGroups.map(g => g.name))].filter(sceneName => !/^detail\..*\.open$/.test(sceneName))) {
    const runs = formal.filter(r => r.scenarios.some(s => s.name === name))
    ranked.push({ name, values: runs.flatMap(r => r.scenarios.filter(s => s.name === name).map(s => s.durationMs)), runs, trace: '开' })
  }
  const detailRuns = formal.filter(r => r.scenarios.some(s => /^detail\..*\.open$/.test(s.name)))
  ranked.push({ name: '详情打开（合并相同进入动画）', values: detailRuns.flatMap(r => r.scenarios.filter(s => /^detail\..*\.open$/.test(s.name)).map(s => s.durationMs)), runs: detailRuns, trace: '开' })
  ranked.sort((a, b) => med(b.values) - med(a.values))
  table('耗时前列', ['项目', ...durationCols, ...scopeCols, '组合口径'], ranked.slice(0, 5).map(r => [r.name,
    ...summary(r.values), ...scope(r.runs, r.trace), '所有条数和组件组合；原始样本等权']),
  '冷启动总量、各阶段和交互共同排序。相同详情进入动画合并后只占一个候选项。阶段有包含关系，这是一张耗时排名，不是独立成本相加表；默认与详细 trace 的口径在列中区分。')
  const refs = {
    database: source('main/src/main.ts', 'opening = openDatabase()'),
    repair: source('core/src/service/stamp-repair.ts', "outcome: 'already_applied'"),
    repairWrite: source('core/src/service/stamp-repair.ts', "INSERT INTO meta(k,v)"),
    seed: source('build/perf-bench.mjs', 'cpSync(fixture.dir'),
    html: source('app/index.html', '<div id="root"'),
    widget: source('main/src/widget-service.ts', 'if (this.#prefs.open) this.#restore()'),
    background: source('main/src/main.ts', 'tray.create()'),
    selfcheck: source('main/src/main.ts', 'const report: SelfCheckReport = runSelfCheck'),
    imports: source('app/src/App.tsx', "import { SettingsDialog"),
    statsImport: source('app/src/App.tsx', "import { StatsView"),
    searchImport: source('app/src/App.tsx', "import { FindView"),
    photosImport: source('app/src/App.tsx', "import { PhotoViewer"),
    build: source('build/esbuild.mjs', 'const DEV ='),
    focus: source('app/src/lib/queries.ts', "const onFocus"),
    rowmeta: source('app/src/components/RowMeta.tsx', "perfMeasure('rowMeta.measure')"),
    listpane: source('app/src/components/ListPane.tsx', "perfMeasure('listPane.layout')"),
    write: source('app/src/lib/queries.ts', 'onSettled:'),
    doneToken: source('core/src/service/items.ts', 'item.doneToken = this.#doneTokenFromRow'),
  }
  const pool = name => sampleGroups.filter(g => g.name === name).flatMap(g => g.samples)
  const allIpc = (names, method) => names.flatMap(name => pool(name).map(s => s.ipcCounts[method] || 0))
  const focusReads = allIpc(['tray-focus'], 'items.list')
  const focusVerdict = !focusReads.length ? '测不到' : focusReads.every(n => n === 0) ? '证伪'
    : focusReads.every(n => n > 0) ? '证实' : '部分证实'
  const appendix = [
    { id: 1, verdict: optimized ? '已移出建窗前' : '证实', label: '开库与服务构建串行阻塞建窗', values: cold.map(r => r.stages.openDatabase), runs: cold, trace: '关',
      evidence: `${refs.database}；${refs.seed}；${refs.repair}；${refs.repairWrite}。夹具缺少修复标记且每次重新复制，修复完整执行；真实库成功一次后跳过。参考分段表逐样本扣修复后的残差，不能将全额开库时间当作用户每次成本。` },
    { id: 2, verdict: optimized ? '已补静态骨架' : '证实', label: '首屏无静态骨架', values: cold.map(r => r.stages.loadToScript), runs: cold, trace: '关',
      evidence: `${refs.html}：root 结构以当前源码为准。排序代理使用 loadToScript，它不是空白屏的直接可视测量；没有截图或显示器呈现证据。` },
    { id: 3, verdict: '证实', label: '后台服务与组件恢复', values: cold.map(r => r.stages.background), runs: cold, trace: '关',
      evidence: `${refs.background}；${refs.widget}。后台阶段和组件开关差值见关联表，托盘及快捷键为桩，耗时偏快；未把差值当作独立因果收益。` },
    { id: 4, verdict: optimized ? '正常启动未运行' : '证实', label: '启动执行完整自检', values: cold.map(r => r.stages.selfcheck), runs: cold, trace: '关',
      evidence: `${refs.selfcheck}。安装包等价分支实测及逐步表可查；同步探测与渲染脚本重叠，完整自检包含异步页面往返，不能全额计为首屏阻塞。` },
    { id: 5, verdict: '测不到', label: '代码缓存缺失导致的启动损失', values: [], runs: data.runs, trace: '开 / 关',
      evidence: `${refs.build}。资源缓存快照记录未显式配置和 Node 缓存状态；Chromium 默认行为不能据 undefined 否定，有同 profile 热启动数据，但没有缓存开关对照，不能把热启动改善全部归因于缓存。` },
    { id: 6, verdict: '证实', label: '非首页页面同包加载', values: [], runs: [], trace: '不适用',
      evidence: `${refs.imports}；${refs.statsImport}；${refs.searchImport}；${refs.photosImport}；资源快照。页面静态导入，同包加载结构成立；未拆包，性能净损失测不到，不能用整个 scriptToContent 冒充这些页面的独立成本。` },
    { id: 7, verdict: optimized ? '已开启' : '证实', label: '当前构建 production 与压缩', values: [], measured: data.compile.current.duration, runs: [], trace: '不适用',
      evidence: `${refs.build}。环境、资源大小与编译对照均实测。结论限定为本次构建；没有运行发包流程，不外推其他发版环境。` },
    { id: 8, verdict: focusVerdict, label: '普通焦点事件必然触发 items.list 刷新', scenes: pool('tray-focus'), runs: formal.filter(r => r.scenarios.some(s => s.name === 'tray-focus')), trace: '开',
      evidence: `${refs.focus}。判定取本批普通聚焦样本的主窗 items.list 次数，所有零为证伪、全部非零为证实、混合为部分证实。新策略仅失败/断线或超过对账间隔才在焦点补账，跳号和重连立即对账；本场景不模拟这些兜底条件，不能据零读取否定恢复机制。每方法请求见 IPC 表。排序用合成 DOM 焦点场景扣除动画与判定余量后的工作残差；非独立刷新成本，仍含调度等待，操作系统取焦与托盘显示流程测不到。` },
    { id: 9, verdict: '证实', label: '实际行宽变化触发 RowMeta 重测', values: pool('detail.narrow.open').map(s => s.durations['rowMeta.measure'] || 0), runs: formal.filter(r => r.narrow), trace: '开',
      evidence: `${refs.rowmeta}。默认窗口详情的外层变窄、行宽不变，不能据此声称所有行重测；获准窄窗口实际行宽变化和重测次数见几何表。判定针对真实行宽变化机制；默认尺寸必然触发的说法证伪。` },
    { id: 10, verdict: '证实', label: '列表布局逐行读取几何', values: formal.flatMap(r => r.scenarios.map(s => s.durations['listPane.layout'] || 0)), runs: formal.filter(r => r.scenarios.length), trace: '开',
      evidence: `${refs.listpane}。场景表列出 rect 次数与累计测量时长；排序采用各场景布局累计时长，未把等待动画计为同步计算。` },
    { id: 11, verdict: allIpc(['write.complete', 'write.undo'], 'items.list').every(n => n === 2) ? '证实' : '证伪', label: '写操作与撤销触发重复全量读取',
      scenes: ['write.complete', 'write.undo'].flatMap(name => pool(name)), runs: formal.filter(r => r.scenarios.some(s => s.name === 'write.complete')), trace: '开',
      evidence: `${refs.write}；${refs.doneToken}。勾选与撤销逐方法次数见 IPC 表；首批返回条数与已完成条数见夹具表。排序用场景扣除 completion-pop / completion-draw / row-layout / toast-in 动画并集及判定余量后的工作残差，不是两次 items.list 的独立净成本。doneToken 对已完成项逐条计算，有源码依据但未独立计时。判定仅覆盖本轮勾选和撤销，不能证明所有写操作都恰好相同。` },
  ].map(a => ({ ...a, measured: a.measured || stats((a.scenes ? a.scenes.map(s => sceneTiming(s).workMs) : a.values).filter(v => v !== null && v !== undefined)) }))
  appendix.sort((a, b) => (b.measured?.median ?? -Infinity) - (a.measured?.median ?? -Infinity))
  table('附录疑点逐条判定（按工作残差或直接区间中位降序）', ['原编号', '疑点', '判定', 'n', '工作残差或直接区间中位（排序）', '最大', '总体方差',
    '动画时长中位', '判定余量中位（非动画部分）', ...scopeCols, '依据与边界'], appendix.map(a => [
    a.id, a.label, a.verdict, ...summaryFromStats(a.measured), a.scenes ? med(a.scenes.map(s => s.animationMs)) : null,
    a.scenes ? med(a.scenes.map(s => sceneTiming(s).allowanceMs)) : null, ...scope(a.runs, a.trace), a.evidence,
  ]), '交互整段以扣除动画并集与判定余量后的工作残差中位排序；主进程阶段、同步测量和编译使用直接计时区间，动画与判定余量不适用，记为 —。缺少独立计时的项目置后。工作残差和直接区间只是明确披露的排序代理，不等于可优化净收益；不同区间重叠，不能相加。' + stableMethod)
  table('组件开关与启动差值', ['条数', '指标', 'n 关组件', 'n 开组件', '关组件中位', '开组件中位', '开减关', ...scopeCols], [150, 1500].flatMap(size => {
    const off = cold.filter(r => r.size === size && !r.widget), on = cold.filter(r => r.size === size && r.widget)
    return ['readyToShow', 'firstContent', 'background'].map(stage => {
      const a = med(off.map(r => r.stages[stage])), b = med(on.map(r => r.stages[stage]))
      return [size, stage, off.length, on.length, a, b, b - a, ...scope([...off, ...on], '关')]
    })
  }), '组件开关是配置分组对照，包含共享机器噪声，差值方向以实测为准。')
  return { title: '启动与响应性能正式基线',
    introduction: '本报告由同目录 perf-baseline.json 机械生成。所有统计均来自原始样本；表格和正文不得人工改数。n 是对应行的样本数，空值表示未测得。除专门列明外，中位数不取分组中位数的平均。',
    environment: data.environment,
    sections,
    limitations: '使用真实构建主进程、隔离夹具和屏外渲染。没有上屏合成、显示器呈现、真实焦点和托盘点击；绝对耗时可能偏快，屏外帧调度也可能使稳定判定偏慢，整体偏差无法量化。相同模式的组合与轮次可比较，但不能直接当作可见桌面的体感时长。轮间偏差会随机器负载变化。4b 为「我的一天」页，模拟数据未开启 AI 侧栏，几何与 4a 相同；AI 侧栏开启时的详情替换情况本次没有覆盖。托盘、通知、全局快捷键使用桩后不含相应系统工作，后台阶段偏快。动画工作残差不是 CPU 时间。默认埋点保留标记与首批条数，不编码字节；尚未独立测量默认埋点总开销。只测不修，未改疑点中的产品策略。',
    calibration,
  }
}
function summaryFromStats(s) { return s ? [s.n, s.median, s.max, s.variance] : [0, null, null, null] }

export function prepareReport(data, repo) {
  data.report = buildReport(data, repo)
  data.analysis = { ...data.analysis, ipcClock: 'main renderer counts primary; widget main-process diagnostics only',
    ipcCalibration: data.report.calibration, allSceneRequestsAccounted: true }
}
const cell = value => value === null || value === undefined ? '—' : typeof value === 'number'
  ? (Number.isInteger(value) ? String(value) : value.toFixed(3))
  : String(value).replaceAll('|', '\\|').replaceAll('\n', ' ')

/** Pool raw interaction samples only; keep fixture, viewport and trace scopes separate. */
export function buildComparison(before, after) {
  const groups = data => {
    const out = new Map()
    for (const run of data.runs.filter(numericRound)) for (const scene of run.scenarios) {
      const dimensions = run.viewport ? [run.viewport.width, run.viewport.height]
        : (run.narrow ? data.config?.narrowDetailWindowDip : data.config?.mainWindowDip) ?? [null, null]
      const groupIdentity = [run.size, run.widget ? '开' : '关', ...dimensions, run.trace ? '开' : '关', scene.name]
      const key = JSON.stringify(groupIdentity)
      if (!out.has(key)) out.set(key, { identity: groupIdentity, samples: [] })
      out.get(key).samples.push(scene)
    }
    return out
  }
  const a = groups(before), b = groups(after)
  if (!a.size || a.size !== b.size || [...a.keys()].some(key => !b.has(key))) {
    throw new Error('Comparison scenario/fixture/viewport/trace matrix differs or is empty')
  }
  const metrics = [
    ['首次变化 ms', s => s.firstChangeMs], ['稳定 ms', s => s.durationMs],
    ['动画占用 ms', s => s.animationMs], ['工作残差 ms', s => sceneTiming(s).workMs],
    ['主窗 IPC 次数', s => s.ipcCount], ['主窗 items.list 次数', s => s.ipcItemsList],
    ['无 DOM 变化比例', s => s.firstChangeMs === null ? 1 : 0],
  ]
  const rows = [...a].flatMap(([key, group]) => metrics.map(([metric, value]) => {
    const left = stats(group.samples.map(value).filter(v => v !== null))
    const right = stats(b.get(key).samples.map(value).filter(v => v !== null))
    return [...group.identity, metric, left?.n ?? 0, right?.n ?? 0,
      left?.median ?? null, right?.median ?? null, left && right ? right.median - left.median : null,
      left?.max ?? null, right?.max ?? null]
  }))
  return {
    title: '手感线：改后与基线交互对比',
    introduction: `基线 ${before.createdAt ?? '未记录时间'}；改后 ${after.createdAt ?? '未记录时间'}。从两份 JSON 原始交互样本机械生成，按条数、组件、窗口尺寸、trace 和场景分组，合并正式数字轮次，不平均分组中位数。`,
    environment: { baseline: JSON.stringify(before.environment), after: JSON.stringify(after.environment) },
    sections: [{ title: '交互逐项对比',
      prose: '时长单位 ms；差值 = 改后中位 − 基线中位。首次变化无 DOM 变化时保留空值，不补零；该指标的 n 只计有变化样本。无 DOM 变化比例行的中位/最大仅为二元样本统计，完整数量由同组总 n 减首次变化 n 得到。',
      columns: ['条数', '组件', '宽 DIP', '高 DIP', 'PERF_TRACE', '场景', '指标', '基线 n', '改后 n', '基线中位', '改后中位', '差值', '基线最大', '改后最大'], rows }],
    limitations: '稳定估计沿用最后活动 + 1000/30 ms，含判定余量；工作残差逐样本扣除动画并集和末尾非动画判定余量，不能视作 CPU 时间。首次变化与稳定差不能全归因于动画。主窗 IPC 不包含组件诊断。屏外夹具与桌面桩没有真实托盘点击、系统取焦和上屏呈现；机器负载和帧调度仍影响绝对耗时。',
  }
}
export function renderReport(data) {
  const report = data.report
  const lines = [`# ${report.title}`, '', report.introduction, '',
    `运行环境：${Object.entries(report.environment).map(([key, value]) => `${key}=${cell(value)}`).join('；')}。`, '']
  for (const section of report.sections) {
    lines.push(`## ${section.title}`, '', section.prose || '统计口径见 n、PERF_TRACE、合并轮次与轮次列。', '',
      `|${section.columns.join('|')}|`, `|${section.columns.map(() => '---').join('|')}|`)
    for (const row of section.rows) {
      if (row.length !== section.columns.length) throw new Error(`Malformed report row: ${section.title}`)
      lines.push(`|${row.map(cell).join('|')}|`)
    }
    lines.push('')
  }
  lines.push('## 屏外与上屏差异及测量边界', '', report.limitations, '')
  return lines.join('\n')
}

export function auditReport(data, text) {
  if (text !== renderReport(data)) throw new Error('Report differs from JSON-generated canonical text')
  let numericCells = 0, tableRows = 0
  for (const section of data.report.sections) for (const row of section.rows) {
    tableRows++
    for (const value of row) if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('Invalid numeric report cell')
      numericCells++
    }
  }
  // Every digit token (including prose, source coordinates and formatted cells) must occur
  // in a JSON leaf or the declared formatting of a JSON numeric leaf.
  const tokens = new Set()
  const collect = value => {
    if (value && typeof value === 'object') Object.values(value).forEach(collect)
    else for (const token of cell(value).match(/\d+(?:\.\d+)?/g) || []) tokens.add(token)
  }
  collect(data)
  const missing = [...new Set(text.match(/\d+(?:\.\d+)?/g) || [])].filter(token => !tokens.has(token))
  if (missing.length) throw new Error(`Report numbers absent from JSON: ${missing.join(', ')}`)
  return { status: 'pass', tables: data.report.sections.length, tableRows, numericCells, missingNumbers: missing,
    canonicalTextMatches: true, source: 'perf-baseline.json report model plus raw-run-derived statistics' }
}
export function verifyReport(data, text, repo) {
  const rebuilt = buildReport(data, repo)
  if (JSON.stringify(rebuilt) !== JSON.stringify(data.report)) throw new Error('Stored report statistics differ from raw runs/current source evidence')
  return { ...auditReport(data, text), rawStatisticsRebuilt: true }
}
export function writeReports(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const text = renderReport(data)
  const audit = auditReport(data, text)
  const stem = file.replace(/\.json$/, '')
  writeFileSync(stem + '.md', text)
  writeFileSync(stem + '-报告.md', text)
  writeFileSync(stem + '-audit.json', JSON.stringify(audit, null, 2) + '\n')
  return audit
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const file = resolve(process.argv[2])
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (process.argv.includes('--compare')) {
    const index = process.argv.indexOf('--compare')
    if (!process.argv[index + 1]) throw new Error('--compare requires a baseline JSON path')
    const before = JSON.parse(readFileSync(resolve(process.argv[index + 1]), 'utf8'))
    const report = buildComparison(before, data)
    const target = file.replace(/\.json$/, '') + '-对比.md'
    writeFileSync(target, renderReport({ report }))
    console.log(JSON.stringify({ comparison: target, rows: report.sections[0].rows.length }))
  } else if (process.argv.includes('--check')) {
    const repo = fileURLToPath(new URL('..', import.meta.url))
    let audit
    for (const suffix of ['.md', '-报告.md']) audit = verifyReport(data, readFileSync(file.replace(/\.json$/, '') + suffix, 'utf8'), repo)
    writeFileSync(file.replace(/\.json$/, '') + '-audit.json', JSON.stringify(audit, null, 2) + '\n')
    console.log(JSON.stringify(audit))
  } else {
    prepareReport(data, fileURLToPath(new URL('..', import.meta.url)))
    writeFileSync(file, JSON.stringify(data, null, 2))
    console.log(JSON.stringify(writeReports(file)))
  }
}
