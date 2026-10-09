// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { test, expect, afterEach, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { SettingsView } from '../src/components/SettingsView'
import { ClientError } from '../../core/src/client.ts'
import { dataPackageErrorText } from '../src/lib/errors'
import { PACKAGE_KNOWN_REASONS } from '../../core/src/service/package-reasons.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

/* 1.4.3 C 批第二段-b：设置页的备份与导出 / 检查数据 / S4 三态。
 * dataClient 模拟本机 IPC；为 null 时视为远程页——本机入口整组不出现。 */
type Handlers = Record<string, (params?: unknown) => unknown | Promise<unknown>>
const fakeClient = (handlers: Handlers) => ({
  request: vi.fn(async (method: string, params?: unknown) => {
    const h = handlers[method]
    if (!h) throw new ClientError('INTERNAL', `unstubbed ${method}`)
    return await h(params)
  }),
  mutate: vi.fn(async (method: string, params?: unknown) => {
    const h = handlers[method]
    if (!h) throw new ClientError('INTERNAL', `unstubbed ${method}`)
    return await h(params)
  }),
  subscribe: () => () => {},
  invalidate: () => {},
})

const baseBackup = {
  dataPath: 'fixture', itemCount: 0, dbSizeBytes: 0,
  running: false, rechecking: false,
  automatic: { lastSuccessAtMs: null, relativePath: null, exists: false },
  manual: { lastSuccessAtMs: null, relativePath: null, exists: false },
  lastAttempt: null, lastError: null, warnings: [] as { kind: string; message: string }[], historyWarning: null as null | { kind: string; message: string },
  checksTrusted: true, rotationPaused: false, rotationPausedReason: null, legacyFiles: [] as string[],
}

const view = (over: Partial<ComponentProps<typeof SettingsView>> = {}) => render(<SettingsView {...({
  theme: 'light', onTheme: () => {}, sync: null, syncStatus: null,
  onSyncConfigure: () => {}, onSyncNow: () => {},
  onExport: vi.fn(async () => null), templates: [],
  onTemplateApply: () => {}, onTemplateDelete: () => {},
  remote: null, onRemoteConfigure: () => {},
  backup: baseBackup, onBackup: () => {}, onOpenBackupDirectory: () => {},
  dataClient: fakeClient({}), backupSectionOpen: true,
  ...over,
} as unknown as ComponentProps<typeof SettingsView>)} />)

