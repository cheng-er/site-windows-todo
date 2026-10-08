/* 设置页「AI」一节（P2 线 A）
 *
 * 守的是任务单 §4：分节结构、预设列表（DeepSeek 第一）、看图下拉只列
 * 探测过能看图的模型、照片没有开关、key 是密码框、视图里没有明文 key、
 * 「测试一下」逐模型探测、可取消、进度看得见、删除要确认。
 * stub client 只回视图——key 明文从一开始就不出主进程。
 */

import { act, fireEvent, render, within } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { declared, injectAppCss } from './css-cascade'
import { SettingsView } from '../src/components/SettingsView'
import { PRESETS } from '@core/ai/presets.ts'
import { humanizeProbeError, splitModels } from '../src/lib/ai-fail'
import type { AppClient } from '@core/client.ts'
import type { Capability } from '@core/ai/types.ts'
import type { AiConfigurePatch, AiSettingsView } from '@core/service/ai-gateway.ts'

const CAP = (over: Partial<Capability> = {}): Capability => ({
  ok: true, latencyMs: 800, structured: true, vision: false, stream: true,
  checkedAt: '2026-10-03T00:00:00.000Z', ...over,
})

const blankView = (): AiSettingsView => ({
  /* m12：总开关关掉时子项一律 disabled——要操作子控件的用例先把总开关打开，
   * 需要「关掉后」语义的用例再显式置回 false。 */
  enabled: true,
  encryptionAvailable: true,
  providers: [],
  routes: { fast: null, deep: null, vision: null },
  content: { title: true, steps: true, note: true, timeline: true },
})

interface Call { method: string; params?: unknown }
let calls: Call[] = []
let view: AiSettingsView
let probeQueue: { cap: Capability; wait?: Promise<void> }[]

const deferred = <T,>() => {
  let res!: (v: T) => void
  const p = new Promise<T>(r => { res = r })
  return { p, res }
}

/* 桩里的 configure 把 patch 落到 view 上，和 main 侧行为同口径 */
function applyPatch(patch: AiConfigurePatch): void {
  if (patch.enabled !== undefined) view.enabled = patch.enabled
  if (patch.addProvider) {
    const a = patch.addProvider
    const id = a.presetId ?? `custom-${view.providers.length + 1}`
    view.providers.push({
      id, presetId: a.presetId ?? null,
      name: a.name ?? '', format: a.format ?? 'openai', baseUrl: a.baseUrl ?? '',
      models: a.models ?? [],
      hasKey: !!a.key, keyTail: a.key ? a.key.slice(-4) : null, keyUndecryptable: false,
      capabilities: {},
    })
    if (view.providers.length === 1 && view.providers[0]!.models.length > 0) {
      for (const purpose of ['fast', 'deep', 'vision'] as const) {
        if (!view.routes[purpose]) view.routes[purpose] = { providerId: id, model: view.providers[0]!.models[0]! }
      }
    }
  }
  if (patch.updateProvider) {
    const p = view.providers.find(x => x.id === patch.updateProvider!.id)!
    Object.assign(p, patch.updateProvider)
  }
  if (patch.removeProvider !== undefined) {
    view.providers = view.providers.filter(x => x.id !== patch.removeProvider)
    for (const k of ['fast', 'deep', 'vision'] as const) {
      if (view.routes[k]?.providerId === patch.removeProvider) view.routes[k] = null
    }
  }
  if (patch.setKey) {
    const p = view.providers.find(x => x.id === patch.setKey!.id)!
    p.hasKey = patch.setKey.value !== ''
    p.keyTail = patch.setKey.value ? patch.setKey.value.slice(-4) : null
  }
  if (patch.routes) {
    for (const k of ['fast', 'deep', 'vision'] as const) {
      const r = patch.routes[k]
      if (r !== undefined) view.routes[k] = r
    }
  }
  if (patch.content) Object.assign(view.content, patch.content)
}

const client: AppClient = {
  request: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params })
    if (method === 'ai.settings') return structuredClone(view) as T
    throw new Error(method)
  },
  mutate: async <T,>(method: string, params?: unknown): Promise<T> => {
    calls.push({ method, params })
    /* 真实 RPC 每次回一份新 JSON——这里也回新对象，不然组件 setView 拿到同一引用不重渲 */
    if (method === 'ai.configure') { applyPatch(params as AiConfigurePatch); return structuredClone(view) as T }
    if (method === 'ai.probe') {
      const { providerId, model } = params as { providerId: string; model: string }
      const q = probeQueue.shift()!
      if (q?.wait) await q.wait
      const cap = q?.cap ?? CAP()
      const p = view.providers.find(x => x.id === providerId)!
      p.capabilities[model] = cap
      return cap as T
    }
    throw new Error(method)
  },
  subscribe: () => () => {},
  invalidate: () => {},
}

