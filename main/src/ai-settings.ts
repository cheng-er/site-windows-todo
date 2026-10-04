/* AI 设置的存取与调用通道（P2 线 A）
 *
 * **key 不明文落库。** 每家一个 meta 键 `ai_key_enc:<providerId>`，
 * 用 Electron 的 `safeStorage` 加密成 base64——Windows 上走 DPAPI，
 * 密文只有当前 Windows 用户能解。做法与 `sync-settings.ts` 同一先例。
 *
 * 这个文件**必须在 main**：`safeStorage` 是 Electron API，
 * `AiConfig` 里的 `apiKey` 明文也只能在主进程里拼出来、用完即弃。
 * 渲染进程拿到的视图（`toView`）只有 hasKey / 末 4 位 / 「解不开」标记。
 *
 * 存取形状与门面接口见 `core/src/service/ai-gateway.ts`——
 * 本文件 `createAiFacade` 就是它的实现，由 `main.ts` 注入 `Rpc.Services`。
 */

import { safeStorage } from 'electron'
import type { Db } from '@core/db.ts'
import { complete as aiComplete, probe as aiProbe, PRESETS } from '@core/ai/index.ts'
import { resolveTarget } from '@core/ai/call.ts'
import { RpcError } from '@core/errors.ts'
import type {
  AiConfig, Capability, ModelRef, ProviderConfig, Purpose,
} from '@core/ai/types.ts'
import type {
  AiConfigurePatch, AiContentScope, AiFacade, AiGatewayRequest,
  AiProbeParams, AiProviderView, AiSettingsView,
} from '@core/service/ai-gateway.ts'

const KEY = 'ai_settings'
const keyMetaKey = (providerId: string): string => `ai_key_enc:${providerId}`
const PURPOSES: readonly Purpose[] = ['fast', 'deep', 'vision']

/* ── 存储形状（meta JSON，**不含 key**）───────────────────── */

interface StoredProvider {
  id: string
  presetId: string | null
  name: string
  format: 'openai' | 'anthropic'
  baseUrl: string
  models: string[]
}

interface AiSettings {
  enabled: boolean
  providers: StoredProvider[]
  routes: Record<Purpose, ModelRef | null>
  /** capabilities[providerId][model]，探测结果的家。 */
  capabilities: Record<string, Record<string, Capability>>
  content: AiContentScope
}

const DEFAULT_CONTENT: AiContentScope = { title: true, steps: true, note: true, timeline: true }

const defaultSettings = (): AiSettings => ({
  enabled: false,
  providers: [],
  routes: { fast: null, deep: null, vision: null },
  capabilities: {},
  content: { ...DEFAULT_CONTENT },
})

/* 存档里某一段形状不对就丢那一段，不让坏了的 JSON 把启动卡死。 */
const isStr = (v: unknown): v is string => typeof v === 'string'
const isModelRef = (v: unknown): v is ModelRef =>
  v !== null && typeof v === 'object'
  && isStr((v as ModelRef).providerId) && isStr((v as ModelRef).model)

const isStoredProvider = (v: unknown): v is StoredProvider =>
  v !== null && typeof v === 'object'
  && isStr((v as StoredProvider).id) && isStr((v as StoredProvider).name)
  && ((v as StoredProvider).format === 'openai' || (v as StoredProvider).format === 'anthropic')
  && isStr((v as StoredProvider).baseUrl) && Array.isArray((v as StoredProvider).models)