const deferred = <T,>() => {
  let resolve!: (v: T) => void; let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/* ── 完整数据包 ── */

test('c2b 导出完整数据包：成功显示「本次快照已导出」与位置，期间防重复点击', async () => {
  const gate = deferred<{ saved: boolean; path: string }>()
  const client = fakeClient({ 'export.dataPackage': () => gate.promise })
  view({ dataClient: client })
  const button = screen.getByRole('button', { name: '导出完整数据包…' })
  fireEvent.click(button); fireEvent.click(button)
  await screen.findByText('正在导出…')
  gate.resolve({ saved: true, path: 'D:\\fixture\\快照.zip' })
  await screen.findByText(/本次快照已导出/)
  expect(document.body.textContent).toContain('快照.zip')
  expect(client.request.mock.calls.filter(([m]) => m === 'export.dataPackage').length).toBe(1)
})

test('c2b 导出完整数据包：失败显示中文原因，取消显示取消', async () => {
  const client = fakeClient({ 'export.dataPackage': () => ({ saved: false, error: '该文件已存在，请换一个文件名' }) })
  view({ dataClient: client })
  fireEvent.click(screen.getByRole('button', { name: '导出完整数据包…' }))
  await screen.findByText('该文件已存在，请换一个文件名')
  client.request.mockImplementation(async m => m === 'export.dataPackage' ? { saved: false } : Promise.reject(new ClientError('INTERNAL', 'x')))
  fireEvent.click(screen.getByRole('button', { name: '导出完整数据包…' }))
  await screen.findByText('已取消导出')
})

test('c2b-r1 I02 完整数据包失败：原始异常（ENOENT/绝对路径）不上屏，按类别给固定中文', async () => {
  const client = fakeClient({ 'export.dataPackage': () => ({ saved: false, error: '完整数据包导出失败：ENOENT: no such file or directory, open D:/synthetic/missing-dictionary.md' }) })
  view({ dataClient: client })
  fireEvent.click(screen.getByRole('button', { name: '导出完整数据包…' }))
  await screen.findByText(/完整数据包导出失败/)
  expect(document.body.textContent).not.toMatch(/ENOENT|no such file|missing-dictionary|D:[\\/]/)
})

test('c2b-r1 I02 完整数据包失败：core 写好的固定中文句原样显示', async () => {
  const client = fakeClient({ 'export.dataPackage': () => ({ saved: false, error: '完整数据包导出失败：数据字典文件缺失，请重新安装或恢复该文件' }) })
  view({ dataClient: client })
  fireEvent.click(screen.getByRole('button', { name: '导出完整数据包…' }))
  await screen.findByText('完整数据包导出失败：数据字典文件缺失，请重新安装或恢复该文件')
})

/* ── r2：两端同一份允许原因集（C2B-R1-N03）── */

test('c2b-r2 N03 数据包失败原因白名单与 core 同一份：全部固定句原样透出', () => {
  for (const tail of PACKAGE_KNOWN_REASONS) {
    expect(dataPackageErrorText(`完整数据包导出失败：${tail}`), tail).toBe(`完整数据包导出失败：${tail}`)
  }
  /* ZIP32/4 GiB 上限句必须原样到界面（与 core/HEAD 文案一致）。 */
  expect(PACKAGE_KNOWN_REASONS).toContain('数据包达到 4 GiB 或 ZIP32 边界，当前不支持 ZIP64；请分开保留数据库与照片')
  /* 直出（不带「导出失败：」前缀）的固定句也认。 */
  expect(dataPackageErrorText('正在导出完整数据包，请等本次完成')).toBe('正在导出完整数据包，请等本次完成')
  expect(dataPackageErrorText('该文件已存在，请换一个文件名')).toBe('该文件已存在，请换一个文件名')
  /* 前缀型固定句拼的是包内文件名，放行；陌生原文一律落通用句。 */
  expect(dataPackageErrorText('完整数据包导出失败：导出期间文件发生变化：照片/合影.jpg'))
    .toBe('完整数据包导出失败：导出期间文件发生变化：照片/合影.jpg')
  expect(dataPackageErrorText('完整数据包导出失败：RAW-MARK SQLITE_IOERR C:/secret/path'))
    .toBe('完整数据包导出失败：写入没有完成，请重试')
})

test('c2b-r2 N03 ZIP32 上限句原样上屏', async () => {
  const client = fakeClient({ 'export.dataPackage': () => ({ saved: false, error: '完整数据包导出失败：数据包达到 4 GiB 或 ZIP32 边界，当前不支持 ZIP64；请分开保留数据库与照片' }) })
  view({ dataClient: client })
  fireEvent.click(screen.getByRole('button', { name: '导出完整数据包…' }))
  await screen.findByText(/4 GiB 或 ZIP32 边界/)
  expect(document.body.textContent).not.toContain('写入没有完成')
})

test('c2b-r2 I02 时钟回拨后本实例最新尝试上屏「备份已完成」', async () => {
  /* core 侧 seq 语义由 core 测试保证；这里钉住界面读字段而非读墙钟：
   * 持久态旧的失败 + 内存新的成功（atMs 反而更早）→ 仍是「备份已完成」。 */
  view({ backup: { ...baseBackup, lastError: null, lastAttempt: { atMs: 1_780_000_000_000 - 60_000, kind: 'automatic', ok: true }, warnings: [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }] } })
  await screen.findByText('备份已完成')
  const row = screen.getByText('上次备份尝试').closest('.set-row')!
  expect(row.textContent).toContain('自动备份')
  expect(row.textContent).toContain('已完成')
  expect(document.body.textContent).not.toContain('备份没有完成')
})

/* ── 最近一份检查通过的备份 ── */