const props = () => ({
  theme: 'light' as const, onTheme: vi.fn(), sync: null, syncStatus: null,
  onSyncConfigure: vi.fn(), onSyncNow: vi.fn(), onExport: vi.fn(),
  templates: [], onTemplateApply: vi.fn(), onTemplateDelete: vi.fn(),
  remote: null, onRemoteConfigure: vi.fn(),
})

const section = (): HTMLElement => document.getElementById('set-ai')!
const mount = async (): Promise<void> => {
  render(<SettingsView {...props()} aiClient={client} />)
  await act(async () => {})
}
const withProvider = (): void => {
  view.providers.push({
    id: 'deepseek', presetId: 'deepseek', name: 'DeepSeek', format: 'openai',
    baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash'],
    hasKey: true, keyTail: '1234', keyUndecryptable: false, capabilities: {},
  })
}

beforeEach(() => {
  calls = []
  view = blankView()
  probeQueue = []
  vi.restoreAllMocks()
})

describe('分节与说明', () => {
  test('分节出现，说明与总开关在', async () => {
    view.enabled = false
    await mount()
    expect(within(section()).getByRole('heading', { name: 'AI' })).toBeInTheDocument()
    expect(section().textContent).toContain('不填 key 就完全不外发')
    expect(section().textContent).toContain('整批撤回')
    expect(within(section()).getByRole('switch', { name: '用 AI' })).toHaveAttribute('aria-checked', 'false')
  })

  test('总开关 → ai.configure {enabled:true}', async () => {
    view.enabled = false
    await mount()
    await act(async () => { fireEvent.click(within(section()).getByRole('switch', { name: '用 AI' })) })
    expect(calls.filter(c => c.method === 'ai.configure').map(c => c.params))
      .toEqual([{ enabled: true }])
    expect(within(section()).getByRole('switch', { name: '用 AI' })).toHaveAttribute('aria-checked', 'true')
  })

  test('远程页（没有本机通道）：只读说明，不给假开关', async () => {
    render(<SettingsView {...props()} />)
    await act(async () => {})
    expect(within(section()).getByText('只在本机窗口可调')).toBeInTheDocument()
    expect(within(section()).queryByRole('switch')).toBeNull()
  })
})

describe('接了哪几家', () => {
  test('服务商行：名称、格式、key 末 4 位、没测过的模型写「还没测试」', async () => {
    withProvider()
    await mount()
    const s = section()
    expect(s.textContent).toContain('DeepSeek')
    expect(s.textContent).toContain('OpenAI 兼容')
    expect(s.textContent).toContain('key 已填 …1234')
    expect(s.textContent).toContain('deepseek-flash')
    expect(s.textContent).toContain('还没测试')
    /* key 明文从头到尾没出过主进程 —— 视图对象里就没有 */
    expect(JSON.stringify(view)).not.toContain('sk-')
  })

  test('key 解不开的提示和「没填」不一样', async () => {
    withProvider()
    view.providers[0]!.hasKey = false
    view.providers[0]!.keyTail = null
    view.providers[0]!.keyUndecryptable = true
    await mount()
    expect(section().textContent).toContain('解不开了')
  })

  /* m-7：删除走应用自己的 ConfirmDialog，不是 window.confirm */
  test('删服务商要确认：它的 key 和测试记录一起删', async () => {
    withProvider()
    await mount()
    const nativeConfirm = vi.spyOn(window, 'confirm')
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '删除' })) })
    const dlg = document.querySelector('.dlg.confirm') as HTMLElement
    expect(dlg).not.toBeNull()
    expect(dlg.textContent).toContain('DeepSeek')
    await act(async () => { fireEvent.click(within(dlg).getByRole('button', { name: '取消' })) })
    expect(calls.filter(c => c.method === 'ai.configure')).toHaveLength(0)
    expect(document.querySelector('.dlg.confirm')).toBeNull()
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '删除' })) })
    await act(async () => {
      fireEvent.click(within(document.querySelector('.dlg.confirm') as HTMLElement)
        .getByRole('button', { name: '删除' }))
    })
    expect(nativeConfirm).not.toHaveBeenCalled()
    expect(calls.filter(c => c.method === 'ai.configure').map(c => c.params))
      .toEqual([{ removeProvider: 'deepseek' }])
  })

  /* m-7：清掉 key 也要先确认——清掉后只能重新输入 */
  test('清掉 key 也要确认', async () => {
    withProvider()
    await mount()
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '编辑' })) })
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '清掉 key' })) })
    const dlg = document.querySelector('.dlg.confirm') as HTMLElement
    expect(dlg).not.toBeNull()
    await act(async () => {
      fireEvent.click(within(dlg).getByRole('button', { name: '清掉 key' }))
    })
    expect(calls.filter(c => c.method === 'ai.configure').map(c => c.params))
      .toEqual([{ setKey: { id: 'deepseek', value: '' } }])
  })

  /* m-11：头像拉丁名取大写，中文名只取第一个字 */
  test('头像：拉丁名取大写字母，中文名只取第一个字', async () => {
    view.providers.push(
      { id: 'a', presetId: null, name: '假服务甲', format: 'openai', baseUrl: 'x', models: [], hasKey: false, keyTail: null, keyUndecryptable: false, capabilities: {} },
      { id: 'b', presetId: null, name: 'OpenRouter', format: 'openai', baseUrl: 'x', models: [], hasKey: false, keyTail: null, keyUndecryptable: false, capabilities: {} },
    )
    await mount()
    const badges = [...section().querySelectorAll('.ai-pv')].map(b => b.textContent)
    expect(badges).toEqual(['假', 'OR'])
  })

  /* m-10：加密暂时不可用时，「解不开」提示指向警示，不误导去重填 */
  test('系统加密用不了时，解不开的提示指向警示、不叫重填', async () => {
    withProvider()
    const p = view.providers[0]!
    p.hasKey = false; p.keyTail = null; p.keyUndecryptable = true
    view.encryptionAvailable = false
    await mount()
    const hint = section().textContent!
    expect(hint).toContain('加密用不了')
    expect(hint).not.toContain('重填')
  })
})

