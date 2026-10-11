/* 设置 → AI（P2 线 A）
 *
 * 结构照 v3 稿那一屏：说明＋总开关 → AI 服务列表 → 添加服务 →
 * 各用途用哪个模型 → 可发送给 AI 的内容 → 固定说明。
 * 样式一律用 v4 令牌和设置页已有组件；紫色（--ai）只给这节的小徽章和导航图标。
 *
 * key 不出主进程：这里只见 hasKey / 末 4 位 / 「解不开」标记，
 * 填 key 的框是密码框，提交后本地立刻清空。
 *
 * 「测试一下」把这家的每个模型挨个探测一遍（main 的 ai.probe），
 * 结论就地写在那行上；进行中显示「正在测试 i/n」、可取消——
 * 已发出的那次照常记进设置（真实结论），只是界面不再刷新这一行。
 *
 * RPC 只有三条 local-only 方法；这里**没有**「随便发提示词」的通道。 */

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { ClientError, type AppClient } from '@core/client.ts'
import { PRESETS } from '@core/ai/presets.ts'
import type { ApiFormat, Capability, ModelRef, Purpose } from '@core/ai/types.ts'
import type { AiConfigurePatch, AiProviderView, AiSettingsView } from '@core/service/ai-gateway.ts'
import { humanizeProbeError, splitModels } from '../lib/ai-fail'
import { rpcErrorText } from '../lib/errors'
import { Row, Toggle } from './settings-ui'
import { ConfirmDialog, Popover } from './Popover'
import { Icon } from './icons'

const FORMAT_LABEL: Record<ApiFormat, string> = { openai: 'OpenAI 兼容', anthropic: 'Claude' }

/** 头像里的缩写：拉丁名取大写字母（DeepSeek→DS、OpenRouter→OR），其余只取第一个字 */
const initials = (name: string): string => {
  const caps = name.replace(/[^A-Z]/g, '')
  return caps.length > 0 ? caps.slice(0, 2) : [...name].slice(0, 1).join('')
}

/* 模型结论行只展示分类中文，原始诊断由文案助手记日志。 */
const capText = (cap: Capability | undefined): ReactNode => {
  if (!cap) return '还没测试'
  if (!cap.ok) {
    const h = humanizeProbeError(cap.error)
    return h.text
  }
  const ms = cap.latencyMs === null ? '' : ` · ${(cap.latencyMs / 1000).toFixed(1)} 秒`
  return `正常 · ${cap.structured ? '能' : '不能'}按固定格式输出 · ${cap.vision ? '支持识图' : '不支持识图'}${ms}`
}

/* ── Pick：软件里没有原生 <select> 的先例，统一按钮 + Popover + picker-list。
 * 打开/关闭、Esc、焦点归还全由 Popover 管，和日期/重复选择器同一路。 */