test('c2b 最近好备份：打开分节核对一次，显示时间与「重新核实于」', async () => {
  const now = Date.now()
  const client = fakeClient({
    'backup.latestChecked': () => ({ lastSuccessAtMs: now - 3600_000, relativePath: '备份/自动/a.db', recheckedAtMs: now - 60_000 }),
  })
  view({ dataClient: client })
  await screen.findByText(/重新核实于/)
  const row = screen.getByText(/最近一份检查通过的备份/).closest('.set-row')!
  expect(row.textContent).toContain('1 小时前')
  expect(client.request).toHaveBeenCalledWith('backup.latestChecked', {})
})

test('c2b 最近好备份：null 且未暂停显示「暂无」，不等于「没有备份」', async () => {
  view({ dataClient: fakeClient({ 'backup.latestChecked': () => null }) })
  const row = (await screen.findByText(/最近一份检查通过的备份/)).closest('.set-row')!
  await waitFor(() => expect(row.textContent).toContain('暂无'))
  expect(row.textContent).not.toContain('暂无可核实')
  expect(document.body.textContent).not.toContain('没有备份')
})

test('c2b 轮换暂停且无可核实备份：稳定文案 + 重新核实按钮；latestChecked=null 不判没备份', async () => {
  const client = fakeClient({ 'backup.latestChecked': () => null })
  view({
    dataClient: client,
    backup: { ...baseBackup, checksTrusted: false, rotationPaused: true, rotationPausedReason: '检查记录不可信，跳过自动备份轮换删除' },
  })
  await screen.findByText('暂无可核实的好备份，历史备份仍保留，已暂停轮换删除')
  expect(screen.getByRole('button', { name: '重新核实备份' })).toBeTruthy()
})

/* ── 重新核实 ── */

test('c2b 重新核实：recordsWritten=false 只报告原因与保留，不说已恢复', async () => {
  const client = fakeClient({
    'backup.latestChecked': () => null,
    'backup.recheck': () => ({
      ok: true, recheckedAtMs: Date.now(), total: 3, passed: 0,
      failed: [{ fileName: 'auto-1.db', relativePath: '备份/自动/auto-1.db', reason: '只读检查发现 2 个问题' }],
      orderUncertain: true, orderUncertainReasons: ['auto-1.db 与 auto-2.db：相符记录的原始序号重复'],
      recordsWritten: false, rotationRestored: false,
    }),
  })
  view({ dataClient: client, backup: { ...baseBackup, checksTrusted: false, rotationPaused: true, rotationPausedReason: '不可信' } })
  fireEvent.click(await screen.findByRole('button', { name: '重新核实备份' }))
  await screen.findByText(/auto-1\.db 与 auto-2\.db：相符记录的原始序号重复/)
  expect(document.body.textContent).toContain('auto-1.db：只读检查发现 2 个问题（文件仍保留）')
  expect(document.body.textContent).toContain('全部备份已保留，暂不自动删除旧备份')
  expect(document.body.textContent).not.toContain('已恢复')
})

test('c2b 重新核实：重建并恢复轮换后报通过数与恢复', async () => {
  const client = fakeClient({
    'backup.latestChecked': () => null,
    'backup.recheck': () => ({ ok: true, recheckedAtMs: Date.now(), total: 2, passed: 2, failed: [], orderUncertain: false, orderUncertainReasons: [], recordsWritten: true, rotationRestored: true }),
  })
  view({ dataClient: client, backup: { ...baseBackup, checksTrusted: false, rotationPaused: true } })
  fireEvent.click(await screen.findByRole('button', { name: '重新核实备份' }))
  await screen.findByText(/本次核实完成/)
  expect(document.body.textContent).toContain('已恢复轮换删除')
})