describe('添加一家', () => {
  /* 打开添加表单 + 点开预设 Pick 弹层 */
  const openAdd = async (): Promise<void> => {
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '添加一家' })) })
  }
  const presetButton = (): HTMLElement =>
    within(section()).getAllByRole('button').find(b => b.classList.contains('ai-pick'))!
  const openPresetPick = async (): Promise<HTMLElement> => {
    await act(async () => { fireEvent.click(presetButton()) })
    return document.querySelector('.popover .picker-list') as HTMLElement
  }

  test('预设全部列出，DeepSeek 排第一，自定义在最后', async () => {
    await mount()
    await openAdd()
    /* 不开弹层时按钮文案就是当前预设（DeepSeek 默认选中、带 chev 箭头） */
    expect(presetButton().textContent).toContain('DeepSeek')
    const list = await openPresetPick()
    const items = [...list.querySelectorAll('button')].map(b => b.textContent)
    expect(items).toHaveLength(PRESETS.length + 1)
    expect(items[0]).toBe('DeepSeek✓')
    expect(items[items.length - 1]).toBe('自定义')
    for (const p of PRESETS.slice(1)) expect(items).toContain(p.name)
    /* 不用原生 select：整个分节里一个都没有 */
    expect(section().querySelectorAll('select')).toHaveLength(0)
  })

  test('弹层 Esc 关闭、焦点还给按钮', async () => {
    await mount()
    await openAdd()
    const btn = presetButton()
    /* jsdom 的 click 不像浏览器那样自动聚焦——真实场景按钮已是焦点，这里补上 */
    btn.focus()
    await openPresetPick()
    expect(document.querySelector('.popover')).not.toBeNull()
    await act(async () => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(document.querySelector('.popover')).toBeNull()
    expect(document.activeElement).toBe(btn)
  })

  test('key 输入框是密码框', async () => {
    await mount()
    await openAdd()
    const pwd = section().querySelectorAll('input[type="password"]')
    expect(pwd.length).toBe(1)
  })

  /* I-2：包按钮/分段的字段不再是 <label>——点标题文字不会误触里面的控件 */
  test('「格式」「预设」的标题不是 label：点它不切格式、不开选单', async () => {
    await mount()
    await openAdd()
    const list = await openPresetPick()
    await act(async () => {
      fireEvent.click([...list.querySelectorAll('button')].find(b => b.textContent === '自定义')!)
    })
    const seg = within(section()).getByRole('group', { name: '格式' })
    await act(async () => { fireEvent.click(within(seg).getByRole('button', { name: 'Claude' })) })
    /* 点「格式」两个字：label 时代会把第一个按钮再点一次，切回 OpenAI 兼容 */
    await act(async () => { fireEvent.click(within(section()).getByText('格式')) })
    expect(within(seg).getByRole('button', { name: 'Claude' })).toHaveAttribute('aria-pressed', 'true')
    /* 点「预设」两个字也不该弹出选单 */
    await act(async () => { fireEvent.click(within(section()).getByText('预设')) })
    expect(document.querySelector('.popover')).toBeNull()
  })

  test('自定义家：名称必填，格式分段，提交 addProvider patch', async () => {
    await mount()
    await openAdd()
    const list = await openPresetPick()
    await act(async () => {
      fireEvent.click([...list.querySelectorAll('button')].find(b => b.textContent === '自定义')!)
    })
    /* 自定义后格式变成分段（两个按钮），不是下拉 */
    const seg = within(section()).getByRole('group', { name: '格式' })
    await act(async () => { fireEvent.click(within(seg).getByRole('button', { name: 'Claude' })) })
    const add = within(section()).getByRole('button', { name: '添加' })
    expect(add).toBeDisabled()                                    // 名称空着不给加
    const inputs = section().querySelectorAll<HTMLInputElement>('.ai-form input.set-input')
    await act(async () => {
      fireEvent.change(inputs[0]!, { target: { value: '自己的服务' } })   // 名称
      fireEvent.change(inputs[1]!, { target: { value: 'http://127.0.0.1:9/v1' } })  // 地址
      fireEvent.change(inputs[2]!, { target: { value: 'm1, m2，m3' } })  // 中英文逗号都认
      fireEvent.change(inputs[3]!, { target: { value: 'sk-secret-5678' } }) // key
    })
    /* 模型名输入下有固定提示行 */
    expect(section().textContent).toContain('多个模型用空格或逗号分开')
    await act(async () => { fireEvent.click(add) })
    const sent = calls.filter(c => c.method === 'ai.configure').map(c => c.params)
    expect(sent).toEqual([{
      addProvider: {
        presetId: null, name: '自己的服务', format: 'anthropic',
        baseUrl: 'http://127.0.0.1:9/v1', models: ['m1', 'm2', 'm3'], key: 'sk-secret-5678',
      },
    }])
    /* 添加成功后表单收起——连点「添加」加不出两家 */
    expect(section().querySelector('.ai-form')).toBeNull()
    /* 再打开是干净的（预设回 DeepSeek，不是刚才填的自定义值） */
    await openAdd()
    const inputs2 = section().querySelectorAll<HTMLInputElement>('.ai-form input.set-input')
    expect(inputs2[0]!.value).toBe('DeepSeek')
    expect((inputs2[inputs2.length - 1] as HTMLInputElement).value).toBe('')
  })
})

