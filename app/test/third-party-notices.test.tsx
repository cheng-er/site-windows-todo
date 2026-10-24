/* 「关于」第三方声明入口（1.7 W4）
 *
 * 四个验收点：按钮打开对话框、读取成功显示全文、读取失败显示固定提示、
 * Esc 关闭并把焦点还给按钮。fetch 一律打桩，不碰真实文件与网络。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { StatusSection } from '../src/components/settings/StatusSection'
import { escDepth } from '../src/lib/esc-stack'

const NOTICE_TEXT = [
  '闪记使用了以下开源软件。',
  '',
  '名称：react',
  '版本：19.2.8',
  '许可证：MIT',
  '',
].join('\n')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(escDepth()).toBe(0)
})

function openNotices(): HTMLElement {
  const opener = screen.getByRole('button', { name: '第三方声明' })
  opener.focus()
  fireEvent.click(opener)
  return opener
}

describe('设置「关于」的第三方声明', () => {
  test('版本行旁边有按钮，点开对话框后读取并显示声明全文', async () => {
    const fetchMock = vi.fn(async () => new Response(NOTICE_TEXT, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    render(<StatusSection syncStatus={null} />)

    expect(screen.getByText('闪记')).toBeInTheDocument()
    const opener = openNotices()
    const dialog = await screen.findByRole('dialog', { name: '第三方声明' })
    expect(opener).toBeInTheDocument()

    await waitFor(() => expect(dialog).toHaveTextContent('版本：19.2.8'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith('./third-party-notices.txt')
    const pre = dialog.querySelector('pre.notices-text')
    expect(pre).not.toBeNull()
    expect(pre).toHaveTextContent('闪记使用了以下开源软件。')
    expect(pre).toHaveTextContent('名称：react')
  })

  test('读取失败（开发版没生成）显示固定提示，不显示空内容区', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ENOENT') }))
    render(<StatusSection syncStatus={null} />)

    openNotices()
    expect(await screen.findByText('开发版未生成第三方声明，正式版构建时生成')).toBeInTheDocument()
    expect(document.querySelector('.notices-text')).toBeNull()
    expect(warn).toHaveBeenCalled()
  })

  test('Esc 关闭，按 Esc 后焦点回到「第三方声明」按钮', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(NOTICE_TEXT, { status: 200 })))
    render(<StatusSection syncStatus={null} />)

    const opener = openNotices()
    await screen.findByRole('dialog', { name: '第三方声明' })
    expect(escDepth()).toBe(1)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
    expect(escDepth()).toBe(0)
  })
})