export function loadAiSettings(db: Db): AiSettings {
  const base = defaultSettings()
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', KEY)
  if (!row) return base
  try {
    const p = JSON.parse(row.v) as Record<string, unknown>
    if (typeof p['enabled'] === 'boolean') base.enabled = p['enabled']
    if (Array.isArray(p['providers'])) {
      base.providers = (p['providers'] as unknown[]).filter(isStoredProvider).map(x => ({
        id: x.id, name: x.name, format: x.format, baseUrl: x.baseUrl,
        presetId: x.presetId ?? null,
        models: x.models.filter(isStr),
      }))
    }
    if (p['routes'] && typeof p['routes'] === 'object') {
      for (const purpose of PURPOSES) {
        const r = (p['routes'] as Record<string, unknown>)[purpose]
        base.routes[purpose] = isModelRef(r) ? { providerId: r.providerId, model: r.model } : null
      }
    }
    if (p['capabilities'] && typeof p['capabilities'] === 'object') {
      base.capabilities = p['capabilities'] as AiSettings['capabilities']
    }
    if (p['content'] && typeof p['content'] === 'object') {
      for (const k of Object.keys(DEFAULT_CONTENT) as (keyof AiContentScope)[]) {
        const v = (p['content'] as Record<string, unknown>)[k]
        if (typeof v === 'boolean') base.content[k] = v
      }
    }
  } catch { /* 坏了就用默认值 */ }
  return base
}

function saveAiSettings(db: Db, s: AiSettings): void {
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    KEY, JSON.stringify(s))
}

/* ── key 的加解密（safeStorage，照 sync-settings 先例）────── */

/** 库里有没有存着密文（不管解不解得开）。分辨「没填过」与「解不开」。 */
function hasKeyCipher(db: Db, providerId: string): boolean {
  return !!db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', keyMetaKey(providerId))?.v
}