describe('各用途用哪个模型', () => {
  const withCaps = (): void => {
    withProvider()
    view.providers[0]!.models = ['m-vis', 'm-text']
    view.providers[0]!.capabilities = {
      'm-vis': CAP({ vision: true }),
      'm-text': CAP({ vision: false }),
    }
  }

  const pickOption = async (name: string): Promise<void> => {
    const list = document.querySelector('.popover .picker-list')!
    await act(async () => {
      fireEvent.click([...list.querySelectorAll('button')].find(b => b.textContent?.includes(name))!)
    })
  }

  test('看图的只列探测过能看图的模型', async () => {
    withCaps()
    await mount()
    const vision = within(section()).getByRole('button', { name: '看图的用途模型' })
    await act(async () => { fireEvent.click(vision) })
    const items = [...document.querySelectorAll('.popover .picker-list button')].map(b => b.textContent)
    expect(items).toEqual(['（不选）✓', 'DeepSeek · m-vis'])
    /* m-8：picker-list 不冒充 listbox（里面是 aria-pressed 按钮） */
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  /* m-4：已选但不在可选项里的两种写法——没测过 ≠ 测过不能看图 */
  test('已选的模型没测过：标「还没测试」，不是「不能看图」', async () => {
    withProvider()
    view.routes.vision = { providerId: 'deepseek', model: 'deepseek-flash' }
    await mount()
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: '看图的用途模型' }))
    })
    const items = [...document.querySelectorAll('.popover .picker-list button')].map(b => b.textContent)
    expect(items[1]).toBe('DeepSeek · deepseek-flash（已选，还没测试）✓')
  })

  test('已选的模型测过不能看图：标「探测说不能看图」', async () => {
    withProvider()
    view.providers[0]!.capabilities = { 'deepseek-flash': CAP({ vision: false }) }
    view.routes.vision = { providerId: 'deepseek', model: 'deepseek-flash' }
    await mount()
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: '看图的用途模型' }))
    })
    const items = [...document.querySelectorAll('.popover .picker-list button')].map(b => b.textContent)
    expect(items[1]).toBe('DeepSeek · deepseek-flash（已选，但探测说不能看图）✓')
  })

  test('一个能看图的都没有 → 写「没有能看图的模型」，不给空弹层', async () => {
    withProvider()
    view.providers[0]!.capabilities = { 'deepseek-flash': CAP({ vision: false }) }
    await mount()
    expect(section().textContent).toContain('没有能看图的模型')
    expect(within(section()).queryByRole('button', { name: '看图的用途模型' })).toBeNull()
  })

  test('选快的用途 → routes patch；清空 → null', async () => {
    withCaps()
    await mount()
    /* m-8：三个路由按钮都有 aria-label，读屏不靠当前值猜 */
    const fast = within(section()).getByRole('button', { name: '快的用途模型' })
    expect(within(section()).getByRole('button', { name: '深的用途模型' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(fast) })
    await pickOption('DeepSeek · m-text')
    expect(calls.filter(c => c.method === 'ai.configure').map(c => c.params))
      .toEqual([{ routes: { fast: { providerId: 'deepseek', model: 'm-text' } } }])
    await act(async () => { fireEvent.click(fast) })
    await pickOption('（不选）')
    expect(calls.filter(c => c.method === 'ai.configure').map(c => c.params)[1])
      .toEqual({ routes: { fast: null } })
  })
})