test('c2b-r1 N02 只报告且 status 实际未暂停时：不说「暂不自动删除旧备份」', async () => {
  /* recordsWritten=false 只是「这次没写记录」，不代表轮换暂停；
   * 暂停与否看 props 里 status 的实际 rotationPaused（复验 3 / C2A-R3-N01）。 */
  const gate = deferred<unknown>()
  const client = fakeClient({ 'backup.latestChecked': () => null, 'backup.recheck': () => gate.promise })
  const r = view({ dataClient: client, backup: { ...baseBackup, checksTrusted: false, rotationPaused: true, rotationPausedReason: '不可信' } })
  fireEvent.click(await screen.findByRole('button', { name: '重新核实备份' }))
  /* 结果回来之前状态已恢复可信（宿主刷新了 backup.status）。 */
  r.rerender(<SettingsView {...({
    theme: 'light', onTheme: () => {}, sync: null, syncStatus: null,
    onSyncConfigure: () => {}, onSyncNow: () => {},
    onExport: vi.fn(async () => null), templates: [],
    onTemplateApply: () => {}, onTemplateDelete: () => {},
    remote: null, onRemoteConfigure: () => {},
    backup: baseBackup, onBackup: () => {}, onOpenBackupDirectory: () => {},
    dataClient: client, backupSectionOpen: true,
  } as unknown as ComponentProps<typeof SettingsView>)} />)
  gate.resolve({ ok: true, recheckedAtMs: 1, total: 2, passed: 1, failed: [], orderUncertain: true, orderUncertainReasons: ['原始备份记录无法读取，无法确定生成顺序'], recordsWritten: false, rotationRestored: false })
  await screen.findByText(/原始备份记录无法读取/)
  expect(document.body.textContent).toContain('全部备份已保留')
  expect(document.body.textContent).not.toContain('暂不自动删除旧备份')
})

test('c2b 重新核实进行中：独立忙态禁用核实按钮，不影响「备份一次」', async () => {
  const gate = deferred<unknown>()
  const client = fakeClient({ 'backup.latestChecked': () => null, 'backup.recheck': () => gate.promise })
  view({ dataClient: client, backup: { ...baseBackup, checksTrusted: false, rotationPaused: true, running: false } })
  fireEvent.click(await screen.findByRole('button', { name: '重新核实备份' }))
  await screen.findByText('正在核实…')
  expect(screen.getByRole('button', { name: '备份一次' })).not.toBeDisabled?.()
  gate.resolve({ ok: false, error: '核实没有完成', recheckedAtMs: 0, total: 0, passed: 0, failed: [], orderUncertain: false, orderUncertainReasons: [], recordsWritten: false, rotationRestored: false })
  await screen.findByText('核实没有完成')
})

/* ── 检查数据 ── */

test('c2b 检查数据：通过显示「本次检查没有发现问题」与时点限制句', async () => {
  const client = fakeClient({ 'data.check': () => ({ ok: true, totalIssues: 0, issues: [] }) })
  view({ dataClient: client })
  fireEvent.click(screen.getByRole('button', { name: '检查数据' }))
  await screen.findByText(/本次检查没有发现问题/)
  expect(document.body.textContent).toContain('只反映开始那一刻已保存的数据')
})

test('c2b 检查数据：有问题时列出事项 ID、字段、原值与总数', async () => {
  const client = fakeClient({
    'data.check': () => ({
      ok: false, totalIssues: 60,
      issues: [{ table: 'items', rowId: '7', itemId: 'pc-fixture', field: 'my_day_date', value: '2099-02-31', reason: '日期格式或日历日期不合法' }],
    }),
  })
  view({ dataClient: client })
  fireEvent.click(screen.getByRole('button', { name: '检查数据' }))
  await screen.findByText(/60/)
  expect(document.body.textContent).toContain('pc-fixture')
  expect(document.body.textContent).toContain('my_day_date')
  expect(document.body.textContent).toContain('2099-02-31')
})

/* ── S4 三态 ── */

test('c2b S4 真失败：显示「备份没有完成，请重试。」不显示「备份已完成」', async () => {
  view({ backup: { ...baseBackup, lastError: '写入失败', warnings: [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }] } })
  await screen.findByText('备份没有完成，请重试。')
  expect(document.body.textContent).not.toContain('备份已完成')
})

test('c2b S4 成功有警告：显示「备份已完成」并逐条列出警告，不显示失败句', async () => {
  view({ backup: { ...baseBackup, warnings: [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }], historyWarning: { kind: 'history-untrusted', message: '备份检查记录缺失；检查记录不可信，跳过自动备份轮换删除' } } })
  await screen.findByText('备份已完成')
  expect(document.body.textContent).toContain('备份已生成，但记录或轮换处理没有完成')
  expect(document.body.textContent).toContain('检查记录不可信，跳过自动备份轮换删除')
  expect(document.body.textContent).not.toContain('备份没有完成')
})