/** 解密。**只在组装 AiConfig 的那一刻调用，明文不缓存。** */
function loadKey(db: Db, providerId: string): string {
  const row = db.get<{ v: string }>('SELECT v FROM meta WHERE k = ?', keyMetaKey(providerId))
  if (!row?.v) return ''
  try {
    if (!safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.decryptString(Buffer.from(row.v, 'base64'))
  } catch {
    /* 解不开是真实存在的：换了 Windows 用户、重装、拷库。
     * 当作没 key——界面靠 keyUndecryptable 提示重填。 */
    return ''
  }
}

/** 去完空白是空串 = 删掉；加密不可用时宁可不存也不明文存、也不动已有密文。 */
function saveKey(db: Db, providerId: string, plain: string): void {
  const v = plain.trim()
  if (!v) { db.run('DELETE FROM meta WHERE k = ?', keyMetaKey(providerId)); return }
  if (!safeStorage.isEncryptionAvailable()) {
    /* 这次存不进去——但别把已有的密文毁了：
     * 系统加密多半是暂时不可用，等它回来旧 key 还能解。 */
    console.warn('safeStorage 不可用，AI key 不落盘（需重新输入）')
    return
  }
  db.run('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
    keyMetaKey(providerId), safeStorage.encryptString(v).toString('base64'))
}

/* ── 给界面的视图：永不带明文 key ─────────────────────────── */

export function toView(db: Db): AiSettingsView {
  const s = loadAiSettings(db)
  return {
    enabled: s.enabled,
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    providers: s.providers.map((p): AiProviderView => {
      const key = loadKey(db, p.id)
      return {
        ...p,
        hasKey: !!key,
        /* 末 4 位只够辨认「是不是那把 key」。短于 5 位的不回尾——
         * 否则等于把整把 key 送回渲染进程。 */
        keyTail: key.length > 4 ? key.slice(-4) : null,
        keyUndecryptable: !key && hasKeyCipher(db, p.id),
        capabilities: s.capabilities[p.id] ?? {},
      }
    }),
    routes: s.routes,
    content: s.content,
  }
}

/* ── 组装 AiConfig（只在 main，用完即弃）──────────────────── */

export function buildAiConfig(db: Db): AiConfig {
  const s = loadAiSettings(db)
  const providers: ProviderConfig[] = s.providers.map(p => {
    const cfg: ProviderConfig = { id: p.id, name: p.name, format: p.format, baseUrl: p.baseUrl }
    const key = loadKey(db, p.id)
    if (key) cfg.apiKey = key
    return cfg
  })
  return { enabled: s.enabled, providers, routes: s.routes, capabilities: s.capabilities }
}

/* ── configure：改设置 ────────────────────────────────────── */

const cleanModels = (models: string[] | undefined): string[] => {
  const seen = new Set<string>()
  for (const m of models ?? []) {
    const t = m.trim()
    if (t) seen.add(t)
  }
  return [...seen]
}

const uniqueId = (providers: StoredProvider[], base: string): string => {
  const taken = new Set(providers.map(p => p.id))
  if (!taken.has(base)) return base
  for (let n = 2; ; n++) {
    const id = `${base}-${n}`
    if (!taken.has(id)) return id
  }
}

const dropRoute = (s: AiSettings, providerId: string, model?: string): void => {
  for (const purpose of PURPOSES) {
    const r = s.routes[purpose]
    if (r?.providerId === providerId && (model === undefined || r.model === model)) {
      s.routes[purpose] = null
    }
  }
}

export function applyConfigure(db: Db, patch: AiConfigurePatch): void {
  /* key 的写删也要进同一个事务：服务商行和它的密文是一个整体。 */
  db.tx(() => {
    const s = loadAiSettings(db)

    if (patch.enabled !== undefined) s.enabled = patch.enabled

    let newProviderId: string | null = null
    if (patch.addProvider) {
      const a = patch.addProvider
      const preset = a.presetId ? PRESETS.find(x => x.id === a.presetId) : undefined
      if (a.presetId && !preset) throw new RpcError('BAD_FIELD', `不认识的预设 ${a.presetId}`)
      const name = (a.name ?? preset?.name ?? '').trim()
      const format = a.format ?? preset?.format
      if (!name) throw new RpcError('BAD_FIELD', '服务商要有个名字')
      if (!format) throw new RpcError('BAD_FIELD', '要选一种请求格式')
      const id = uniqueId(s.providers, preset?.id ?? 'custom')
      const models = cleanModels(a.models ?? preset?.models.slice())
      s.providers.push({
        id, presetId: preset?.id ?? null, name, format,
        baseUrl: (a.baseUrl ?? preset?.baseUrl ?? '').trim(),
        models,
      })
      /* **只有第一家**才自动填路由（设计方 r1）：用户还没任何参照时，
       * 「三个用途默认同一个」是省力默认值；之后再添加一律不动路由，
       * 包括用户手动清空的。 */
      if (s.providers.length === 1 && models.length > 0) {
        for (const purpose of PURPOSES) {
          if (!s.routes[purpose]) s.routes[purpose] = { providerId: id, model: models[0]! }
        }
      }
      newProviderId = id
    }

    if (patch.updateProvider) {
      const u = patch.updateProvider
      const p = s.providers.find(x => x.id === u.id)
      if (!p) throw new RpcError('NOT_FOUND', '服务商不存在')
      /* 能力记录是「这个地址、这种格式」的结论——二者变一个就整家重测。
       * 改名、改模型列表、换 key 不清（key 换的是身份，服务没变）。 */
      if ((u.baseUrl !== undefined && u.baseUrl.trim() !== p.baseUrl)
        || (u.format !== undefined && u.format !== p.format)) {
        delete s.capabilities[p.id]
      }
      if (u.name !== undefined) {
        const name = u.name.trim()
        if (!name) throw new RpcError('BAD_FIELD', '服务商要有个名字')
        p.name = name
      }
      if (u.format !== undefined) p.format = u.format
      if (u.baseUrl !== undefined) p.baseUrl = u.baseUrl.trim()
      if (u.models !== undefined) {
        const next = cleanModels(u.models)
        for (const removed of p.models.filter(m => !next.includes(m))) {
          delete s.capabilities[p.id]?.[removed]
          dropRoute(s, p.id, removed)
        }
        p.models = next
      }
    }

    if (patch.removeProvider !== undefined) {
      const idx = s.providers.findIndex(p => p.id === patch.removeProvider)
      if (idx < 0) throw new RpcError('NOT_FOUND', '服务商不存在')
      s.providers.splice(idx, 1)
      delete s.capabilities[patch.removeProvider]
      dropRoute(s, patch.removeProvider)
      db.run('DELETE FROM meta WHERE k = ?', keyMetaKey(patch.removeProvider))
    }

    if (patch.routes) {
      for (const purpose of PURPOSES) {
        const r = patch.routes[purpose]
        if (r === undefined) continue
        if (r === null) { s.routes[purpose] = null; continue }
        const p = s.providers.find(x => x.id === r.providerId)
        if (!p) throw new RpcError('BAD_FIELD', `服务商 ${r.providerId} 不存在`)
        if (!p.models.includes(r.model)) {
          throw new RpcError('BAD_FIELD', `${p.name} 的模型列表里没有 ${r.model}`)
        }
        s.routes[purpose] = { providerId: r.providerId, model: r.model }
      }
    }

    if (patch.content) {
      for (const k of Object.keys(DEFAULT_CONTENT) as (keyof AiContentScope)[]) {
        const v = patch.content[k]
        if (typeof v === 'boolean') s.content[k] = v
      }
    }

    saveAiSettings(db, s)

    /* key 写在设置之后：事务里一起做，要么都成要么都不成。 */
    if (patch.setKey) {
      if (!s.providers.some(p => p.id === patch.setKey!.id)) {
        throw new RpcError('NOT_FOUND', '服务商不存在')
      }
      saveKey(db, patch.setKey.id, patch.setKey.value)
    }
    if (newProviderId && patch.addProvider?.key) {
      saveKey(db, newProviderId, patch.addProvider.key)
    }
  })
}

/* ── 门面：RPC 三条 + C/D 线的调用通道 ────────────────────── */

export interface AiFacadeDeps {
  /** 测试注入假 fetch；默认走全局 */
  fetch?: typeof fetch
  now?: () => number
  log?: (line: string) => void
}

export function createAiFacade(db: Db, deps: AiFacadeDeps = {}): AiFacade {
  const aiDeps = {
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.log ? { log: deps.log } : {}),
  }

  /* 探测结果写回设置。写之前重读并对照探测发起时的地址/格式——
   * 探测期间服务商被删、或地址格式被改过（id 复用），结果照样真实
   * 但已经不是这家的结论了，就丢。 */
  const recordCapability = (providerId: string, model: string, cap: Capability,
    at: { baseUrl: string; format: ProviderConfig['format'] }): void => {
    const s = loadAiSettings(db)
    const p = s.providers.find(x => x.id === providerId)
    if (!p || p.baseUrl !== at.baseUrl || p.format !== at.format || !p.models.includes(model)) return
    ;(s.capabilities[providerId] ??= {})[model] = cap
    saveAiSettings(db, s)
  }

  return {
    settings: () => toView(db),

    configure: (patch) => {
      applyConfigure(db, patch)
      return toView(db)
    },

    probe: async ({ providerId, model }: AiProbeParams) => {
      const s = loadAiSettings(db)
      const p = s.providers.find(x => x.id === providerId)
      if (!p) throw new RpcError('NOT_FOUND', '服务商不存在')
      if (!p.models.includes(model)) {
        throw new RpcError('BAD_FIELD', `${p.name} 的模型列表里没有 ${model}`)
      }
      const cap = await aiProbe(buildAiConfig(db), { providerId, model }, aiDeps)
      recordCapability(providerId, model, cap, { baseUrl: p.baseUrl, format: p.format })
      return cap
    },

    /* available 直接复用接口层的 resolveTarget——
     * enabled / 路由 / 服务商 / 地址 / key（本机地址例外）它一次判完，
     * 这里不重复一份迟早走样的判定。 */
    available: (purpose) => {
      const cfg = buildAiConfig(db)
      if (!cfg.enabled) return false
      const route = cfg.routes[purpose]
      if (!route) return false
      return typeof resolveTarget(cfg, route) !== 'string'
    },

    /* complete 不抛异常是接口层契约；这里只做「每次现组配置」，
     * 不缓存 AiConfig——key 明文在内存里停留越短越好。 */
    complete: (purpose, req: AiGatewayRequest) =>
      aiComplete(buildAiConfig(db), { ...req, purpose }, aiDeps),

    contentScope: () => loadAiSettings(db).content,
  }
}