describe('能发出去的内容', () => {
  test('四个开关、照片一行固定「一律不发」且没有开关', async () => {
    await mount()
    const s = within(section())
    for (const name of ['事项标题', '步骤', '备注', '时间线']) {
      expect(s.getByRole('switch', { name })).toHaveAttribute('aria-checked', 'true')
    }
    const photoRow = s.getByText('一律不发').closest('.set-row')! as HTMLElement
    expect(photoRow.textContent).toContain('照片')
    expect(within(photoRow).queryByRole('switch')).toBeNull()
    await act(async () => { fireEvent.click(s.getByRole('switch', { name: '备注' })) })
    expect(calls.filter(c => c.method === 'ai.configure').map(c => c.params))
      .toEqual([{ content: { note: false } }])
  })
})

describe('测试一下', () => {
  test('逐个模型探测，结论就地更新；失败写人话 + 灰字原文', async () => {
    withProvider()
    view.providers[0]!.models = ['m1', 'm2']
    probeQueue = [
      { cap: CAP({ vision: true }) },
      { cap: CAP({ ok: false, latencyMs: null, error: '网络错误：fetch failed / ECONNREFUSED' }) },
    ]
    await mount()
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    })
    const probeCalls = calls.filter(c => c.method === 'ai.probe')
    expect(probeCalls.map(c => c.params)).toEqual([
      { providerId: 'deepseek', model: 'm1' },
      { providerId: 'deepseek', model: 'm2' },
    ])
    const s = section().textContent!
    expect(s).toContain('能看图')
    expect(s).toContain('连不上：地址不对或网络没通')
    /* 原始技术信息还在，缩成灰字跟着 */
    const raw = section().querySelector('.ai-raw')
    expect(raw?.textContent).toBe('网络错误：fetch failed / ECONNREFUSED')
  })

  /* I-1：代次号取消——点「取消」立刻解除忙碌，不等挂着的探测回来 */
  test('取消立刻生效：忙碌马上消失、按钮马上回来，回来的结果丢弃', async () => {
    withProvider()
    view.providers[0]!.models = ['m1', 'm2']
    const d1 = deferred<void>()
    probeQueue = [{ cap: CAP({ vision: true }), wait: d1.p }]
    await mount()
    fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    await act(async () => {})
    expect(section().textContent).toContain('正在测试 1/2')
    /* 点取消——不等挂着的探测回来（服务端不理会时最长 60 秒） */
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '取消' })) })
    expect(section().textContent).not.toContain('正在测试')
    expect(within(section()).getByRole('button', { name: '测试一下' })).toBeEnabled()
    /* 挂着的探测这时候才回来：结果丢弃，行不刷新，m2 也不再发 */
    await act(async () => { d1.res(); await d1.p })
    await act(async () => {})
    expect(calls.filter(c => c.method === 'ai.probe')).toHaveLength(1)
    expect(section().textContent).toContain('还没测试')
  })

  /* m-1：探测进行中锁这家的编辑/删除；这家被删了（别处的操作）循环就停 */
  test('测试中这家不能编辑、删除；家没了循环停下', async () => {
    withProvider()
    view.providers[0]!.models = ['m1', 'm2']
    view.providers.push({
      id: 'other', presetId: null, name: '别家', format: 'openai', baseUrl: 'x',
      models: ['n1'], hasKey: false, keyTail: null, keyUndecryptable: false, capabilities: {},
    })
    const d1 = deferred<void>()
    probeQueue = [{ cap: CAP(), wait: d1.p }]
    await mount()
    const row = (): HTMLElement =>
      [...section().querySelectorAll('.ai-prov')].find(r => r.textContent!.includes('DeepSeek'))! as HTMLElement
    fireEvent.click(within(row()).getByRole('button', { name: '测试一下' }))
    await act(async () => {})
    expect(section().textContent).toContain('正在测试 1/2')
    /* 探测中的这行：编辑、删除锁住；别家的不受影响 */
    expect(within(row()).getByRole('button', { name: '编辑' })).toBeDisabled()
    expect(within(row()).getByRole('button', { name: '删除' })).toBeDisabled()
    const otherRow = [...section().querySelectorAll('.ai-prov')].find(r => r.textContent!.includes('别家'))! as HTMLElement
    expect(within(otherRow).getByRole('button', { name: '编辑' })).toBeEnabled()
    /* 家在别处被删（视图里没了）：挂着的探测回来后不再探测下一个 */
    applyPatch({ removeProvider: 'deepseek' })
    await act(async () => { fireEvent.click(within(section()).getByRole('switch', { name: '备注' })) })
    await act(async () => { d1.res(); await d1.p })
    await act(async () => {})
    expect(calls.filter(c => c.method === 'ai.probe')).toHaveLength(1)
    expect(section().querySelector('[role="alert"]')).toBeNull()
  })
})