test('c2b S4 成功无警告：失败句与「备份已完成」都不出现', async () => {
  view()
  await screen.findByText(/上次自动备份/)
  expect(document.body.textContent).not.toContain('备份没有完成')
  expect(document.body.textContent).not.toContain('备份已完成')
})

test('c2b-r1 I02/I01 警告按分类显示固定句：原始异常不上屏；lastError=null 的警告算成功', async () => {
  /* 快照已发布但 meta 没写进去时：lastError 清为 null、warnings 带分类——
   * 界面据此画「备份已完成」，绝不是「备份没有完成」（I01）。 */
  view({ backup: { ...baseBackup, lastError: null, lastAttempt: { atMs: 1_780_000_000_100, kind: 'automatic', ok: true }, warnings: [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }] } })
  await screen.findByText('备份已完成')
  expect(document.body.textContent).toContain('备份已生成，但记录或轮换处理没有完成')
  expect(document.body.textContent).not.toContain('备份没有完成')
})

test('c2b-r1 I02 上游若仍给带原始异常的字符串警告，同样落成固定句', async () => {
  /* 防御旧调用方/探针直接塞字符串——界面按固定句显示，原文永不上屏。 */
  view({ backup: { ...baseBackup, warnings: ['备份已生成，但记录或轮换处理失败：SQLITE_INTERNAL /private/synthetic.sqlite'] as never } })
  await screen.findByText('备份已生成，但记录或轮换处理没有完成')
  expect(document.body.textContent).not.toMatch(/SQLITE_INTERNAL|synthetic/)
})

test('c2b-r1 N03 持续历史警告独立行显示，不与本次警告混淆', async () => {
  view({ backup: { ...baseBackup, historyWarning: { kind: 'history-untrusted', message: '备份检查记录缺失；检查记录不可信，跳过自动备份轮换删除' }, warnings: [{ kind: 'records-or-rotation', message: '备份已生成，但记录或轮换处理没有完成' }] } })
  await screen.findByText('备份已完成')
  const historyRow = screen.getByText('备份历史').closest('.set-row')!
  expect(historyRow.textContent).toContain('检查记录不可信，跳过自动备份轮换删除')
  expect(historyRow.textContent).not.toContain('记录或轮换处理')
})

test('c2b-r1 N03 lastAttempt 上屏：最近一次尝试的时间与结果', async () => {
  view({ backup: { ...baseBackup, lastAttempt: { atMs: 1_780_000_000_000, kind: 'manual', ok: false }, lastError: '写入失败' } })
  const row = screen.getByText('上次备份尝试').closest('.set-row')!
  expect(row.textContent).toContain('手动备份')
  expect(row.textContent).toContain('没有完成')
})

/* ── 远程页隐藏本机入口 ── */

test('c2b 远程页（dataClient=null）不显示完整数据包、核实、检查入口', async () => {
  view({ dataClient: null, backup: null, backupSectionOpen: true })
  await screen.findByText(/备份与导出/)
  expect(document.body.textContent).not.toContain('导出完整数据包')
  expect(document.body.textContent).not.toContain('重新核实备份')
  expect(document.body.textContent).not.toContain('检查数据')
  expect(document.body.textContent).not.toContain('最近一份检查通过的备份')
})

/* ── CSV 超长提示与导出防重复 ── */

test('c2b CSV 超长：逐项显示标题、ID、列并建议 JSON 或完整数据包；无警告不提示', async () => {
  const onExport = vi.fn(async (format: string) => format === 'csv'
    ? { warnings: [{ itemId: 'pc-1', title: '标题甲', column: 'note', columnIndex: 5, length: 40_000 }] }
    : null)
  view({ onExport: onExport as never })
  fireEvent.click(screen.getByRole('button', { name: 'CSV' }))
  await screen.findByText(/32,767|单元格/)
  expect(document.body.textContent).toContain('标题甲')
  expect(document.body.textContent).toContain('pc-1')
  expect(document.body.textContent).toContain('note')
  expect(document.body.textContent).toContain('JSON')
  expect(document.body.textContent).toContain('完整数据包')
  fireEvent.click(screen.getByRole('button', { name: 'JSON' }))
  await waitFor(() => expect(document.body.textContent).not.toContain('标题甲'))
})