function Pick({ options, selKey, placeholder, onPick, disabled, ariaLabel, width = 240, alignEnd = false, block = false }: {
  options: { key: string; label: ReactNode }[]
  /** 当前选中项的 key；'' 也作合法键（「（不选）」）。 */
  selKey: string | null
  placeholder: string
  onPick: (key: string) => void
  disabled?: boolean
  ariaLabel?: string
  width?: number
  /** 弹层右缘对齐按钮右缘——行右侧的紧凑选择器用它不伸出对话框 */
  alignEnd?: boolean
  /** 占满所在列、外观照输入框——表单里的预设选择器用 */
  block?: boolean
}) {
  const [rect, setRect] = useState<HTMLButtonElement | null>(null)
  const cur = options.find(o => o.key === selKey)
  return (
    <Fragment>
      <button type="button" className={`btn ai-pick${block ? ' ai-pick-block' : ''}`} disabled={disabled}
        aria-haspopup="dialog" aria-expanded={rect !== null} aria-label={ariaLabel}
        onClick={e => { const button = e.currentTarget; setRect(prev => prev ? null : button) }}>
        <span className="ai-pick-v">{cur ? cur.label : placeholder}</span>
        <Icon name="chevD" size="xs" />
      </button>
      {rect && (
        <Popover anchor={rect} width={width} alignEnd={alignEnd} onClose={() => setRect(null)}>
          <div className="picker-list">
            {options.map(o => (
              <button type="button" key={o.key} aria-pressed={o.key === selKey}
                onClick={() => { onPick(o.key); setRect(null) }}>
                <span>{o.label}</span>
                {o.key === selKey && <span className="tick">✓</span>}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </Fragment>
  )
}

/** 两个选项用分段（同「主题」），不开弹层 */
const FormatSeg = ({ value, onChange, disabled }: { value: ApiFormat; onChange: (f: ApiFormat) => void; disabled?: boolean }) => (
  <span className="segment" role="group" aria-label="格式">
    <button type="button" aria-pressed={value === 'openai'} disabled={disabled} onClick={() => onChange('openai')}>OpenAI 兼容</button>
    <button type="button" aria-pressed={value === 'anthropic'} disabled={disabled} onClick={() => onChange('anthropic')}>Claude</button>
  </span>
)

/* 路由与下拉共用的键：providerId 不含空格，空格当分隔安全 */
const routeKey = (r: ModelRef): string => `${r.providerId} ${r.model}`

const SCOPES = [
  ['title', '事项标题'], ['steps', '步骤'], ['note', '备注'], ['timeline', '时间线'],
] as const

export function AiSection({ client }: { client: AppClient | null }) {
  const [view, setView] = useState<AiSettingsView | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [probing, setProbing] = useState<{ id: string; i: number; n: number } | null>(null)
  const [confirming, setConfirming] = useState<{ title: string; body?: string; confirmText: string; run: () => void } | null>(null)
  /* 探测代次号：点「取消」立刻 +1——旧探测的结果回来直接丢弃，
   * finally 也只在自己那代才清忙碌，不会误清下一轮（I-1）。 */
  const probeGen = useRef(0)
  /* view 的 ref 镜像：探测循环是 async，读最新视图不能只靠闭包里的 state */
  const viewRef = useRef<AiSettingsView | null>(null)
  useEffect(() => { viewRef.current = view }, [view])
  /* r2-5：确认删除/清 key 后，触发按钮随行/随表单消失，焦点会掉回 body。
   * 落点选这一组里最稳的控件：删除回「添加一家」，清 key 回「保存」。 */
  const addAnchorRef = useRef<HTMLButtonElement>(null)
  const saveBtnRef = useRef<HTMLButtonElement>(null)

  /* 添加表单 */
  const [addPreset, setAddPreset] = useState<string>(PRESETS[0]!.id)
  const [addName, setAddName] = useState('')
  const [addFormat, setAddFormat] = useState<ApiFormat>('openai')
  const [addUrl, setAddUrl] = useState('')
  const [addModels, setAddModels] = useState('')
  const [addKey, setAddKey] = useState('')

  /* 编辑表单（当前 editing 那家的草稿） */
  const [editName, setEditName] = useState('')
  const [editFormat, setEditFormat] = useState<ApiFormat>('openai')
  const [editUrl, setEditUrl] = useState('')
  const [editModels, setEditModels] = useState('')
  const [editKey, setEditKey] = useState('')

  useEffect(() => {
    if (!client) return
    let alive = true
    void client.request<AiSettingsView>('ai.settings')
      .then(v => { if (alive) setView(v) })
      .catch(() => { /* 拿不到就按「只在这台电脑上可调」显示 */ })
    return () => { alive = false }
  }, [client])

  const configure = (patch: AiConfigurePatch): Promise<boolean> => {
    if (!client) return Promise.resolve(false)
    return client.mutate<AiSettingsView>('ai.configure', patch)
      .then(v => { setView(v); setMsg(null); return true })
      .catch(e => { if (!(e instanceof ClientError)) console.warn('ai.configure：', e); setMsg(rpcErrorText(e, '没能保存')); return false })
  }

  const applyCap = (providerId: string, model: string, cap: Capability): void =>
    setView(v => v && ({
      ...v,
      providers: v.providers.map(p => p.id === providerId
        ? { ...p, capabilities: { ...p.capabilities, [model]: cap } } : p),
    }))

  const probeProvider = async (p: AiProviderView): Promise<void> => {
    if (!client || probing || p.models.length === 0) return
    const gen = ++probeGen.current
    const n = p.models.length
    try {
      for (let i = 0; i < n; i++) {
        if (probeGen.current !== gen) return
        /* m-1：这家已经被删了（别的窗口删的）就停 */
        if (!viewRef.current?.providers.some(x => x.id === p.id)) return
        setProbing({ id: p.id, i: i + 1, n })
        const model = p.models[i]!
        let cap: Capability | null = null
        let err: unknown = null
        try { cap = await client.mutate<Capability>('ai.probe', { providerId: p.id, model }) }
        catch (e) { err = e }
        /* 取消或新一轮开始：那次结果 main 照常记进了设置（真实结论），
         * 这里只是不再刷新这一行、也不再探测下一个 */
        if (probeGen.current !== gen) return
        /* m-1：探测期间这家被删了——结果丢弃、不再探测下一个，也不报错给用户 */
        if (!viewRef.current?.providers.some(x => x.id === p.id)) return
        if (err) { if (!(err instanceof ClientError)) console.warn('ai.probe：', err); setMsg(rpcErrorText(err, '测试没能跑完')) }
        if (cap) applyCap(p.id, model, cap)
      }
    } finally {
      /* 只清自己这代的忙碌：取消后若已开了新一轮，不能把它清掉 */
      if (probeGen.current === gen) setProbing(null)
    }
  }

  const removeProvider = (p: AiProviderView): void => {
    setConfirming({
      title: `删除「${p.name}」？`,
      body: '该服务的密钥和测试记录会一并删除，使用它的用途将变为未选择。',
      confirmText: '删除',
      run: () => {
        if (editing === p.id) setEditing(null)
        void configure({ removeProvider: p.id }).then(ok => {
          /* 被删的行没了——焦点回「添加一家」（r2-5） */
          if (ok) requestAnimationFrame(() => addAnchorRef.current?.focus())
        })
      },
    })
  }

  /* ── 添加一家 ── */

  const pickPreset = (v: string): void => {
    setAddPreset(v)
    const p = PRESETS.find(x => x.id === v)
    setAddName(p?.name ?? '')
    setAddUrl(p?.baseUrl ?? '')
    setAddModels(p?.models.join(' ') ?? '')
    setAddFormat(p?.format ?? 'openai')
  }

  const openAdd = (): void => {
    setMsg(null)
    setEditing(null)
    if (!adding) pickPreset(PRESETS[0]!.id)
    setAdding(v => !v)
  }

  const submitAdd = (): void => {
    const preset = PRESETS.find(x => x.id === addPreset)
    void configure({
      addProvider: {
        presetId: preset?.id ?? null,
        name: addName,
        format: preset?.format ?? addFormat,
        baseUrl: addUrl,
        models: splitModels(addModels),
        ...(addKey ? { key: addKey } : {}),
      },
      /* 添加成功后收起并清空——不然连点「添加」会加出两家 */
    }).then(ok => { if (ok) { setAdding(false); pickPreset(PRESETS[0]!.id); setAddKey('') } })
  }

  /* ── 改一家 ── */

  const startEdit = (p: AiProviderView): void => {
    setAdding(false)
    setEditing(p.id)
    setEditName(p.name)
    setEditFormat(p.format)
    setEditUrl(p.baseUrl)
    setEditModels(p.models.join(' '))
    setEditKey('')
  }

  const submitEdit = (p: AiProviderView): void => {
    void configure({
      updateProvider: {
        id: p.id, name: editName, format: editFormat,
        baseUrl: editUrl, models: splitModels(editModels),
      },
      ...(editKey ? { setKey: { id: p.id, value: editKey } } : {}),
    })
    setEditing(null)
  }

  /* ── 用途路由 ── */

  const options = (view?.providers ?? []).flatMap(p =>
    p.models.map(m => ({
      providerId: p.id, providerName: p.name, model: m,
      key: `${p.id} ${m}`, vision: p.capabilities[m]?.vision === true,
    })))
  const providerName = (id: string): string =>
    view?.providers.find(p => p.id === id)?.name ?? id
  const setRoute = (purpose: Purpose, key: string): void => {
    const hit = options.find(o => o.key === key)
    void configure({ routes: { [purpose]: hit ? { providerId: hit.providerId, model: hit.model } : null } })
  }

  const routeSelect = (purpose: Purpose, visionOnly = false) => {
    const route = view?.routes[purpose] ?? null
    const list = visionOnly ? options.filter(o => o.vision) : options
    /* 已选的模型不在可选项里（比如探测说不能看图）：挂出来标明白，别让它悄悄空着 */
    const missing = route && !list.some(o => o.providerId === route.providerId && o.model === route.model)
    if (visionOnly && list.length === 0 && !route) {
      return <span className="set-value set-muted">没有支持识图的模型</span>
    }
    /* m-4：「没测过」和「测过不能看图」是两回事，分开写；
     * r2-2：测过但失败是第三回事，标「上次测试没通过」，不装没测过 */
    const missingLabel = (r: ModelRef): string => {
      const cap = view?.providers.find(p => p.id === r.providerId)?.capabilities[r.model]
      const why = !visionOnly || !cap ? '还没测试'
        : !cap.ok ? '上次测试没通过'
        : '测试显示不支持识图'
      return `${providerName(r.providerId)} · ${r.model}（已选，${why}）`
    }
    const opts = [
      { key: '', label: '（不选）' },
      ...list.map(o => ({ key: o.key, label: `${o.providerName} · ${o.model}` })),
      ...(missing && route ? [{ key: routeKey(route), label: missingLabel(route) }] : []),
    ]
    return (
      <Pick options={opts} selKey={route ? routeKey(route) : ''} placeholder="（不选）"
        disabled={!view || !view.enabled} width={280} alignEnd
        ariaLabel={purpose === 'fast' ? '快速用途的模型' : purpose === 'deep' ? '深入用途的模型' : '识图用途的模型'}
        onPick={k => setRoute(purpose, k)} />
    )
  }

  const presetPick = (
    <Pick selKey={addPreset} placeholder="选预设" width={320} block ariaLabel="预设"
      disabled={!view?.enabled}
      options={[...PRESETS.map(p => ({ key: p.id, label: p.name })), { key: 'custom', label: '自定义' }]}
      onPick={pickPreset} />
  )

  return (
    /* 1.4.4 B5b：AI 收进「设置 › 高级」，作为高级卡里的第一段（不再单独成组、不再自带卡）。 */
    <div className="set-part" id="set-ai">
      <h3 className="set-sub">AI</h3>
      <div className="set-callout ai-note">
        <p>AI 用于随手记识别、安排今天的先后顺序、四象限体检和回答问题。未添加 AI 服务时，不会向外发送任何内容，这些功能改用内置规则。</p>
        <p>密钥加密保存在这台电脑上，不同步。AI 只提供草稿和建议，写入前都需要你确认；AI 带来的改动可以整批撤销。此规则不可更改。</p>
      </div>
      <div className="set-ai-body">
        {!client ? (
          <Row label="AI 设置"><span className="set-value set-muted">只在这台电脑上可调</span></Row>
        ) : !view ? (
          <Row label="AI 设置"><span className="set-value set-muted">正在读取…</span></Row>
        ) : (
          <Fragment>
            <Row label="用 AI" hint="关闭后不发送任何请求，相关功能改用内置规则">
              <Toggle on={view.enabled} label="用 AI"
                onChange={v => configure({ enabled: v })} />
            </Row>

            {/* ── AI 服务 ── */}
            {view.providers.length === 0 && (
              <Row label="AI 服务"><span className="set-value set-muted">尚未添加，可在下方添加</span></Row>
            )}
            {view.providers.map(p => (
              <Fragment key={p.id}>
                <div className="set-row ai-prov">
                  <span className="ai-pv" aria-hidden="true">{initials(p.name)}</span>
                  <div className="set-text">
                    <div className="set-label">
                      {p.name}　<span className="set-muted">{FORMAT_LABEL[p.format]}</span>
                    </div>
                    <div className="set-hint">
                      {p.hasKey
                        ? `密钥已保存${p.keyTail ? `（尾号 ${p.keyTail}）` : ''}`
                        : p.keyUndecryptable
                          ? view.encryptionAvailable === false
                            ? '密钥无法读取，原因见下方提示'
                            : '密钥无法读取，请点「编辑」重新填写'
                          : '未填写密钥'}
                    </div>
                    <div className="ai-models">
                      {p.models.length === 0 && (
                        <div className="ai-model"><span className="set-muted">还没填模型名，点「编辑」补上</span></div>
                      )}
                      {p.models.map((m, i) => (
                        <div className="ai-model" key={m}>
                          <span className="m">{m}</span>
                          <span>{probing?.id === p.id && probing.i === i + 1
                            ? `正在测试 ${probing.i}/${probing.n}…`
                            : capText(p.capabilities[m])}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="set-control">
                    <span className="set-actions">
                      {probing?.id === p.id ? (
                        <button className="btn" onClick={() => { probeGen.current++; setProbing(null) }}>取消</button>
                      ) : (
                        /* m12：总开关关掉后子项一律 disabled；开着的编辑表单留「收起来」可关 */
                        <button className="btn" disabled={!view.enabled || !!probing || p.models.length === 0}
                          onClick={() => void probeProvider(p)}>测试一下</button>
                      )}
                      {/* m-1：探测进行中这家不许编辑/删除，防止删了还把结果写回来 */}
                      <button className="btn" disabled={(!view.enabled && editing !== p.id) || probing?.id === p.id}
                        onClick={() => editing === p.id ? setEditing(null) : startEdit(p)}>
                        {editing === p.id ? '收起' : '编辑'}
                      </button>
                      <button className="btn danger" disabled={!view.enabled || probing?.id === p.id}
                        onClick={() => removeProvider(p)}>删除</button>
                    </span>
                  </div>
                </div>
                {editing === p.id && (
                  <div className="set-edit ai-form">
                    <label className="ai-fld">名称
                      <input className="set-input" value={editName} disabled={!view.enabled} onChange={e => setEditName(e.target.value)} />
                    </label>
                    {/* I-2：label 包按钮会让点标题也触发按钮，放控件的一律 div+span */}
                    <div className="ai-fld"><span className="ai-fld-t">格式</span>
                      <FormatSeg value={editFormat} onChange={setEditFormat} disabled={!view.enabled} />
                    </div>
                    <label className="ai-fld">地址
                      <input className="set-input" value={editUrl} disabled={!view.enabled} onChange={e => setEditUrl(e.target.value)} />
                    </label>
                    <label className="ai-fld">模型名
                      <span>
                        <input className="set-input" value={editModels} disabled={!view.enabled}
                          onChange={e => setEditModels(e.target.value)} />
                        <span className="ai-fld-note">多个模型用空格或逗号分开</span>
                      </span>
                    </label>
                    <label className="ai-fld">密钥
                      <input className="set-input" type="password" value={editKey} disabled={!view.enabled}
                        onChange={e => setEditKey(e.target.value)}
                        placeholder={p.hasKey ? '已保存，留空则不修改'
                          : p.keyUndecryptable ? '原密钥无法读取，请重新输入'
                          : view.encryptionAvailable === false ? '暂时无法保存，见上方提示' : '填写后加密保存'} />
                    </label>
                    <div className="ai-form-actions">
                      {/* r2-1：这家正在探测时表单只读——保存会把测试中的旧模型名单写回去 */}
                      <button className="btn" ref={saveBtnRef} disabled={!view.enabled || !editName.trim() || probing?.id === p.id}
                        onClick={() => submitEdit(p)}>保存</button>
                      {p.hasKey && (
                        <button className="btn" disabled={!view.enabled || probing?.id === p.id} onClick={() => setConfirming({
                          title: `清除「${p.name}」的密钥？`,
                          body: '清除后该服务不可用，重新填写即可恢复。',
                          confirmText: '清除密钥',
                          run: () => void configure({ setKey: { id: p.id, value: '' } }).then(ok => {
                            /* 按钮随 hasKey 消失——焦点回「保存」（r2-5） */
                            if (ok) requestAnimationFrame(() => saveBtnRef.current?.focus())
                          }),
                        })}>清除密钥</button>
                      )}
                      <button className="btn" onClick={() => setEditing(null)}>取消</button>
                    </div>
                  </div>
                )}
              </Fragment>
            ))}
            {view.encryptionAvailable === false && (
              <div className="set-callout warn" role="alert">
                这台电脑无法加密保存密钥，填写后不会被保存。
              </div>
            )}

            {/* ── 添加服务 ── */}
            <Row label="添加服务" hint="选择预设或自定义；密钥加密保存在这台电脑上">
              <button className="btn" ref={addAnchorRef} disabled={!view.enabled && !adding} onClick={openAdd}>{adding ? '收起' : '添加服务'}</button>
            </Row>
            {adding && (
              <div className="set-edit ai-form">
                <div className="ai-fld"><span className="ai-fld-t">预设</span>
                  {presetPick}
                </div>
                <label className="ai-fld">名称
                  <input className="set-input" value={addName} disabled={!view.enabled} onChange={e => setAddName(e.target.value)} />
                </label>
                {addPreset === 'custom' && (
                  <div className="ai-fld"><span className="ai-fld-t">格式</span>
                    <FormatSeg value={addFormat} onChange={setAddFormat} disabled={!view.enabled} />
                  </div>
                )}
                <label className="ai-fld">地址
                  <input className="set-input" value={addUrl} disabled={!view.enabled} onChange={e => setAddUrl(e.target.value)} />
                </label>
                <label className="ai-fld">模型名
                  <span>
                    <input className="set-input" value={addModels} disabled={!view.enabled}
                      onChange={e => setAddModels(e.target.value)} />
                    <span className="ai-fld-note">多个模型用空格或逗号分开</span>
                  </span>
                </label>
                <label className="ai-fld">密钥
                  <input className="set-input" type="password" value={addKey} disabled={!view.enabled}
                    onChange={e => setAddKey(e.target.value)}
                    placeholder={view.encryptionAvailable === false ? '暂时无法保存，见上方提示' : '填写后加密保存'} />
                </label>
                <div className="ai-form-actions">
                  <button className="btn" disabled={!view.enabled || !addName.trim()} onClick={submitAdd}>添加</button>
                  <button className="btn" onClick={() => setAdding(false)}>取消</button>
                </div>
              </div>
            )}

            {/* ── 各用途用哪个模型 ── */}
            <Row label="快速" hint="随手记识别、四象限体检">{routeSelect('fast')}</Row>
            <Row label="深入" hint="问 AI、日报、早上排序">{routeSelect('deep')}</Row>
            <Row label="识图" hint="截图识别；只列测试过支持识图的模型">{routeSelect('vision', true)}</Row>

            {/* ── 可发送给 AI 的内容 ── */}
            <Row label="可发送给 AI 的内容" hint="提问时会随问题一起发送的字段">
              <span className="ai-scope">
                {SCOPES.map(([k, label]) => (
                  <span className="ai-scope-item" key={k}>
                    <Toggle on={view.content[k]} label={label} disabled={!view.enabled}
                      onChange={v => configure({ content: { [k]: v } })} />{label}
                  </span>
                ))}
              </span>
            </Row>
            <Row label="照片"><span className="set-value">一律不发</span></Row>

            {msg && <div className="set-callout err" role="alert">{msg}</div>}

            {confirming && (
              <ConfirmDialog title={confirming.title} body={confirming.body}
                confirmText={confirming.confirmText}
                onCancel={() => setConfirming(null)}
                onConfirm={() => { const c = confirming; setConfirming(null); c.run() }} />
            )}
          </Fragment>
        )}
      </div>
    </div>
  )
}