describe('失败文案映射（humanizeProbeError）', () => {
  const h = humanizeProbeError
  test('按类别出人话，原文留作灰字', () => {
    expect(h('网络错误：fetch failed / ECONNREFUSED')).toEqual({ text: '连不上：地址不对或网络没通', raw: '网络错误：fetch failed / ECONNREFUSED' })
    expect(h('网络错误：getaddrinfo ENOTFOUND api.x.com')).toEqual({ text: '连不上：地址不对或网络没通', raw: '网络错误：getaddrinfo ENOTFOUND api.x.com' })
    expect(h('请求超时（30000ms）')).toEqual({ text: '超时：等了 30 秒没回应', raw: '请求超时（30000ms）' })
    expect(h('请求超时（6000ms）')).toEqual({ text: '超时：等了 6 秒没回应', raw: '请求超时（6000ms）' })
    expect(h('HTTP 401：{"error":"invalid key"}')).toEqual({ text: 'key 不对或没权限', raw: 'HTTP 401：{"error":"invalid key"}' })
    expect(h('HTTP 403：forbidden')).toEqual({ text: 'key 不对或没权限', raw: 'HTTP 403：forbidden' })
    expect(h('HTTP 404：Not Found')).toEqual({ text: '地址或模型名不对', raw: 'HTTP 404：Not Found' })
    expect(h('HTTP 429：rate limit')).toEqual({ text: '请求太频繁或额度用完', raw: 'HTTP 429：rate limit' })
    expect(h('HTTP 500：internal error')).toEqual({ text: '服务报错（HTTP 500）', raw: 'HTTP 500：internal error' })
    /* m-3：响应格式认不出 / 流式事件格式不对 → 回复格式不对；
     * HTTP 200 不是报错，4xx/5xx 才算「服务报错」 */
    expect(h('HTTP 200：响应格式认不出：<html>…</html>')).toEqual({ text: '回复格式不对', raw: 'HTTP 200：响应格式认不出：<html>…</html>' })
    expect(h('HTTP 200：流式事件格式不对：oops')).toEqual({ text: '回复格式不对', raw: 'HTTP 200：流式事件格式不对：oops' })
    expect(h('HTTP 400：响应格式认不出：xyz')).toEqual({ text: '回复格式不对', raw: 'HTTP 400：响应格式认不出：xyz' })
    expect(h('回的结构不合格')).toEqual({ text: '回复格式不对', raw: '回的结构不合格' })
  })
  test('配置类问题本身是人话，直接用原文、不再出灰字', () => {
    expect(h('DeepSeek 没有填 key')).toEqual({ text: 'DeepSeek 没有填 key', raw: null })
    expect(h('找不到服务商 abc')).toEqual({ text: '找不到服务商 abc', raw: null })
  })
  test('认不出来的兜底', () => {
    expect(h('已取消')).toEqual({ text: '测试失败', raw: '已取消' })
    expect(h(undefined)).toEqual({ text: '测试失败', raw: null })
    expect(h('')).toEqual({ text: '测试失败', raw: null })
  })
})

