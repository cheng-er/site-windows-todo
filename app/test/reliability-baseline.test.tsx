import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { ItemRow } from '../src/components/ItemRow'
import { SettingsView } from '../src/components/SettingsView'
import { PhotoViewer } from '../src/components/PhotoViewer'
import { downloadRemotePhotos } from '../src/lib/photo-download'

const settingsProps = () => ({
  theme: 'light' as const,
  onTheme: vi.fn(),
  sync: null,
  syncStatus: null,
  onSyncConfigure: vi.fn(),
  onSyncNow: vi.fn(),
  onAbandonPendingDelivery: vi.fn(),
  onExport: vi.fn(),
  templates: [],
  onTemplateApply: vi.fn(),
  onTemplateDelete: vi.fn(),
  remote: null,
  onRemoteConfigure: vi.fn(),
})

const photoItem: Item = {
  id: 'pc-photo-baseline',
  type: 'WORK_TASK',
  status: 'OPEN',
  text: '真实照片回归',
  businessDate: '2026-08-25',
  createdBy: 'pc',
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  statusUpdatedAtMs: 1_700_000_000_000,
  photos: ['2026-08-25/原图/pc-photo-baseline/01.jpg'],
  tags: [],
  timeline: [],
}

describe('P0/P1 renderer 回归基线（任务 A）', () => {
  test('设置页不应继续显示硬编码数据目录、条数和自动备份', () => {
    render(<SettingsView {...settingsProps()} />)

    expect(screen.queryByText('D:\\工程记录\\data')).not.toBeInTheDocument()
    expect(screen.queryByText('96 条事项 · 3.2 MB')).not.toBeInTheDocument()
    expect(screen.queryByText('已开启 · 最近 08-22 03:00')).not.toBeInTheDocument()
  })

  test('正式列表照片应是可加载的真实 image，而不是色块按钮', () => {
    render(
      <ItemRow
        item={photoItem}
        view="all"
        selected={false}
        pending={false}
        selecting={false}
        checked={false}
        onSelect={vi.fn()}
        onNavigate={vi.fn()}
        onToggle={vi.fn()}
        onCheck={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    )

    const image = screen.getByRole('img', { name: '第 1 张照片' })
    expect(image).toBeInTheDocument()
    expect(image).toHaveAttribute('loading', 'lazy')
    expect(image).toHaveAttribute('src', 'photo://2026-08-25/%E5%8E%9F%E5%9B%BE/pc-photo-baseline/01.jpg')
  })

  test('历史附件显示诚实状态，不创建会反复失败的远程 image', () => {
    render(
      <ItemRow
        item={{ ...photoItem, photos: ['附件/历史/2019/old.jpg'] }}
        view="all"
        selected={false}
        pending={false}
        selecting={false}
        checked={false}
        onSelect={vi.fn()}
        onNavigate={vi.fn()}
        onToggle={vi.fn()}
        onCheck={vi.fn()}
        onOpenPhoto={vi.fn()}
      />,
    )
    expect(screen.getByText('旧版照片，原文件不在这台电脑上')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  /* 原先这条断言的是**缺陷本身**：第一次失败一律「未找到」，第二次一律「暂不可用」，
   * 判据只有重试次数，跟真实原因无关。修好之后判据换成后端给的失败体，
   * 所以这条也跟着换成「四种原因必须显示成四种话」。 */
  describe('照片失败原因必须区分，不能一律「缺失/重试」', () => {
    const renderViewer = (): void => {
      render(
        <PhotoViewer
          item={photoItem}
          index={0}
          onIndex={vi.fn()}
          onClose={vi.fn()}
          onExport={vi.fn()}
        />,
      )
      fireEvent.error(screen.getAllByRole('img', { name: '第 1 张照片' })[0]!)
    }

    const failWith = (status: number, body: unknown): void => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status,
        text: async () => JSON.stringify(body),
      }))
    }

    afterEach(() => { vi.unstubAllGlobals() })

    test('同步未开启 → 离线，不给重试按钮', async () => {
      failWith(503, { status: 'offline', message: '同步未开启，未联网下载照片' })
      renderViewer()
      expect(await screen.findByText('同步未开启，无法下载照片')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument()
    })

    test('云盘没配好 → 未配置，与离线区分开（HTTP 码相同，靠 status 分）', async () => {
      failWith(503, { status: 'unconfigured', message: '同步配置不完整，未联网下载照片' })
      renderViewer()
      expect(await screen.findByText('云盘账号未填写完整，无法下载照片')).toBeInTheDocument()
    })

    test('格式不支持 → 不给重试（重试也不会变好）', async () => {
      failWith(415, { status: 'unsupported', message: '照片不是受支持的 JPEG、PNG 或 WebP' })
      renderViewer()
      expect(await screen.findByText('照片格式不受支持')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /重试/ })).not.toBeInTheDocument()
    })

    test('云端确实没有 → 缺失，给重试', async () => {
      failWith(404, { status: 'missing', message: '云端没有找到照片原文件' })
      renderViewer()
      expect(await screen.findByRole('button', { name: '云端没有找到照片原文件 · 重试' }))
        .toBeInTheDocument()
    })

    test('失败体不是 JSON 时退回按 HTTP 码判，仍不会错报成缺失', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false, status: 415, text: async () => '<html>gateway</html>',
      }))
      renderViewer()
      expect(await screen.findByText('照片格式不受支持')).toBeInTheDocument()
    })

    test('诊断请求本身发不出去 → 可重试，不谎称缺失', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
      renderViewer()
      /* 修复单 6-5：文案改成「无法连接照片服务」（只在连回应都没有时说） */
      expect(await screen.findByRole('button', { name: '无法连接照片服务 · 重试' }))
        .toBeInTheDocument()
    })
  })

  describe('R0-b：设置页的「放弃并重发」', () => {
    afterEach(() => { vi.unstubAllGlobals() })

    /* 2026-08-25 改判：没卡住时**整行不出现**，不再常驻一个禁用按钮。
       原先的理由是「隐藏会让人真卡住时找不到」，但那一行在 99% 的日子里
       都是噪声；真卡住时托盘和同步状态会同时报，找不到的风险由那两处兜住。
       「当前没有卡住的批次」这句话移进「运行状态」，需要时查得到。 */
    test('没有卡住的批次时不出现按钮，状态区仍查得到结论', () => {
      render(<SettingsView {...settingsProps()} syncStatus={{
        running: false, lastSummary: '', lastOutcome: 'SUCCESS', lastAtMs: 0, stuck: null,
      }} />)
      expect(screen.queryByRole('button', { name: '重新发送' })).not.toBeInTheDocument()
      expect(screen.getByText('当前没有卡住的批次')).toBeInTheDocument()
    })

    test('卡住时说出小时数与积压条数，不只报「部分成功」', () => {
      render(<SettingsView {...settingsProps()} syncStatus={{
        running: false, lastSummary: '部分成功', lastOutcome: 'PARTIAL', lastAtMs: 0,
        stuck: { sinceMs: 73 * 3_600_000, puts: 41, backlog: 37 },
      }} />)
      expect(screen.getByRole('button', { name: '重新发送' })).toBeEnabled()
      expect(screen.getByText(/手机端已 73 小时没有确认，已重发 41 次；后面还有 37 条改动等待发送/))
        .toBeInTheDocument()
    })

    test('积压不可信时不出现数字，显示算不准', () => {
      render(<SettingsView {...settingsProps()} syncStatus={{
        running: false, lastSummary: '部分成功', lastOutcome: 'PARTIAL', lastAtMs: 0,
        stuck: { sinceMs: 73 * 3_600_000, puts: 41, backlog: 37, backlogTrusted: false },
      }} />)
      expect(screen.getByText(/暂时算不准/)).toBeInTheDocument()
      expect(screen.queryByText(/37 条/)).not.toBeInTheDocument()
    })

    test('二次确认取消则什么都不做', () => {
      const props = settingsProps()
      render(<SettingsView {...props} syncStatus={{
        running: false, lastSummary: '', lastOutcome: 'PARTIAL', lastAtMs: 0,
        stuck: { sinceMs: 73 * 3_600_000, puts: 41, backlog: 37 },
      }} />)
      fireEvent.click(screen.getByRole('button', { name: '重新发送' }))
      const dialog = screen.getByRole('alertdialog', { name: '重新发送这批改动？' })
      expect(props.onAbandonPendingDelivery).not.toHaveBeenCalled()
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(props.onAbandonPendingDelivery).not.toHaveBeenCalled()
    })

    test('确认后才调用，且确认文案必须写明可能重复收到', () => {
      const props = settingsProps()
      render(<SettingsView {...props} syncStatus={{
        running: false, lastSummary: '', lastOutcome: 'PARTIAL', lastAtMs: 0,
        stuck: { sinceMs: 73 * 3_600_000, puts: 41, backlog: 37 },
      }} />)
      fireEvent.click(screen.getByRole('button', { name: '重新发送' }))
      const dialog = screen.getByRole('alertdialog', { name: '重新发送这批改动？' })
      expect(props.onAbandonPendingDelivery).not.toHaveBeenCalled()
      const text = dialog.textContent ?? ''
      fireEvent.click(within(dialog).getByRole('button', { name: '重新发送' }))
      expect(props.onAbandonPendingDelivery).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      expect(text).toContain('会再收到一次')
      expect(text).toContain('改动不会丢失')
      /* 不许出现「安全」「一键修复」这类抹平代价的措辞。 */
      expect(text).not.toMatch(/安全|一键修复|无副作用/)
    })
  })

  test('远程多选导出逐张同源下载并报告部分失败，文件名不接受 itemId 路径', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['ok']) })
      .mockResolvedValueOnce({ ok: false, status: 404, blob: async () => new Blob() })
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const results = await downloadRemotePhotos('item/evil', [0, 1])
    expect(results.map(x => x.ok)).toEqual([true, false])
    expect(results[0].filename).toBe('闪记-item_evil-01.jpg')
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      '/api/photos/item%2Fevil/0', '/api/photos/item%2Fevil/1',
    ])
  })
})
