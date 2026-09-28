/* 详情草稿的生命周期 —— M2/M4 + R1/R2
 *
 * 「失焦才写库」意味着关详情这个动作可能发生在焦点还在输入框里的时候——
 * 那时没有 blur，草稿也不能丢：卸载兜底必须把最后一版交出去。
 * 反过来，正在打字时外部数据回流，绝不能覆盖用户敲到一半的内容。
 *
 * R1 加的约束：**写失败不是丢字**——失败草稿按 `id:字段` 存档，
 * 回滚的旧值不许盖掉界面上的内容，重试成功或 Esc 放弃才清档。
 * R2 加的约束：Esc 是「取消」，不是「提交后再撤回」；
 * IME 组词中的 Enter 是选字键，不许触发提交。
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type { Item } from '../src/types'
import { DetailPane, type DraftStore } from '../src/components/DetailPane'
import type { ItemPatch } from '@core/domain/item.ts'

const base: Item = {
  id: 'd1', type: 'WORK_TASK', status: 'OPEN', text: '原标题',
  businessDate: '2026-08-29', createdBy: 'pc',
  createdAtMs: 1, updatedAtMs: 1, statusUpdatedAtMs: 1,
  photos: [], tags: [], timeline: [], steps: [],
}
const mk = (over: Partial<Item>): Item => ({ ...base, ...over })

const handlers = () => ({
  /* onPatch 现在是 Promise<boolean>：true=落库成功，false=失败回滚 */
  onPatch: vi.fn<(p: ItemPatch, l: string) => Promise<boolean>>()
    .mockResolvedValue(true),
  onToggle: vi.fn(), onStatus: vi.fn(),
  onToggleMyDay: vi.fn(), onDelete: vi.fn(), onOpenPhoto: vi.fn(), onClose: vi.fn(),
  /** 草稿存档——App 层持有；测试里每个用例各给一份，互不串 */
  drafts: new Map<string, string>() as DraftStore,
})

describe('详情草稿', () => {
  test('还在打字就关掉详情：卸载时把草稿交出去', () => {
    const h = handlers()
    const { unmount } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '改到一半' } })
    /* 没有 blur——直接整个卸载（切页/关详情） */
    unmount()
    expect(h.onPatch).toHaveBeenCalledWith({ text: '改到一半' }, '修改标题')
  })

  test('没动过的草稿卸载时不写库', () => {
    const h = handlers()
    const { unmount } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)         // 进去又出来都不算编辑——没改就不写
    unmount()
    expect(h.onPatch).not.toHaveBeenCalled()
  })

  test('编辑中外部回流不覆盖正在敲的字', () => {
    const h = handlers()
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '我敲的字' } })
    /* 广播回流了一个新版本——光标里还是用户自己的字 */
    rerender(<DetailPane item={mk({ text: '别人的更新', updatedAtMs: 2 })} {...h} />)
    expect((title as HTMLTextAreaElement).value).toBe('我敲的字')
  })

  test('换一条记录：草稿按 item.id 归零，不串到下一条', () => {
    const h = handlers()
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '给 d1 的草稿' } })
    rerender(<DetailPane item={mk({ id: 'd2', text: '另一条' })} {...h} />)
    /* d1 的草稿被卸载兜底交出去了，d2 看到的是自己的标题 */
    expect(h.onPatch).toHaveBeenCalledWith({ text: '给 d1 的草稿' }, '修改标题')
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('另一条')
  })

  test('关闭按钮叫 onClose', () => {
    const h = handlers()
    render(<DetailPane item={mk({})} {...h} />)
    fireEvent.click(screen.getByRole('button', { name: '关闭详情' }))
    expect(h.onClose).toHaveBeenCalledTimes(1)
  })
})