/* ── 复核 r2（P2 线 D1 顺手修的线 A 遗留）───────────────────── */
describe('复核 r2', () => {
  /* r2-1：这家正在测试时，编辑表单里的「保存」「清掉 key」禁用——
   * 不然测试中途改模型名/清 key，回来的结论和表单对不上 */
  test('r2-1：探测进行中，编辑表单的「保存」「清掉 key」禁用', async () => {
    withProvider()
    const d1 = deferred<void>()
    probeQueue = [{ cap: CAP(), wait: d1.p }]
    await mount()
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '编辑' })) })
    const save = within(section()).getByRole('button', { name: '保存' })
    const clear = within(section()).getByRole('button', { name: '清掉 key' })
    expect(save).toBeEnabled()
    expect(clear).toBeEnabled()
    fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    await act(async () => {})
    expect(within(section()).getByRole('button', { name: '保存' })).toBeDisabled()
    expect(within(section()).getByRole('button', { name: '清掉 key' })).toBeDisabled()
    await act(async () => { d1.res(); await d1.p })
    await act(async () => {})
    expect(within(section()).getByRole('button', { name: '保存' })).toBeEnabled()
  })

  /* r2-2：测过但失败 ≠ 没测过——标「上次测试没通过」，不标「还没测试」 */
  test('r2-2：已选模型上次测试失败 → 「上次测试没通过」', async () => {
    withProvider()
    view.providers[0]!.capabilities = {
      'deepseek-flash': CAP({ ok: false, latencyMs: null, error: 'HTTP 500：internal error' }),
    }
    view.routes.vision = { providerId: 'deepseek', model: 'deepseek-flash' }
    await mount()
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: '看图的用途模型' }))
    })
    const items = [...document.querySelectorAll('.popover .picker-list button')].map(b => b.textContent)
    expect(items[1]).toBe('DeepSeek · deepseek-flash（已选，上次测试没通过）✓')
  })

  /* r2-3 · I-1 补锁：取消后紧跟新一轮——旧结果不清新忙碌、也不写行 */
  test('r2-3a：取消后立刻新测试，旧结果回来不清掉新的忙碌', async () => {
    withProvider()
    view.providers[0]!.models = ['m1']
    const d1 = deferred<void>()
    probeQueue = [{ cap: CAP({ vision: true }), wait: d1.p }]
    await mount()
    fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    await act(async () => {})
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '取消' })) })
    const d2 = deferred<void>()
    probeQueue = [{ cap: CAP({ vision: false }), wait: d2.p }]
    fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    await act(async () => {})
    expect(section().textContent).toContain('正在测试 1/1')
    /* 旧探测这时候才回来：结果丢弃（vision:true 的结论没写上），新一轮照常忙碌 */
    await act(async () => { d1.res(); await d1.p })
    await act(async () => {})
    const mrow = [...section().querySelectorAll('.ai-model')].find(r => r.textContent!.includes('m1'))!
    expect(mrow.textContent).toContain('正在测试')
    expect(mrow.textContent).not.toContain('正常')
    /* 新一轮回来：正常写完、正常收工 */
    await act(async () => { d2.res(); await d2.p })
    await act(async () => {})
    expect(section().textContent).not.toContain('正在测试')
    expect(section().textContent).toContain('不能看图')
    expect(calls.filter(c => c.method === 'ai.probe')).toHaveLength(2)
  })

  /* r2-3 · I-1 补锁：新的先回、旧的后回——旧结果不许盖掉新结论 */
  test('r2-3b：新结果先写完，迟到的旧结果不盖行', async () => {
    withProvider()
    view.providers[0]!.models = ['m1']
    const d1 = deferred<void>()
    probeQueue = [{ cap: CAP({ vision: true }), wait: d1.p }]
    await mount()
    fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    await act(async () => {})
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '取消' })) })
    probeQueue = [{ cap: CAP({ vision: false }) }]
    await act(async () => {
      fireEvent.click(within(section()).getByRole('button', { name: '测试一下' }))
    })
    expect(section().textContent).toContain('不能看图')
    /* 旧探测迟到：行上的新结论不动，也没有残留忙碌 */
    await act(async () => { d1.res(); await d1.p })
    await act(async () => {})
    expect(section().textContent).toContain('不能看图')
    expect(section().textContent).not.toContain('正在测试')
  })

  /* r2-4：预设选择器得有名字 */
  test('r2-4：「预设」按钮有 aria-label', async () => {
    await mount()
    await act(async () => { fireEvent.click(within(section()).getByRole('button', { name: '添加一家' })) })
    const btn = within(section()).getAllByRole('button').find(b => b.classList.contains('ai-pick'))!
    expect(btn).toHaveAttribute('aria-label', '预设')
  })

  /* r2-5：确认删除后焦点回「添加一家」，不掉回 body */
  test('r2-5：删掉服务商后，焦点落回「添加一家」按钮', async () => {
    withProvider()
    view.providers.push({
      id: 'other', presetId: null, name: '别家', format: 'openai', baseUrl: 'x',
      models: ['n1'], hasKey: false, keyTail: null, keyUndecryptable: false, capabilities: {},
    })
    await mount()
    const addBtn = within(section()).getByRole('button', { name: '添加一家' })
    const row = [...section().querySelectorAll('.ai-prov')].find(r => r.textContent!.includes('DeepSeek'))! as HTMLElement
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: '删除' })) })
    await act(async () => {
      fireEvent.click(within(document.querySelector('.dlg.confirm') as HTMLElement)
        .getByRole('button', { name: '删除' }))
    })
    await act(async () => { await new Promise(r => setTimeout(r, 30)) })
    expect(section().textContent).not.toContain('DeepSeek')
    expect(document.activeElement).toBe(addBtn)
  })

  /* r2-6/7：样式断言走注入真样式表后的层叠求值（jsdom 不算样式）
   * 1.4.3 m12：balance + nowrap 凑出来的断点看着像硬换行——撤了，没有 .nb */
  test('r2-6：「格式」分段收窄到按钮宽度；说明文字交给自动折行（m12）', async () => {
    const remove = injectAppCss()
    try {
      withProvider()
      await mount()
      const note = section().querySelector('.ai-note')
      expect(note?.querySelector('.nb')).toBeNull()
      for (const p of note?.querySelectorAll('p') ?? []) {
        expect(declared(p, 'text-wrap')).toBe('pretty')
      }
      /* r2-6：编辑表单里的 .segment 不铺满整列 */
      const row = [...section().querySelectorAll('.ai-prov')].find(r => r.textContent!.includes('DeepSeek'))! as HTMLElement
      await act(async () => { fireEvent.click(within(row).getByRole('button', { name: '编辑' })) })
      const seg = section().querySelector('.ai-fld > .segment')!
      expect(declared(seg, 'justify-self')).toBe('start')
    } finally {
      remove()
    }
  })
})