test('c2b-r1 N01 CSV 取消保存：不显示「导出已完成」，也不显示超长提示', async () => {
  const onExport = vi.fn(async () => ({ saved: false }))
  view({ onExport: onExport as never })
  fireEvent.click(screen.getByRole('button', { name: 'CSV' }))
  await waitFor(() => expect(onExport).toHaveBeenCalledTimes(1))
  await waitFor(() => expect((screen.getByRole('button', { name: 'CSV' }) as HTMLButtonElement).disabled).toBe(false))
  expect(document.body.textContent).not.toContain('导出已完成')
  expect(document.body.textContent).not.toContain('32,767')
})

test('c2b-r1 N01 CSV 超长清单在「是否已保存」未知时：列清单但不说「已完成」', async () => {
  /* 评审探针的契约：outcome 只带 warnings 没说 saved——提示给得出、结论不能乱说。 */
  const onExport = vi.fn(async () => ({ warnings: [{ itemId: 'synthetic-1', title: '合成超长事项', column: '备注', columnIndex: 5, length: 40000 }] }))
  view({ onExport: onExport as never })
  fireEvent.click(screen.getByRole('button', { name: 'CSV' }))
  await screen.findByText(/合成超长事项/)
  expect(document.body.textContent).not.toContain('导出已完成')
})

test('c2b 导出按钮防重复点击：一次未完成时第二击不再发起', async () => {
  const gate = deferred<null>()
  const onExport = vi.fn(() => gate.promise)
  view({ onExport: onExport as never })
  const csv = screen.getByRole('button', { name: 'CSV' })
  fireEvent.click(csv); fireEvent.click(csv)
  expect(onExport).toHaveBeenCalledTimes(1)
  gate.resolve(null)
  await waitFor(() => expect((csv as HTMLButtonElement).disabled).toBe(false))
})

/* ── 旧版文件提示与恢复说明 ── */

test('c2b 有登记旧版文件时提示手动清理；「怎样从备份恢复」含五句与打开目录', async () => {
  const onOpenDir = vi.fn()
  view({ onOpenBackupDirectory: onOpenDir, backup: { ...baseBackup, legacyFiles: ['auto-old.db'] }, dataClient: fakeClient({ 'backup.latestChecked': () => null }) })
  await screen.findByText('升级前的旧备份不会自动删除，可在备份目录里手动清理。')
  const fold = screen.getByText('怎样从备份恢复').closest('details')!
  expect(fold.textContent).toContain('把备份库复制为 data.db')
  expect(fold.textContent).toContain('跨 Windows 用户要重新填同步凭据')
  const buttons = [...fold.querySelectorAll('button')].filter(b => b.textContent === '打开备份目录')
  expect(buttons.length).toBe(1)
  fireEvent.click(buttons[0]!)
  expect(onOpenDir).toHaveBeenCalled()
})

test('c2b-r3 N03 重新核实原因也走白名单：陌生原因与带路径的文件名不原样上屏', async () => {
  const client = fakeClient({
    'backup.latestChecked': () => null,
    'backup.recheck': () => ({
      ok: true, recheckedAtMs: Date.now(), total: 2, passed: 0,
      failed: [{ fileName: 'auto-9.db', relativePath: '备份/自动/auto-9.db', reason: 'RAW-MARK SQLITE_CORRUPT C:/secret' }],
      orderUncertain: true, orderUncertainReasons: ['C:/secret/auto-1.db：同一文件有多条原始记录', 'RAW-MARK odd'],
      recordsWritten: false, rotationRestored: false,
    }),
  })
  view({ dataClient: client, backup: { ...baseBackup, checksTrusted: false, rotationPaused: true, rotationPausedReason: '不可信' } })
  fireEvent.click(await screen.findByRole('button', { name: '重新核实备份' }))
  await screen.findByText('auto-9.db：无法核实（文件仍保留）')
  expect(document.body.textContent).not.toMatch(/RAW-MARK|secret/)
})