describe('失败草稿（R1）', () => {
  test('标题失焦写失败：内容留在框里等重试，不被回滚盖掉', async () => {
    const h = handlers()
    h.onPatch.mockResolvedValue(false)
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '写失败的新标题' } })
    fireEvent.blur(title)
    expect(h.onPatch).toHaveBeenCalledWith({ text: '写失败的新标题' }, '修改标题')

    /* 模拟乐观回滚：外部值被弹回原标题——框里必须还是用户敲的字 */
    await act(async () => { await Promise.resolve() })
    rerender(<DetailPane item={mk({ updatedAtMs: 2 })} {...h} />)
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('写失败的新标题')
    expect(h.drafts.get('d1:text')).toBe('写失败的新标题')
  })

  test('备注失焦写失败：草稿保留 + 「未保存」标记出现', async () => {
    const h = handlers()
    h.onPatch.mockResolvedValue(false)
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const note = screen.getByPlaceholderText('添加备注')
    fireEvent.focus(note)
    fireEvent.change(note, { target: { value: '失败的备注' } })
    fireEvent.blur(note)
    await act(async () => { await Promise.resolve() })
    rerender(<DetailPane item={mk({ updatedAtMs: 2 })} {...h} />)
    expect((screen.getByPlaceholderText('添加备注') as HTMLTextAreaElement).value)
      .toBe('失败的备注')
    expect(screen.getByText('未保存')).toBeInTheDocument()
  })

  test('失败草稿切走再切回：还在；重试成功才清档', async () => {
    const h = handlers()
    h.onPatch.mockResolvedValueOnce(false).mockResolvedValue(true)
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '待重试' } })
    fireEvent.blur(title)
    await act(async () => { await Promise.resolve() })

    /* A 的写失败了，切去 B：B 不许看见 A 的字 */
    rerender(<DetailPane item={mk({ id: 'd2', text: '另一条' })} {...h} />)
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('另一条')

    /* 切回 A：失败草稿自己回来 */
    rerender(<DetailPane item={mk({})} {...h} />)
    const again = screen.getByLabelText('标题')
    expect((again as HTMLTextAreaElement).value).toBe('待重试')

    /* 重试成功才清档 */
    fireEvent.focus(again)
    fireEvent.blur(again)
    await act(async () => { await Promise.resolve() })
    expect(h.onPatch).toHaveBeenLastCalledWith({ text: '待重试' }, '修改标题')
    expect(h.drafts.has('d1:text')).toBe(false)
  })

  test('延迟的 A 提交在 B 打开期间返回：不会写进 B', async () => {
    const h = handlers()
    let resolveA!: (v: boolean) => void
    h.onPatch.mockImplementationOnce(() => new Promise<boolean>(r => { resolveA = r }))
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: 'A 的标题' } })
    fireEvent.blur(title)

    /* A 的 patch 还在路上就切到 B——B 的输入框是自己的值 */
    rerender(<DetailPane item={mk({ id: 'd2', text: 'B 的标题' })} {...h} />)
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('B 的标题')

    /* A 的失败这时才回来——只影响 A 的存档，不许碰 B 的界面 */
    await act(async () => { resolveA(false) })
    rerender(<DetailPane item={mk({ id: 'd2', text: 'B 的标题' })} {...h} />)
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('B 的标题')
    expect(h.drafts.get('d1:text')).toBe('A 的标题')
    expect(h.drafts.has('d2:text')).toBe(false)
  })
})

describe('Esc 与 IME（R2）', () => {
  test('标题 Esc = 取消：不提交，内容弹回外部值，详情不收', () => {
    const h = handlers()
    render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '不想要了' } })
    fireEvent.keyDown(title, { key: 'Escape' })
    expect(h.onPatch).not.toHaveBeenCalled()
    expect((title as HTMLTextAreaElement).value).toBe('原标题')
    /* 详情还在——Esc 被输入框消费了，没有穿透 */
    expect(screen.getByLabelText('标题')).toBeInTheDocument()
  })

  test('Esc 连带放弃上次失败的草稿', async () => {
    const h = handlers()
    h.onPatch.mockResolvedValue(false)
    const { rerender } = render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题')
    fireEvent.focus(title)
    fireEvent.change(title, { target: { value: '失败稿' } })
    fireEvent.blur(title)
    await act(async () => { await Promise.resolve() })
    rerender(<DetailPane item={mk({ updatedAtMs: 2 })} {...h} />)
    expect(h.drafts.has('d1:text')).toBe(true)

    /* 明确放弃：草稿清掉，框里回外部值 */
    fireEvent.focus(screen.getByLabelText('标题'))
    fireEvent.keyDown(screen.getByLabelText('标题'), { key: 'Escape' })
    expect(h.drafts.has('d1:text')).toBe(false)
    expect((screen.getByLabelText('标题') as HTMLTextAreaElement).value).toBe('原标题')
  })

  test('备注 Esc 同样取消不提交', () => {
    const h = handlers()
    render(<DetailPane item={mk({ note: '旧备注' })} {...h} />)
    const note = screen.getByPlaceholderText('添加备注')
    fireEvent.focus(note)
    fireEvent.change(note, { target: { value: '敲到一半不想要' } })
    fireEvent.keyDown(note, { key: 'Escape' })
    expect(h.onPatch).not.toHaveBeenCalled()
    expect((note as HTMLTextAreaElement).value).toBe('旧备注')
  })

  test('组词中的 Enter 是选字：不提交、不丢焦点', () => {
    const h = handlers()
    render(<DetailPane item={mk({})} {...h} />)
    const title = screen.getByLabelText('标题') as HTMLTextAreaElement
    title.focus()   // fireEvent.focus 不移动真实焦点，这里要断言 activeElement
    fireEvent.change(title, { target: { value: '拼音还没选' } })
    /* isComposing / keyCode 229 两种标志都认 */
    fireEvent.keyDown(title, { key: 'Enter', isComposing: true })
    expect(h.onPatch).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(title)
    fireEvent.keyDown(title, { key: 'Enter', keyCode: 229 })
    expect(h.onPatch).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(title)
    /* 组词结束后的真 Enter 才提交 */
    fireEvent.keyDown(title, { key: 'Enter' })
    expect(h.onPatch).toHaveBeenCalledWith({ text: '拼音还没选' }, '修改标题')
  })

  test('步骤输入框组词 Enter 不新增步骤', () => {
    const h = handlers()
    render(<DetailPane item={mk({ steps: [] })} {...h} />)
    const step = screen.getByLabelText('添加步骤')
    fireEvent.change(step, { target: { value: '在组词' } })
    fireEvent.keyDown(step, { key: 'Enter', isComposing: true })
    expect(h.onPatch).not.toHaveBeenCalled()
    fireEvent.keyDown(step, { key: 'Enter' })
    expect(h.onPatch).toHaveBeenCalledWith(
      { steps: [expect.objectContaining({ text: '在组词' })] }, '添加步骤')
  })
})