/* ── m12：总开关关掉时，子项一律 disabled 并置灰 ── */
describe('总开关关闭（m12）', () => {
  test('关掉后：服务商操作、添加、路由下拉、内容开关全部 disabled', async () => {
    withProvider()
    /* 给个能看图的探测结论——不然「看图的」渲染成静态文本，没有可断言的按钮 */
    view.providers[0]!.capabilities = { 'deepseek-flash': CAP({ vision: true }) }
    view.enabled = false
    await mount()
    const s = within(section())
    /* 服务商行 */
    expect(s.getByRole('button', { name: '测试一下' })).toBeDisabled()
    expect(s.getByRole('button', { name: '编辑' })).toBeDisabled()
    expect(s.getByRole('button', { name: '删除' })).toBeDisabled()
    /* 添加一家 */
    expect(s.getByRole('button', { name: '添加一家' })).toBeDisabled()
    /* 三个路由下拉 */
    for (const name of ['快的用途模型', '深的用途模型', '看图的用途模型']) {
      expect(s.getByRole('button', { name })).toBeDisabled()
    }
    /* 能发出去的内容四个子开关 */
    for (const name of ['事项标题', '步骤', '备注', '时间线']) {
      expect(s.getByRole('switch', { name })).toBeDisabled()
    }
    /* 总开关本身不受影响——得能再开回来 */
    expect(s.getByRole('switch', { name: '用 AI' })).toBeEnabled()
  })

  test('子控件点不动：点 disabled 的开关不发 configure', async () => {
    view.enabled = false
    await mount()
    fireEvent.click(within(section()).getByRole('switch', { name: '备注' }))
    fireEvent.click(within(section()).getByRole('button', { name: '添加一家' }))
    expect(calls.filter(c => c.method === 'ai.configure')).toHaveLength(0)
    expect(section().querySelector('.ai-form')).toBeNull()
  })

  test('总开关开着时子控件照常可用（别把禁用写死）', async () => {
    withProvider()
    await mount()
    const s = within(section())
    expect(s.getByRole('button', { name: '添加一家' })).toBeEnabled()
    expect(s.getByRole('button', { name: '编辑' })).toBeEnabled()
    expect(s.getByRole('switch', { name: '备注' })).toBeEnabled()
    expect(s.getByRole('button', { name: '快的用途模型' })).toBeEnabled()
  })
})

describe('模型名解析（splitModels）', () => {
  test('空格、中英文逗号、顿号、换行都认', () => {
    expect(splitModels('m1 m2')).toEqual(['m1', 'm2'])
    expect(splitModels('m1,m2')).toEqual(['m1', 'm2'])
    expect(splitModels('m1，m2')).toEqual(['m1', 'm2'])
    expect(splitModels('m1、m2')).toEqual(['m1', 'm2'])
    expect(splitModels('m1\nm2  m3')).toEqual(['m1', 'm2', 'm3'])
    expect(splitModels('  m1 ,， m2 、m3\n m4 ')).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(splitModels('')).toEqual([])
  })
})
